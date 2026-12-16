import {
  CONTRACT_VERSION,
  type BucketKind,
  type CollectorResult,
  type DashboardSummary,
  type DashboardTrends,
  type GroupHighlight,
  type HealthLevel,
  type ModelGroupView,
  type QuotaBucketView,
  type QuotaDashboardViewModel,
  type QuotaSnapshot,
  type TrendSeries,
  type UserPreferences,
} from '../shared/contract.js';
import { RETENTION_DAYS } from './storage.js';

export function classifyHealth(remainingFraction: number): HealthLevel {
  if (remainingFraction > 0.5) return 'healthy';
  if (remainingFraction >= 0.2) return 'warning';
  return 'critical';
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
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

function buildTrendSeriesForKind(
  history: QuotaSnapshot[],
  kind: BucketKind,
): TrendSeries[] {
  const seriesMap = new Map<string, TrendSeries>();

  for (const snap of history) {
    for (const group of snap.groups) {
      const matchingBuckets = group.buckets.filter((b) => b.kind === kind);
      if (matchingBuckets.length === 0) continue;

      // If multiple buckets of the same kind exist, track the most constrained one
      const lowest = matchingBuckets.reduce((min, b) =>
        b.remainingPercent < min.remainingPercent ? b : min,
      );

      let series = seriesMap.get(group.id);
      if (!series) {
        series = {
          groupId: group.id,
          groupName: group.name,
          kind,
          points: [],
        };
        seriesMap.set(group.id, series);
      } else {
        series.groupName = group.name;
      }

      series.points.push({
        timestamp: snap.timestamp,
        remainingPercent: lowest.remainingPercent,
      });
    }
  }

  return Array.from(seriesMap.values());
}

export function buildDashboardTrends(history: QuotaSnapshot[]): DashboardTrends {
  return {
    fiveHour: buildTrendSeriesForKind(history, 'five_hour'),
    weekly: buildTrendSeriesForKind(history, 'weekly'),
    other: buildTrendSeriesForKind(history, 'other'),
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

  // Previous snapshot for delta calculation
  let previousSnapshot: QuotaSnapshot | null = null;
  if (collectorResult.snapshot) {
    previousSnapshot = history.length >= 2 ? history[history.length - 2] : null;
  } else if (history.length >= 2) {
    previousSnapshot = history[history.length - 2];
  }

  const groups = buildGroupViews(activeSnapshot, previousSnapshot);
  const summary = buildSummary(groups, history.length);
  const trends = buildDashboardTrends(history);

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
