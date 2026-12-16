export const CONTRACT_VERSION = '1.0' as const;

export type QuotaStatus =
  | 'ok'
  | 'agy_not_installed'
  | 'not_authenticated'
  | 'error';

export type BucketKind = 'five_hour' | 'weekly' | 'other';

export type HealthLevel = 'healthy' | 'warning' | 'critical';

/** Raw normalized bucket produced by the Collector layer. */
export interface QuotaBucket {
  id: string;
  label: string;
  kind: BucketKind;
  remainingFraction: number;
  remainingPercent: number;
  resetTime: string | null;
  isFullUnused: boolean;
}

/** Raw normalized model group produced by the Collector layer. */
export interface ModelQuotaGroup {
  id: string;
  name: string;
  description: string;
  buckets: QuotaBucket[];
  lowestRemainingFraction: number;
}

/** Immutable point-in-time snapshot persisted by Storage. */
export interface QuotaSnapshot {
  timestamp: string;
  groups: ModelQuotaGroup[];
}

export interface UserPreferences {
  autoRefreshSeconds: number;
}

/** Result returned by any QuotaCollector implementation. */
export interface CollectorResult {
  status: QuotaStatus;
  checkedAt: string;
  agyPath: string | null;
  snapshot: QuotaSnapshot | null;
  rawJson?: string;
  errorMessage?: string;
  errorDetails?: string;
}

/** Interface allowing data sources to be swapped independently of Analytics & UI. */
export interface QuotaCollector {
  collect(): Promise<CollectorResult>;
}

/** Enriched bucket computed by the Analytics layer for UI rendering. */
export interface QuotaBucketView extends QuotaBucket {
  health: HealthLevel;
  deltaPercent: number | null;
}

/** Enriched model group computed by the Analytics layer for UI rendering. */
export interface ModelGroupView {
  id: string;
  name: string;
  description: string;
  health: HealthLevel;
  lowestRemainingFraction: number;
  lowestRemainingPercent: number;
  buckets: QuotaBucketView[];
}

export interface GroupHighlight {
  id: string;
  name: string;
  remainingPercent: number;
  health: HealthLevel;
}

export interface DashboardSummary {
  totalGroups: number;
  healthyCount: number;
  warningCount: number;
  criticalCount: number;
  averageRemainingPercent: number | null;
  mostAbundantGroup: GroupHighlight | null;
  mostConstrainedGroup: GroupHighlight | null;
  snapshotCount: number;
  retentionDays: number;
}

export interface TrendPoint {
  timestamp: string;
  remainingPercent: number;
}

export interface TrendSeries {
  groupId: string;
  groupName: string;
  kind: BucketKind;
  points: TrendPoint[];
}

export interface DashboardTrends {
  fiveHour: TrendSeries[];
  weekly: TrendSeries[];
  other: TrendSeries[];
}

/**
 * Versioned UI Contract (v1.0).
 * Every pluggable UI theme consumes ONLY this pre-computed ViewModel
 * and never parses raw CLI data or performs statistical aggregation.
 */
export interface QuotaDashboardViewModel {
  schemaVersion: typeof CONTRACT_VERSION;
  status: QuotaStatus;
  checkedAt: string;
  agyPath: string | null;
  usingCachedSnapshot: boolean;
  snapshotTimestamp: string | null;
  errorMessage?: string;
  errorDetails?: string;
  summary: DashboardSummary;
  groups: ModelGroupView[];
  trends: DashboardTrends;
  rawJson?: string;
  preferences: UserPreferences;
}
