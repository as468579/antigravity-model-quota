import type {
  ModelGroupView,
  QuotaDashboardViewModel,
  UsageBucketAnalytics,
} from '../shared/contract.js';

function healthStroke(health: ModelGroupView['health']): string {
  if (health === 'healthy') return 'var(--lc-easy)';
  if (health === 'warning') return 'var(--lc-medium)';
  return 'var(--lc-hard)';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCompactPercent(val: number): string {
  if (val <= 0) return '';
  if (val < 10) return `${Math.round(val * 10) / 10}`;
  return `${Math.round(val)}`;
}

/**
 * Renders the circular progress ring.
 * Outer ring shows overall average remaining quota;
 * inner ring highlights the most constrained model group.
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

  const arcFraction = 0.78;
  const outerTrackLen = outerC * arcFraction;
  const outerFillLen = outerTrackLen * Math.max(0, Math.min(1, avg / 100));

  const innerTrackLen = innerC * arcFraction;
  const innerFillLen = innerTrackLen * Math.max(0, Math.min(1, constrained / 100));

  const startAngle = 129.6;

  return `
    <div class="lc-ring-box">
      <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="平均剩餘額度 ${avg}%">
        <g transform="rotate(${startAngle} ${cx} ${cy})">
          <circle cx="${cx}" cy="${cy}" r="${outerR}" fill="none"
            stroke="var(--lc-card-elevated)" stroke-width="10" stroke-linecap="round"
            stroke-dasharray="${outerTrackLen.toFixed(2)} ${outerC.toFixed(2)}" />
          <circle cx="${cx}" cy="${cy}" r="${outerR}" fill="none"
            stroke="${healthStroke(ringHealth)}" stroke-width="10" stroke-linecap="round"
            stroke-dasharray="${outerFillLen.toFixed(2)} ${outerC.toFixed(2)}" />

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
 * Renders the 7-day daily usage heatmap strip from pre-computed analytics.
 */
export function renderSevenDayActivity(
  analytics: UsageBucketAnalytics,
  retentionDays: number,
  bucketTabLabel: string,
): string {
  const cellsHtml = analytics.dailyActivity
    .map((day) => {
      const breakdown = day.byGroup
        .map((g) => `${g.groupName}: ${g.usedPercent}%`)
        .join(' / ');
      const title = breakdown
        ? `${day.label}｜共消耗 ${day.totalUsedPercent}%（${breakdown}）· ${day.snapshotCount} 筆快照`
        : `${day.label}｜尚無使用紀錄`;
      const cellText = formatCompactPercent(day.totalUsedPercent);

      return `
        <div class="lc-heat-day" title="${escapeHtml(title)}">
          <span class="lc-heat-cell lvl-${day.intensityLevel}">${cellText ? `${cellText}%` : ''}</span>
          <span class="lc-heat-label">${escapeHtml(day.label)}</span>
        </div>
      `;
    })
    .join('');

  return `
    <div class="lc-activity-strip">
      <div>
        <div style="font-size:13px;font-weight:650">
          近 ${retentionDays} 天累計使用量（${escapeHtml(bucketTabLabel)}）：<span style="color:var(--lc-brand)">${analytics.totalUsedPercent}%</span>
        </div>
        <div style="font-size:11.5px;color:var(--lc-text-muted)">
          活躍監控天數 ${analytics.activeDays} / ${retentionDays} 天 · 方塊深淺代表當日實際消耗強度（可跨重置累加）
        </div>
      </div>
      <div class="lc-heat-row" aria-label="近 7 天每日使用量熱圖">
        ${cellsHtml}
      </div>
    </div>
  `;
}
