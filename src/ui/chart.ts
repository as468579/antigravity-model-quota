import type {
  DailyGroupSeries,
  DailyUsageBucket,
} from '../shared/contract.js';

const LC_PALETTE = [
  '#00b8a3',
  '#ffa116',
  '#38bdf8',
  '#a78bfa',
  '#ff375f',
  '#ffc01e',
];

export function lcSeriesColor(index: number): string {
  return LC_PALETTE[index % LC_PALETTE.length];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function computeNiceYMax(maxVal: number): number {
  if (maxVal <= 10) return 10;
  if (maxVal <= 20) return 20;
  if (maxVal <= 40) return 40;
  if (maxVal <= 60) return 60;
  if (maxVal <= 100) return 100;
  return Math.ceil(maxVal / 50) * 50;
}

/**
 * Renders a grouped daily usage bar chart (each calendar day calculated independently).
 */
export function renderDailyUsageChart(
  container: HTMLElement,
  allSeries: DailyGroupSeries[],
  dailyActivity: DailyUsageBucket[],
  hiddenGroupIds: Set<string>,
): void {
  const visible = allSeries
    .map((s, idx) => ({ series: s, color: lcSeriesColor(idx) }))
    .filter(({ series }) => !hiddenGroupIds.has(series.groupId));

  if (visible.length === 0 || dailyActivity.length === 0) {
    container.innerHTML =
      '<div class="lc-chart-empty">尚無每日使用量紀錄，點擊「立即刷新」即可開始記錄每日使用量。</div>';
    return;
  }

  let maxUsage = 0;
  for (const { series } of visible) {
    for (const p of series.points) {
      if (p.usedPercent > maxUsage) maxUsage = p.usedPercent;
    }
  }

  const width = 880;
  const height = 240;
  const pad = { top: 20, right: 20, bottom: 34, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const yMax = computeNiceYMax(maxUsage);
  const dayCount = dailyActivity.length;
  const slotW = plotW / dayCount;
  const groupGap = 4;
  const clusterW = Math.min(slotW * 0.66, visible.length * 32 + (visible.length - 1) * groupGap);
  const barW = Math.max(
    10,
    (clusterW - groupGap * (visible.length - 1)) / visible.length,
  );
  const bottomY = pad.top + plotH;

  const yOf = (val: number): number => {
    const clamped = Math.max(0, Math.min(yMax, val));
    return pad.top + ((yMax - clamped) / yMax) * plotH;
  };

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((r) => Math.round(yMax * r * 10) / 10);
  const yGrid = yTicks
    .map((t) => {
      const y = yOf(t);
      return `
        <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}"
              stroke="var(--lc-border)" stroke-dasharray="${t === 0 ? '' : '3 4'}" />
        <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end"
              fill="var(--lc-text-muted)" font-size="11">${t}%</text>
      `;
    })
    .join('');

  const barsAndLabels = dailyActivity
    .map((day, dayIdx) => {
      const slotLeft = pad.left + dayIdx * slotW;
      const slotCenter = slotLeft + slotW / 2;
      const clusterLeft = slotCenter - clusterW / 2;

      const dayBars = visible
        .map(({ series, color }, sIdx) => {
          const pt = series.points[dayIdx];
          const val = pt ? pt.usedPercent : 0;
          const x = clusterLeft + sIdx * (barW + groupGap);
          const y = yOf(val);
          const barH = Math.max(val > 0 ? 4 : 0, bottomY - y);
          const barY = bottomY - barH;
          const valueLabel =
            val > 0
              ? `<text x="${(x + barW / 2).toFixed(1)}" y="${Math.max(pad.top + 10, barY - 5).toFixed(1)}" text-anchor="middle" fill="var(--lc-text-secondary)" font-size="10.5" font-weight="600">${val}%</text>`
              : '';
          return `
            <rect x="${x.toFixed(1)}" y="${barY.toFixed(1)}" width="${barW.toFixed(1)}" height="${barH.toFixed(1)}"
                  rx="4" ry="4" fill="${color}" />
            ${valueLabel}
          `;
        })
        .join('');

      const isToday = dayIdx === dayCount - 1;
      const xLabel = `<text x="${slotCenter.toFixed(1)}" y="${height - 10}" text-anchor="middle"
        fill="${isToday ? 'var(--lc-text)' : 'var(--lc-text-muted)'}"
        font-weight="${isToday ? '700' : '500'}" font-size="11">${escapeHtml(isToday ? `${day.label} (今)` : day.label)}</text>`;

      return `
        <g class="lc-day-col" data-day-idx="${dayIdx}">
          <rect class="lc-day-bg" x="${(slotLeft + 4).toFixed(1)}" y="${pad.top}" width="${(slotW - 8).toFixed(1)}" height="${plotH}"
                rx="6" fill="var(--lc-surface-hover)" opacity="0" />
          ${dayBars}
          ${xLabel}
          <rect class="lc-day-hit" data-day-idx="${dayIdx}" x="${slotLeft.toFixed(1)}" y="${pad.top}" width="${slotW.toFixed(1)}" height="${plotH}"
                fill="transparent" style="cursor:pointer" />
        </g>
      `;
    })
    .join('');

  container.innerHTML = `
    <div class="lc-chart-wrap">
      <svg class="lc-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="每日使用量長條圖">
        ${yGrid}
        ${barsAndLabels}
      </svg>
      <div id="lc-tooltip" class="lc-tooltip" style="display:none"></div>
    </div>
  `;

  const svg = container.querySelector('svg');
  const tooltip = container.querySelector('#lc-tooltip') as HTMLElement | null;
  if (!svg || !tooltip) return;

  const dayCols = container.querySelectorAll<SVGGElement>('.lc-day-col');
  dayCols.forEach((col) => {
    const idx = Number(col.dataset.dayIdx);
    const bg = col.querySelector<SVGRectElement>('.lc-day-bg');
    const hit = col.querySelector<SVGRectElement>('.lc-day-hit');
    if (!hit || !bg) return;

    hit.addEventListener('mouseenter', () => {
      bg.setAttribute('opacity', '0.45');
      const day = dailyActivity[idx];
      if (!day) return;

      const rows = visible
        .map(({ series, color }) => {
          const val = series.points[idx]?.usedPercent ?? 0;
          return `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px">
              <span style="display:inline-flex;align-items:center;gap:6px">
                <span class="lc-dot" style="background:${color}"></span>
                <span>${escapeHtml(series.groupName)}</span>
              </span>
              <strong>${val}%</strong>
            </div>
          `;
        })
        .join('');

      tooltip.innerHTML = `
        <div style="color:var(--lc-text-muted);font-size:11px;margin-bottom:4px">
          ${escapeHtml(day.label)} · 當日使用量（${day.snapshotCount} 筆快照）
        </div>
        ${rows}
      `;
      tooltip.style.display = 'block';

      const rect = svg.getBoundingClientRect();
      const centerRatio = (pad.left + (idx + 0.5) * slotW) / width;
      const leftPx = centerRatio * rect.width;
      const placeRight = centerRatio < 0.65;
      tooltip.style.left = placeRight ? `${leftPx + 14}px` : `${Math.max(8, leftPx - 205)}px`;
      tooltip.style.top = '12px';
    });

    hit.addEventListener('mouseleave', () => {
      bg.setAttribute('opacity', '0');
      tooltip.style.display = 'none';
    });
  });
}
