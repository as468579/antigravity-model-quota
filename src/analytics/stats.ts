import {
  CONTRACT_VERSION,
  type BucketKind,
  type CollectorResult,
  type DailyUsageBucket,
  type DashboardSummary,
  type DashboardTrends,
  type GroupHighlight,
  type HealthLevel,
  type ModelGroupView,
  type QuotaBucketView,
  type QuotaDashboardViewModel,
  type QuotaSnapshot,
  type TrendSeries,
  type UsageBucketAnalytics,
  type UserPreferences,
} from '../shared/contract.js';
import { RETENTION_DAYS } from './storage.js';

const RESET_TIME_DRIFT_MS = 60_000;

export function classifyHealth(remainingFraction: number): HealthLevel {
  if (remainingFraction > 0.5) return 'healthy';
  if (remainingFraction >= 0.2) return 'warning';
  return 'critical';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

function toLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function classifyUsageIntensity(usedPercent: number): 0 | 1 | 2 | 3 | 4 {
  if (usedPercent <= 0) return 0;
  if (usedPercent <= 15) return 1;
  if (usedPercent <= 40) return 2;
  if (usedPercent <= 80) return 3;
  return 4;
}

function buildGroupViews(
  activeSnapshot: QuotaSnapshot | null,
  previousSnapshot: QuotaSnapshot | null,
): ModelGroupView[] {
  if (!activeSnapshot) return [];

  const prevLookup = new Map<string, number>();
  if (previousSnapshot) {
    for (const group of previousSnapshot.groups) {
      for (const bucket of group.buckets) {
        prevLookup.set(`${group.id}::${bucket.id}`, bucket.remainingPercent);
      }
    }
  }

  return activeSnapshot.groups.map((group) => {
    const buckets: QuotaBucketView[] = group.buckets.map((bucket) => {
      const prevPct = prevLookup.get(`${group.id}::${bucket.id}`);
      const deltaPercent =
        typeof prevPct === 'number'
          ? round1(bucket.remainingPercent - prevPct)
          : null;
      return {
        ...bucket,
        health: classifyHealth(bucket.remainingFraction),
        deltaPercent,
      };
    });

    const lowestRemainingFraction = group.lowestRemainingFraction;
    return {
      id: group.id,
      name: group.name,
      description: group.description,
      health: classifyHealth(lowestRemainingFraction),
      lowestRemainingFraction,
      lowestRemainingPercent: round1(lowestRemainingFraction * 100),
      buckets,
    };
  });
}

function buildSummary(
  groups: ModelGroupView[],
  snapshotCount: number,
): DashboardSummary {
  let healthyCount = 0;
  let warningCount = 0;
  let criticalCount = 0;
  let mostAbundantGroup: GroupHighlight | null = null;
  let mostConstrainedGroup: GroupHighlight | null = null;
  let sumPercent = 0;

  for (const g of groups) {
    if (g.health === 'healthy') healthyCount++;
    else if (g.health === 'warning') warningCount++;
    else criticalCount++;

    sumPercent += g.lowestRemainingPercent;

    const highlight: GroupHighlight = {
      id: g.id,
      name: g.name,
      remainingPercent: g.lowestRemainingPercent,
      health: g.health,
    };

    if (
      !mostAbundantGroup ||
      highlight.remainingPercent > mostAbundantGroup.remainingPercent
    ) {
      mostAbundantGroup = highlight;
    }
    if (
      !mostConstrainedGroup ||
      highlight.remainingPercent < mostConstrainedGroup.remainingPercent
    ) {
      mostConstrainedGroup = highlight;
    }
  }

  return {
    totalGroups: groups.length,
    healthyCount,
    warningCount,
    criticalCount,
    averageRemainingPercent:
      groups.length > 0 ? round1(sumPercent / groups.length) : null,
    mostAbundantGroup,
    mostConstrainedGroup,
    snapshotCount,
    retentionDays: RETENTION_DAYS,
  };
}

function didBucketReset(
  prevUsed: number,
  prevResetTime: string | null,
  currUsed: number,
  currResetTime: string | null,
): boolean {
  if (prevResetTime && currResetTime) {
    const prevMs = new Date(prevResetTime).getTime();
    const currMs = new Date(currResetTime).getTime();
    if (
      Number.isFinite(prevMs) &&
      Number.isFinite(currMs) &&
      Math.abs(currMs - prevMs) > RESET_TIME_DRIFT_MS
    ) {
      return true;
    }
  }
  // Significant drop in used % (remaining jumped back up) indicates a reset
  return currUsed + 0.5 < prevUsed;
}

interface GroupTracker {
  series: TrendSeries;
  lastUsed: number;
  lastResetTime: string | null;
  cumulativeUsed: number;
}

function buildUsageAnalyticsForKind(
  history: QuotaSnapshot[],
  kind: BucketKind,
  referenceDate: Date,
): UsageBucketAnalytics {
  const trackers = new Map<string, GroupTracker>();

  // Prepare 7 calendar days ending on referenceDate (local time)
  const dailyMap = new Map<
    string,
    {
      dateKey: string;
      label: string;
      snapshotTimestamps: Set<string>;
      groupTotals: Map<string, { groupName: string; used: number }>;
    }
  >();
  const dayOrder: string[] = [];
  for (let offset = RETENTION_DAYS - 1; offset >= 0; offset--) {
    const d = new Date(referenceDate);
    d.setDate(referenceDate.getDate() - offset);
    const key = toLocalDateKey(d);
    dayOrder.push(key);
    dailyMap.set(key, {
      dateKey: key,
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      snapshotTimestamps: new Set(),
      groupTotals: new Map(),
    });
  }

  for (const snap of history) {
    const snapDate = new Date(snap.timestamp);
    const dayEntry = Number.isNaN(snapDate.getTime())
      ? undefined
      : dailyMap.get(toLocalDateKey(snapDate));

    for (const group of snap.groups) {
      const matchingBuckets = group.buckets.filter((b) => b.kind === kind);
      if (matchingBuckets.length === 0) continue;

      // Track the most constrained bucket of this kind within the group
      const activeBucket = matchingBuckets.reduce((min, b) =>
        b.remainingPercent < min.remainingPercent ? b : min,
      );
      const currUsed = round1(clampPercent(100 - activeBucket.remainingPercent));

      let tracker = trackers.get(group.id);
      let deltaUsed = 0;

      if (!tracker) {
        // First snapshot includes current bucket usage as starting baseline
        deltaUsed = currUsed;
        tracker = {
          series: {
            groupId: group.id,
            groupName: group.name,
            kind,
            totalUsedPercent: deltaUsed,
            points: [],
          },
          lastUsed: currUsed,
          lastResetTime: activeBucket.resetTime,
          cumulativeUsed: deltaUsed,
        };
        trackers.set(group.id, tracker);
      } else {
        tracker.series.groupName = group.name;
        const reset = didBucketReset(
          tracker.lastUsed,
          tracker.lastResetTime,
          currUsed,
          activeBucket.resetTime,
        );
        deltaUsed = reset
          ? currUsed
          : Math.max(0, round1(currUsed - tracker.lastUsed));
        tracker.cumulativeUsed = round1(tracker.cumulativeUsed + deltaUsed);
        tracker.lastUsed = currUsed;
        tracker.lastResetTime = activeBucket.resetTime;
        tracker.series.totalUsedPercent = tracker.cumulativeUsed;
      }

      tracker.series.points.push({
        timestamp: snap.timestamp,
        cumulativeUsedPercent: tracker.cumulativeUsed,
        deltaUsedPercent: deltaUsed,
        currentUsedPercent: currUsed,
      });

      if (dayEntry) {
        dayEntry.snapshotTimestamps.add(snap.timestamp);
        const existing = dayEntry.groupTotals.get(group.id);
        if (existing) {
          existing.groupName = group.name;
          existing.used = round1(existing.used + deltaUsed);
        } else {
          dayEntry.groupTotals.set(group.id, {
            groupName: group.name,
            used: deltaUsed,
          });
        }
      }
    }
  }

  const series = Array.from(trackers.values()).map((t) => t.series);
  const totalUsedPercent = round1(
    series.reduce((sum, s) => sum + s.totalUsedPercent, 0),
  );

  const dailyActivity: DailyUsageBucket[] = dayOrder.map((key) => {
    const entry = dailyMap.get(key)!;
    const byGroup = Array.from(entry.groupTotals.entries()).map(
      ([groupId, val]) => ({
        groupId,
        groupName: val.groupName,
        usedPercent: val.used,
      }),
    );
    const dayTotal = round1(byGroup.reduce((sum, g) => sum + g.usedPercent, 0));
    return {
      dateKey: entry.dateKey,
      label: entry.label,
      totalUsedPercent: dayTotal,
      snapshotCount: entry.snapshotTimestamps.size,
      intensityLevel: classifyUsageIntensity(dayTotal),
      byGroup,
    };
  });

  const activeDays = dailyActivity.filter(
    (d) => d.totalUsedPercent > 0 || d.snapshotCount > 0,
  ).length;

  return {
    series,
    dailyActivity,
    totalUsedPercent,
    activeDays,
  };
}

export function buildDashboardTrends(
  history: QuotaSnapshot[],
  referenceDate: Date = new Date(),
): DashboardTrends {
  return {
    fiveHour: buildUsageAnalyticsForKind(history, 'five_hour', referenceDate),
    weekly: buildUsageAnalyticsForKind(history, 'weekly', referenceDate),
    other: buildUsageAnalyticsForKind(history, 'other', referenceDate),
  };
}

export function buildDashboardViewModel(params: {
  collectorResult: CollectorResult;
  history: QuotaSnapshot[];
  preferences: UserPreferences;
}): QuotaDashboardViewModel {
  const { collectorResult, history, preferences } = params;

  const latestCached = history.length > 0 ? history[history.length - 1] : null;
  const activeSnapshot = collectorResult.snapshot ?? latestCached;
  const usingCachedSnapshot = !collectorResult.snapshot && latestCached !== null;

  let previousSnapshot: QuotaSnapshot | null = null;
  if (history.length >= 2) {
    previousSnapshot = history[history.length - 2];
  }

  const groups = buildGroupViews(activeSnapshot, previousSnapshot);
  const summary = buildSummary(groups, history.length);
  const refDate = new Date(collectorResult.checkedAt);
  const trends = buildDashboardTrends(
    history,
    Number.isNaN(refDate.getTime()) ? new Date() : refDate,
  );

  return {
    schemaVersion: CONTRACT_VERSION,
    status: collectorResult.status,
    checkedAt: collectorResult.checkedAt,
    agyPath: collectorResult.agyPath,
    usingCachedSnapshot,
    snapshotTimestamp: activeSnapshot?.timestamp ?? null,
    errorMessage: collectorResult.errorMessage,
    errorDetails: collectorResult.errorDetails,
    summary,
    groups,
    trends,
    rawJson: collectorResult.rawJson,
    preferences,
  };
}
