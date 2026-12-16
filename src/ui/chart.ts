import type { TrendSeries } from '../shared/contract.js';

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

function formatAxisTime(tsMs: number, spanMs: number): string {
  const d = new Date(tsMs);
  if (spanMs > 24 * 60 * 60 * 1000) {
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function computeNiceYMax(maxVal: number): number {
  if (maxVal <= 10) return 10;
  if (maxVal <= 20) return 20;
  if (maxVal <= 40) return 40;
  if (maxVal <= 60) return 60;
  if (maxVal <= 100) return 100;
  return Math.ceil(maxVal / 50) * 50;
}

export function renderLeetCodeTrendChart(
  container: HTMLElement,
  allSeries: TrendSeries[],
  hiddenGroupIds: Set<string>,
): void {
  const visible = allSeries
    .map((s, idx) => ({ series: s, color: lcSeriesColor(idx), idx }))
    .filter(({ series }) => !hiddenGroupIds.has(series.groupId));

  const timestamps: number[] = [];
  let maxUsage = 0;
  for (const { series } of visible) {
    for (const p of series.points) {
      const ms = new Date(p.timestamp).getTime();
      if (Number.isFinite(ms)) timestamps.push(ms);
      if (p.cumulativeUsedPercent > maxUsage) {
        maxUsage = p.cumulativeUsedPercent;
      }
    }
  }

  if (timestamps.length === 0) {
    container.innerHTML =
      '<div class="lc-chart-empty">尚無使用量紀錄，點擊「立即刷新」累積快照後將自動繪製累計使用曲線。</div>';
    return;
  }

  const width = 880;
  const height = 240;
  const pad = { top: 18, right: 20, bottom: 32, left: 48 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const minTs = Math.min(...timestamps);
  const maxTs = Math.max(...timestamps);
  const spanMs = Math.max(maxTs - minTs, 60_000);
  const yMax = computeNiceYMax(maxUsage);

  const xOf = (ts: number): number => {
    if (maxTs === minTs) return pad.left + plotW / 2;
    return pad.left + ((ts - minTs) / (maxTs - minTs)) * plotW;
  };
  const yOf = (val: number): number => {
    const clamped = Math.max(0, Math.min(yMax, val));
    return pad.top + ((yMax - clamped) / yMax) * plotH;
  };

  const defs = visible
    .map(
      ({ color, idx }) => `
      <linearGradient id="lc-area-${idx}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0%" stop-color="${color}" stop-opacity="0.24" />
        <stop offset="100%" stop-color="${color}" stop-opacity="0.0" />
      </linearGradient>
    `,
    )
    .join('');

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

  const xCount = maxTs === minTs ? 1 : 5;
  const xLabels = Array.from({ length: xCount }, (_, i) => {
    const ts =
      xCount === 1 ? minTs : minTs + ((maxTs - minTs) * i) / (xCount - 1);
    return `<text x="${xOf(ts)}" y="${height - 9}" text-anchor="middle" fill="var(--lc-text-muted)" font-size="11">${escapeHtml(formatAxisTime(ts, spanMs))}</text>`;
  }).join('');

  const bottomY = yOf(0);
  const layers = visible
    .map(({ series, color, idx }) => {
      const pts = series.points
        .map((p) => ({
          x: xOf(new Date(p.timestamp).getTime()),
          y: yOf(p.cumulativeUsedPercent),
        }))
        .filter((p) => Number.isFinite(p.x));

      const lineD = pts
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');

      const areaD =
        pts.length > 1
          ? `${lineD} L ${pts[pts.length - 1].x.toFixed(1)} ${bottomY.toFixed(1)} L ${pts[0].x.toFixed(1)} ${bottomY.toFixed(1)} Z`
          : '';

      const dots = pts
        .map(
          (p) =>
            `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="${color}" stroke="var(--lc-card)" stroke-width="1.6" />`,
        )
        .join('');

      return `
        ${areaD ? `<path d="${areaD}" fill="url(#lc-area-${idx})" />` : ''}
        ${pts.length > 1 ? `<path d="${lineD}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />` : ''}
        ${dots}
      `;
    })
    .join('');

  const uniqueTs = Array.from(new Set(timestamps)).sort((a, b) => a - b);

  container.innerHTML = `
    <div class="lc-chart-wrap">
      <svg class="lc-chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="近 7 天累計使用量曲線">
        <defs>${defs}</defs>
        ${yGrid}
        ${xLabels}
        <line id="lc-hover-line" x1="0" y1="${pad.top}" x2="0" y2="${bottomY}"
              stroke="var(--lc-brand)" stroke-dasharray="3 3" opacity="0.7" style="display:none" />
        ${layers}
        <rect id="lc-chart-hit" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair" />
      </svg>
      <div id="lc-tooltip" class="lc-tooltip" style="display:none"></div>
    </div>
  `;

  const svg = container.querySelector('svg');
  const hit = container.querySelector('#lc-chart-hit');
  const hoverLine = container.querySelector('#lc-hover-line') as SVGLineElement | null;
  const tooltip = container.querySelector('#lc-tooltip') as HTMLElement | null;
  if (!svg || !hit || !hoverLine || !tooltip) return;

  hit.addEventListener('mousemove', (e) => {
    const me = e as MouseEvent;
    const rect = svg.getBoundingClientRect();
    const relX = ((me.clientX - rect.left) / rect.width) * width;

    let nearest = uniqueTs[0];
    let best = Infinity;
    for (const ts of uniqueTs) {
      const dist = Math.abs(xOf(ts) - relX);
      if (dist < best) {
        best = dist;
        nearest = ts;
      }
    }

    const x = xOf(nearest);
    hoverLine.setAttribute('x1', x.toFixed(1));
    hoverLine.setAttribute('x2', x.toFixed(1));
    hoverLine.style.display = 'block';

    const rows = visible
      .map(({ series, color }) => {
        const pt = series.points.find(
          (p) => new Date(p.timestamp).getTime() === nearest,
        );
        if (!pt) return '';
        const inc =
          pt.deltaUsedPercent > 0
            ? `<span style="color:var(--lc-brand);font-size:11px;margin-left:4px">(+${pt.deltaUsedPercent}%)</span>`
            : '';
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px">
            <span style="display:inline-flex;align-items:center;gap:6px">
              <span class="lc-dot" style="background:${color}"></span>
              <span>${escapeHtml(series.groupName)}</span>
            </span>
            <span><strong>${pt.cumulativeUsedPercent}%</strong>${inc}</span>
          </div>
        `;
      })
      .filter(Boolean)
      .join('');

    tooltip.innerHTML = `
      <div style="color:var(--lc-text-muted);font-size:11px;margin-bottom:4px">
        ${escapeHtml(new Date(nearest).toLocaleString())} · 累計使用量
      </div>
      ${rows}
    `;
    tooltip.style.display = 'block';

    const leftPx = (x / width) * rect.width;
    const placeRight = leftPx < rect.width * 0.65;
    tooltip.style.left = placeRight ? `${leftPx + 12}px` : `${Math.max(8, leftPx - 210)}px`;
    tooltip.style.top = '10px';
  });

  hit.addEventListener('mouseleave', () => {
    hoverLine.style.display = 'none';
    tooltip.style.display = 'none';
  });
}
