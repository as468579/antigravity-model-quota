import type {
  ModelGroupView,
  QuotaDashboardViewModel,
} from '../../../shared/contract.js';

function healthStroke(health: ModelGroupView['health']): string {
  if (health === 'healthy') return 'var(--lc-easy)';
  if (health === 'warning') return 'var(--lc-medium)';
  return 'var(--lc-hard)';
}

/**
 * Renders the iconic LeetCode circular progress ring.
 * Outer ring shows overall average remaining quota;
 * inner subtle ring shows the most constrained model group so bottlenecks stand out immediately.
 */
export function renderLeetCodeRing(vm: QuotaDashboardViewModel): string {
  const avg = vm.summary.averageRemainingPercent ?? 0;
  const constrained = vm.summary.mostConstrainedGroup?.remainingPercent ?? avg;
  const ringHealth =
    vm.summary.criticalCount > 0
      ? 'critical'
      : vm.summary.warningCount > 0
        ? 'warning'
        : 'healthy';

  const size = 180;
  const cx = size / 2;
  const cy = size / 2;
  const outerR = 72;
  const innerR = 57;
  const outerC = 2 * Math.PI * outerR;
  const innerC = 2 * Math.PI * innerR;

  // 270-degree open-bottom LeetCode gauge arc
  const arcFraction = 0.78;
  const outerTrackLen = outerC * arcFraction;
  const outerFillLen = outerTrackLen * Math.max(0, Math.min(1, avg / 100));

  const innerTrackLen = innerC * arcFraction;
  const innerFillLen = innerTrackLen * Math.max(0, Math.min(1, constrained / 100));

  const startAngle = 129.6; // Centers the 280.8deg arc symmetrically at the bottom

  return `
    <div class="lc-ring-box">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="平均剩餘額度 ${avg}%">
        <g transform="rotate(${startAngle} ${cx} ${cy})">
          <!-- Outer Track (Average Remaining) -->
          <circle cx="${cx}" cy="${cy}" r="${outerR}" fill="none"
            stroke="var(--lc-card-elevated)" stroke-width="10" stroke-linecap="round"
            stroke-dasharray="${outerTrackLen.toFixed(2)} ${outerC.toFixed(2)}" />
          <circle cx="${cx}" cy="${cy}" r="${outerR}" fill="none"
            stroke="${healthStroke(ringHealth)}" stroke-width="10" stroke-linecap="round"
            stroke-dasharray="${outerFillLen.toFixed(2)} ${outerC.toFixed(2)}" />

          <!-- Inner Track (Most Constrained Group) -->
          <circle cx="${cx}" cy="${cy}" r="${innerR}" fill="none"
            stroke="var(--lc-card-elevated)" stroke-width="5" stroke-linecap="round" opacity="0.7"
            stroke-dasharray="${innerTrackLen.toFixed(2)} ${innerC.toFixed(2)}" />
          <circle cx="${cx}" cy="${cy}" r="${innerR}" fill="none"
            stroke="var(--lc-brand)" stroke-width="5" stroke-linecap="round"
            stroke-dasharray="${innerFillLen.toFixed(2)} ${innerC.toFixed(2)}" />
        </g>
      </svg>
      <div class="lc-ring-center">
        <div class="lc-ring-value">${avg}<span class="lc-ring-unit">%</span></div>
        <div class="lc-ring-label">平均剩餘額度</div>
        <div class="lc-ring-sub">${vm.summary.totalGroups} 個模型群組</div>
      </div>
    </div>
  `;
}

/**
 * Renders a compact 7-day LeetCode contribution-style activity strip
 * showing how many quota snapshots were recorded on each of the last 7 days.
 */
export function renderSevenDayActivity(vm: QuotaDashboardViewModel): string {
  const dayCounts = new Map<string, number>();
  const allSeries = [
    ...vm.trends.fiveHour,
    ...vm.trends.weekly,
    ...vm.trends.other,
  ];

  // Count unique snapshot timestamps per local calendar day
  const uniqueTimestamps = new Set<string>();
  for (const s of allSeries) {
    for (const p of s.points) {
      uniqueTimestamps.add(p.timestamp);
    }
  }

  for (const ts of uniqueTimestamps) {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) continue;
    const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    dayCounts.set(key, (dayCounts.get(key) ?? 0) + 1);
  }

  const today = new Date();
  const days: Array<{ label: string; count: number; level: number; title: string }> = [];
  for (let offset = 6; offset >= 0; offset--) {
    const d = new Date(today);
    d.setDate(today.getDate() - offset);
    const key = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    const count = dayCounts.get(key) ?? 0;
    const level = count === 0 ? 0 : count <= 2 ? 1 : count <= 6 ? 2 : 3;
    days.push({
      label: `${d.getMonth() + 1}/${d.getDate()}`,
      count,
      level,
      title: `${d.getMonth() + 1}/${d.getDate()}：${count} 筆快照`,
    });
  }

  const activeDays = days.filter((d) => d.count > 0).length;

  return `
    <div class="lc-activity-strip">
      <div>
        <div style="font-size:13px;font-weight:650">
          近 ${vm.summary.retentionDays} 天紀錄：${vm.summary.snapshotCount} 筆快照
        </div>
        <div style="font-size:11.5px;color:var(--lc-text-muted)">
          活躍監控天數 ${activeDays} / 7 天（自動滾動保留）
        </div>
      </div>
      <div class="lc-heat-row" aria-label="近 7 天快照活躍格點">
        ${days
          .map(
            (d) => `
            <div class="lc-heat-day" title="${d.title}">
              <span class="lc-heat-cell lvl-${d.level}">${d.count > 0 ? d.count : ''}</span>
              <span class="lc-heat-label">${d.label}</span>
            </div>
          `,
          )
          .join('')}
      </div>
    </div>
  `;
}
