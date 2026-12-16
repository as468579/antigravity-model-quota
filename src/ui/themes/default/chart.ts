import type { TrendSeries } from '../../../shared/contract.js';

const PALETTE = [
  '#2563eb',
  '#10b981',
  '#f59e0b',
  '#8b5cf6',
  '#ec4899',
  '#06b6d4',
  '#f97316',
];

export function seriesColor(index: number): string {
  return PALETTE[index % PALETTE.length];
}

function formatAxisTime(tsMs: number, spanMs: number): string {
  const d = new Date(tsMs);
  if (spanMs > 24 * 60 * 60 * 1000) {
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderTrendChart(
  container: HTMLElement,
  allSeries: TrendSeries[],
  hiddenGroupIds: Set<string>,
): void {
  const visibleSeries = allSeries
    .map((s, idx) => ({ series: s, color: seriesColor(idx) }))
    .filter(({ series }) => !hiddenGroupIds.has(series.groupId));

  const allTimestamps: number[] = [];
  for (const { series } of visibleSeries) {
    for (const p of series.points) {
      const ms = new Date(p.timestamp).getTime();
      if (Number.isFinite(ms)) allTimestamps.push(ms);
    }
  }

  if (allTimestamps.length === 0) {
    container.innerHTML =
      '<div class="chart-empty">尚無足夠的歷史快照資料，刷新幾次後即可在此查看消耗趨勢曲線。</div>';
    return;
  }

  const width = 820;
  const height = 250;
  const pad = { top: 18, right: 22, bottom: 34, left: 46 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const minTs = Math.min(...allTimestamps);
  const maxTs = Math.max(...allTimestamps);
  const spanMs = Math.max(maxTs - minTs, 60_000);

  const xOf = (ts: number): number => {
    if (maxTs === minTs) return pad.left + plotW / 2;
    return pad.left + ((ts - minTs) / (maxTs - minTs)) * plotW;
  };
  const yOf = (pct: number): number => {
    const clamped = Math.max(0, Math.min(100, pct));
    return pad.top + ((100 - clamped) / 100) * plotH;
  };

  const yTicks = [0, 25, 50, 75, 100];
  const gridLines = yTicks
    .map((t) => {
      const y = yOf(t);
      return `
        <line x1="${pad.left}" y1="${y}" x2="${width - pad.right}" y2="${y}"
              stroke="var(--border-subtle)" stroke-dasharray="${t === 0 ? '' : '3 4'}" />
        <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end"
              fill="var(--text-dim)" font-size="11">${t}%</text>
      `;
    })
    .join('');

  const xTickCount = maxTs === minTs ? 1 : 5;
  const xTicks = Array.from({ length: xTickCount }, (_, i) => {
    const ts =
      xTickCount === 1
        ? minTs
        : minTs + ((maxTs - minTs) * i) / (xTickCount - 1);
    const x = xOf(ts);
    return `<text x="${x}" y="${height - 10}" text-anchor="middle" fill="var(--text-dim)" font-size="11">${escapeHtml(formatAxisTime(ts, spanMs))}</text>`;
  }).join('');

  const paths = visibleSeries
    .map(({ series, color }) => {
      const pts = series.points
        .map((p) => ({
          x: xOf(new Date(p.timestamp).getTime()),
          y: yOf(p.remainingPercent),
          pct: p.remainingPercent,
          ts: p.timestamp,
        }))
        .filter((p) => Number.isFinite(p.x));

      const pathD = pts
        .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`)
        .join(' ');

      const circles = pts
        .map(
          (p) =>
            `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="3.5" fill="${color}" stroke="var(--bg-card)" stroke-width="1.5" />`,
        )
        .join('');

      return `
        ${pts.length > 1 ? `<path d="${pathD}" fill="none" stroke="${color}" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />` : ''}
        ${circles}
      `;
    })
    .join('');

  // Collect unique sorted timestamps for hover interaction
  const uniqueTs = Array.from(new Set(allTimestamps)).sort((a, b) => a - b);

  container.innerHTML = `
    <div class="chart-canvas-wrap">
      <svg class="chart-svg" viewBox="0 0 ${width} ${height}" role="img" aria-label="近 7 天額度消耗趨勢圖">
        ${gridLines}
        ${xTicks}
        <line id="hover-line" x1="0" y1="${pad.top}" x2="0" y2="${height - pad.bottom}"
              stroke="var(--border-color)" stroke-dasharray="3 3" style="display:none" />
        ${paths}
        <rect id="chart-hit" x="${pad.left}" y="${pad.top}" width="${plotW}" height="${plotH}"
              fill="transparent" style="cursor:crosshair" />
      </svg>
      <div id="chart-tooltip" class="chart-tooltip" style="display:none"></div>
    </div>
  `;

  const svg = container.querySelector('svg');
  const hit = container.querySelector('#chart-hit');
  const hoverLine = container.querySelector('#hover-line') as SVGLineElement | null;
  const tooltip = container.querySelector('#chart-tooltip') as HTMLElement | null;

  if (!svg || !hit || !hoverLine || !tooltip) return;

  hit.addEventListener('mousemove', (event) => {
    const mouseEvent = event as MouseEvent;
    const rect = svg.getBoundingClientRect();
    const relX = ((mouseEvent.clientX - rect.left) / rect.width) * width;

    let nearestTs = uniqueTs[0];
    let minDist = Infinity;
    for (const ts of uniqueTs) {
      const dist = Math.abs(xOf(ts) - relX);
      if (dist < minDist) {
        minDist = dist;
        nearestTs = ts;
      }
    }

    const x = xOf(nearestTs);
    hoverLine.setAttribute('x1', x.toFixed(1));
    hoverLine.setAttribute('x2', x.toFixed(1));
    hoverLine.style.display = 'block';

    const rows = visibleSeries
      .map(({ series, color }) => {
        const pt = series.points.find(
          (p) => new Date(p.timestamp).getTime() === nearestTs,
        );
        if (!pt) return '';
        return `
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-top:4px">
            <span style="display:inline-flex;align-items:center;gap:6px">
              <span class="legend-dot" style="background:${color}"></span>
              <span>${escapeHtml(series.groupName)}</span>
            </span>
            <strong>${pt.remainingPercent}%</strong>
          </div>
        `;
      })
      .filter(Boolean)
      .join('');

    tooltip.innerHTML = `
      <div style="color:var(--text-muted);font-size:11px;margin-bottom:4px">
        ${escapeHtml(new Date(nearestTs).toLocaleString())}
      </div>
      ${rows}
    `;
    tooltip.style.display = 'block';

    const leftPx = ((x / width) * rect.width);
    const placeRight = leftPx < rect.width * 0.65;
    tooltip.style.left = placeRight ? `${leftPx + 12}px` : `${Math.max(8, leftPx - 180)}px`;
    tooltip.style.top = '12px';
  });

  hit.addEventListener('mouseleave', () => {
    hoverLine.style.display = 'none';
    tooltip.style.display = 'none';
  });
}
