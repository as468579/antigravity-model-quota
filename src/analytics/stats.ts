import {
  CONTRACT_VERSION,
  type BucketKind,
  type CollectorResult,
  type DailyGroupSeries,
  type DailyUsageBucket,
  type DashboardSummary,
  type DashboardTrends,
  type GroupHighlight,
  type HealthLevel,
  type ModelGroupView,
  type QuotaBucketView,
  type QuotaDashboardViewModel,
  type QuotaSnapshot,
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

/**
 * Determines whether a bucket transitioned to a brand-new reset window.
 * If both resetTime timestamps are present and match within drift tolerance,
 * a small drop in used % is rolling regeneration within the SAME window (NOT a reset).
 */
function didBucketReset(
  prevUsed: number,
  prevResetTime: string | null,
  currUsed: number,
  currResetTime: string | null,
): boolean {
  if (prevResetTime && currResetTime) {
    const prevMs = new Date(prevResetTime).getTime();
    const currMs = new Date(currResetTime).getTime();
    if (Number.isFinite(prevMs) && Number.isFinite(currMs)) {
      return Math.abs(currMs - prevMs) > RESET_TIME_DRIFT_MS;
    }
  }
  // Fallback only when resetTime metadata is absent
  return currUsed + 5 < prevUsed;
}

interface BucketCursor {
  groupName: string;
  lastUsed: number;
  lastResetTime: string | null;
}

function buildUsageAnalyticsForKind(
  history: QuotaSnapshot[],
  kind: BucketKind,
  referenceDate: Date,
): UsageBucketAnalytics {
  const cursors = new Map<string, BucketCursor>();
  const groupNames = new Map<string, string>();

  // Prepare 7 independent calendar days ending on referenceDate (local time)
  const dailyMap = new Map<
    string,
    {
      dateKey: string;
      label: string;
      snapshotTimestamps: Set<string>;
      groupTotals: Map<string, number>;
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

      const activeBucket = matchingBuckets.reduce((min, b) =>
        b.remainingPercent < min.remainingPercent ? b : min,
      );
      const currUsed = round1(clampPercent(100 - activeBucket.remainingPercent));
      groupNames.set(group.id, group.name);

      const cursor = cursors.get(group.id);
      let deltaUsed = 0;

      if (!cursor) {
        // First observed snapshot includes current bucket usage as baseline
        deltaUsed = currUsed;
        cursors.set(group.id, {
          groupName: group.name,
          lastUsed: currUsed,
          lastResetTime: activeBucket.resetTime,
        });
      } else {
        cursor.groupName = group.name;
        const reset = didBucketReset(
          cursor.lastUsed,
          cursor.lastResetTime,
          currUsed,
          activeBucket.resetTime,
        );
        deltaUsed = reset
          ? currUsed
          : Math.max(0, round1(currUsed - cursor.lastUsed));
        cursor.lastUsed = currUsed;
        cursor.lastResetTime = activeBucket.resetTime;
      }

      if (dayEntry) {
        dayEntry.snapshotTimestamps.add(snap.timestamp);
        const prevDayTotal = dayEntry.groupTotals.get(group.id) ?? 0;
        dayEntry.groupTotals.set(group.id, round1(prevDayTotal + deltaUsed));
      }
    }
  }

  const groupIds = Array.from(groupNames.keys());
  const todayKey = dayOrder[dayOrder.length - 1];

  const dailyActivity: DailyUsageBucket[] = dayOrder.map((key) => {
    const entry = dailyMap.get(key)!;
    const byGroup = groupIds
      .filter((id) => entry.groupTotals.has(id))
      .map((id) => ({
        groupId: id,
        groupName: groupNames.get(id) ?? id,
        usedPercent: entry.groupTotals.get(id) ?? 0,
      }));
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

  const series: DailyGroupSeries[] = groupIds.map((groupId) => {
    const points = dayOrder.map((key) => {
      const entry = dailyMap.get(key)!;
      return {
        dateKey: entry.dateKey,
        label: entry.label,
        usedPercent: entry.groupTotals.get(groupId) ?? 0,
      };
    });
    const todayUsedPercent = dailyMap.get(todayKey)?.groupTotals.get(groupId) ?? 0;
    return {
      groupId,
      groupName: groupNames.get(groupId) ?? groupId,
      kind,
      todayUsedPercent,
      points,
    };
  });

  const todayBucket = dailyActivity[dailyActivity.length - 1];
  const todayUsedPercent = todayBucket ? todayBucket.totalUsedPercent : 0;
  const activeDays = dailyActivity.filter(
    (d) => d.totalUsedPercent > 0 || d.snapshotCount > 0,
  ).length;

  return {
    series,
    dailyActivity,
    todayUsedPercent,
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
