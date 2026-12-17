import type {
  DailyGroupSeries,
  ModelGroupView,
  QuotaBucketView,
  QuotaDashboardViewModel,
} from '../shared/contract.js';
import { createQuotaBridge } from './sdk/bridge.js';
import { lcSeriesColor, renderDailyUsageChart } from './chart.js';
import { renderLeetCodeRing, renderSevenDayActivity } from './ring.js';

type TrendTab = 'fiveHour' | 'weekly' | 'other';

const rootEl = document.getElementById('app')!;
const bridge = createQuotaBridge('Model Quota');

const RETURN_REFRESH_COOLDOWN_MS = 15_000;

let currentVm: QuotaDashboardViewModel | null = null;
let isRefreshing = false;
let lastCheckedMs = 0;
let activeTrendTab: TrendTab = 'fiveHour';
let hiddenSeries = new Set<string>();
let confirmClearArmed = false;
let autoRefreshTimer: number | null = null;
let countdownTimer: number | null = null;
let toastState: { message: string; isError: boolean } | null = null;
let toastTimer: number | null = null;
let eventsDelegated = false;
let returnListenersAttached = false;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function showToast(message: string, isError = false): void {
  toastState = { message, isError };
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  renderToast();
  toastTimer = window.setTimeout(() => {
    toastState = null;
    renderToast();
  }, 3500);
}

function renderToast(): void {
  const existing = document.getElementById('lc-toast');
  if (!toastState) {
    existing?.remove();
    return;
  }
  const el = existing ?? document.createElement('div');
  el.id = 'lc-toast';
  el.className = `lc-toast${toastState.isError ? ' error' : ''}`;
  el.textContent = toastState.message;
  if (!existing) document.body.appendChild(el);
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function formatCountdown(isoTime: string | null, isFullUnused: boolean): string {
  if (isFullUnused || !isoTime) return '滿額（尚未啟動計時）';
  const diffMs = new Date(isoTime).getTime() - Date.now();
  if (!Number.isFinite(diffMs)) return '—';
  if (diffMs <= 0) return '即將重置';

  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s`;
  return `${mins}m ${secs}s`;
}

function formatLocalReset(isoTime: string | null): string {
  if (!isoTime) return '';
  const d = new Date(isoTime);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function extractModelTags(description: string): string[] {
  if (!description) return [];
  const cleaned = description.replace(/^Models within this group:\s*/i, '').trim();
  return cleaned
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 6);
}

function pickDefaultTrendTab(vm: QuotaDashboardViewModel): TrendTab {
  if (vm.trends[activeTrendTab].series.length > 0) return activeTrendTab;
  if (vm.trends.fiveHour.series.length > 0) return 'fiveHour';
  if (vm.trends.weekly.series.length > 0) return 'weekly';
  if (vm.trends.other.series.length > 0) return 'other';
  return 'fiveHour';
}

function renderBanner(vm: QuotaDashboardViewModel): string {
  if (vm.status === 'agy_not_installed') {
    return `
      <section class="lc-banner warn">
        <h2>尚未偵測到 Antigravity CLI（agy）</h2>
        <p>請在終端機安裝並登入官方 <code>agy</code> CLI，即可即時載入各模型額度：</p>
        <div class="lc-cmd-list">
          <div class="lc-cmd-row">
            <code>winget install Google.AntigravityCLI</code>
            <button class="lc-btn" data-copy="winget install Google.AntigravityCLI">複製</button>
          </div>
          <div class="lc-cmd-row">
            <code>agy</code>
            <button class="lc-btn" data-copy="agy">複製登入指令</button>
          </div>
        </div>
        <button class="lc-btn lc-btn-brand" data-action="refresh">我已安裝完成，重新檢查</button>
      </section>
    `;
  }

  if (vm.status === 'not_authenticated') {
    return `
      <section class="lc-banner warn">
        <h2>請先登入 Antigravity CLI</h2>
        <p>${escapeHtml(vm.errorMessage || '請在終端機執行 agy 完成個人 Google 帳號登入。')}</p>
        <div class="lc-cmd-list">
          <div class="lc-cmd-row">
            <code>agy</code>
            <button class="lc-btn" data-copy="agy">複製</button>
          </div>
        </div>
        <button class="lc-btn lc-btn-brand" data-action="refresh">已完成登入，重新整理</button>
      </section>
    `;
  }

  if (vm.status === 'error') {
    return `
      <section class="lc-banner err">
        <h2>最新查詢發生錯誤${vm.usingCachedSnapshot ? '（顯示上次快取紀錄）' : ''}</h2>
        <p>${escapeHtml(vm.errorMessage || '查詢模型額度時發生錯誤。')}</p>
        <button class="lc-btn lc-btn-brand" data-action="refresh">重新嘗試</button>
      </section>
    `;
  }

  return '';
}

function renderHeroOverviewCard(vm: QuotaDashboardViewModel): string {
  const s = vm.summary;
  const total = s.totalGroups;
  const abundant = s.mostAbundantGroup
    ? `${escapeHtml(s.mostAbundantGroup.name)} (${s.mostAbundantGroup.remainingPercent}%)`
    : '—';
  const constrained = s.mostConstrainedGroup
    ? `${escapeHtml(s.mostConstrainedGroup.name)} (${s.mostConstrainedGroup.remainingPercent}%)`
    : '—';

  return `
    <section class="lc-card">
      <div class="lc-card-head">
        <h2 class="lc-card-title">Quota Overview</h2>
        <span class="lc-card-meta">外環：平均 ｜ 內環：最低</span>
      </div>
      <div class="lc-ring-layout">
        ${renderLeetCodeRing(vm)}
        <div class="lc-tier-stack">
          <div class="lc-tier-pill">
            <span class="lc-tier-name easy">充裕 &gt;50%</span>
            <span class="lc-tier-count">${s.healthyCount}<span> / ${total}</span></span>
          </div>
          <div class="lc-tier-pill">
            <span class="lc-tier-name medium">注意 20–50%</span>
            <span class="lc-tier-count">${s.warningCount}<span> / ${total}</span></span>
          </div>
          <div class="lc-tier-pill">
            <span class="lc-tier-name hard">吃緊 &lt;20%</span>
            <span class="lc-tier-count">${s.criticalCount}<span> / ${total}</span></span>
          </div>
        </div>
      </div>
      <div class="lc-highlights-strip">
        <div class="lc-mini-stat">
          <div class="lc-mini-stat-label">目前最充裕</div>
          <div class="lc-mini-stat-val" title="${abundant}">${abundant}</div>
        </div>
        <div class="lc-mini-stat">
          <div class="lc-mini-stat-label">目前最吃緊</div>
          <div class="lc-mini-stat-val" title="${constrained}">${constrained}</div>
        </div>
      </div>
    </section>
  `;
}

function renderBucket(b: QuotaBucketView): string {
  const deltaHtml =
    b.deltaPercent !== null && b.deltaPercent !== 0
      ? `<span class="lc-delta ${b.deltaPercent > 0 ? 'up' : 'down'}">${b.deltaPercent > 0 ? '+' : ''}${b.deltaPercent}%</span>`
      : '';
  return `
    <div class="lc-bucket">
      <div class="lc-bucket-top">
        <span class="lc-bucket-name">${escapeHtml(b.label)}</span>
        <span class="lc-bucket-nums">
          ${deltaHtml}
          <span class="lc-bucket-pct">${b.remainingPercent}%</span>
        </span>
      </div>
      <div class="lc-bar-track">
        <div class="lc-bar-fill ${b.health}" style="width:${b.remainingPercent}%"></div>
      </div>
      <div class="lc-bucket-foot">
        <span class="js-countdown" data-reset="${escapeHtml(b.resetTime ?? '')}" data-full="${b.isFullUnused ? '1' : '0'}">${escapeHtml(formatCountdown(b.resetTime, b.isFullUnused))}</span>
        <span>${escapeHtml(formatLocalReset(b.resetTime))}</span>
      </div>
    </div>
  `;
}

function renderModelsCard(vm: QuotaDashboardViewModel): string {
  const groupsHtml = vm.groups
    .map((g: ModelGroupView) => {
      const tags = extractModelTags(g.description);
      return `
        <div class="lc-model-block">
          <div class="lc-model-header">
            <div>
              <h3 class="lc-model-name">
                <span class="lc-status-dot ${g.health}"></span>
                ${escapeHtml(g.name)}
              </h3>
              ${
                tags.length > 0
                  ? `<div class="lc-model-tags">${tags.map((t) => `<span class="lc-tag">${escapeHtml(t)}</span>`).join('')}</div>`
                  : ''
              }
            </div>
            <span class="lc-model-badge ${g.health}">${g.lowestRemainingPercent}%</span>
          </div>
          <div class="lc-buckets-grid">
            ${g.buckets.map(renderBucket).join('')}
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <section class="lc-card">
      <div class="lc-card-head">
        <h2 class="lc-card-title">Model Pools</h2>
        <span class="lc-card-meta">即時倒數重置</span>
      </div>
      <div class="lc-model-list">
        ${groupsHtml || '<div class="lc-chart-empty">尚無模型群組資料</div>'}
      </div>
    </section>
  `;
}

function renderTrendsCard(vm: QuotaDashboardViewModel): string {
  activeTrendTab = pickDefaultTrendTab(vm);
  const allTabs: Array<{ key: TrendTab; label: string; count: number }> = [
    { key: 'fiveHour', label: '5 小時額度', count: vm.trends.fiveHour.series.length },
    { key: 'weekly', label: '每週額度', count: vm.trends.weekly.series.length },
    { key: 'other', label: '其他額度', count: vm.trends.other.series.length },
  ];
  const tabs = allTabs.filter((t) => t.count > 0 || t.key === activeTrendTab);
  const activeTabInfo = allTabs.find((t) => t.key === activeTrendTab) ?? allTabs[0];
  const analytics = vm.trends[activeTrendTab];
  const series: DailyGroupSeries[] = analytics.series;

  const legend = series
    .map(
      (s, idx) => `
      <button class="lc-legend-pill ${hiddenSeries.has(s.groupId) ? 'muted' : ''}" data-toggle-series="${escapeHtml(s.groupId)}">
        <span class="lc-dot" style="background:${lcSeriesColor(idx)}"></span>
        <span>${escapeHtml(s.groupName)}</span>
        <span style="color:var(--lc-text-muted);font-size:11px">今日 ${s.todayUsedPercent}%</span>
      </button>
    `,
    )
    .join('');

  return `
    <section class="lc-card">
      <div class="lc-card-head">
        <h2 class="lc-card-title">Daily Quota Usage</h2>
        <div class="lc-actions">
          <div class="lc-tabs" role="tablist">
            ${tabs
              .map(
                (t) =>
                  `<button class="lc-tab ${t.key === activeTrendTab ? 'active' : ''}" data-trend-tab="${t.key}">${t.label}</button>`,
              )
              .join('')}
          </div>
          ${
            vm.summary.snapshotCount > 0
              ? `<button class="lc-btn lc-btn-ghost-danger" data-action="clear-history">${confirmClearArmed ? '再點一次確認清空' : '清空歷史'}</button>`
              : ''
          }
        </div>
      </div>
      ${renderSevenDayActivity(analytics, vm.summary.retentionDays, activeTabInfo.label)}
      ${legend ? `<div class="lc-legend">${legend}</div>` : ''}
      <div id="lc-trend-host"></div>
    </section>
  `;
}

function render(): void {
  if (!currentVm) return;
  const vm = currentVm;
  const autoSec = vm.preferences.autoRefreshSeconds;
  const tagClass =
    vm.status === 'ok' ? '' : vm.status === 'error' ? ' err' : ' warn';
  const tagLabel =
    vm.status === 'ok'
      ? 'Live'
      : vm.status === 'error'
        ? 'Error'
        : 'Setup';

  rootEl.innerHTML = `
    <header class="lc-topbar">
      <div class="lc-brand-group">
        <div class="lc-logo-badge">MQ</div>
        <div class="lc-title-wrap">
          <h1>
            Model Quota
            <span class="lc-live-tag${tagClass}">${tagLabel}</span>
          </h1>
          <p class="lc-subline">上次更新：${escapeHtml(new Date(vm.checkedAt).toLocaleString())}</p>
        </div>
      </div>
      <div class="lc-actions">
        <select id="auto-refresh-select" class="lc-select" aria-label="自動更新間隔" ${isRefreshing ? 'disabled' : ''}>
          <option value="0" ${autoSec === 0 ? 'selected' : ''}>自動更新：關閉</option>
          <option value="60" ${autoSec === 60 ? 'selected' : ''}>每 1 分鐘</option>
          <option value="300" ${autoSec === 300 ? 'selected' : ''}>每 5 分鐘</option>
          <option value="900" ${autoSec === 900 ? 'selected' : ''}>每 15 分鐘</option>
        </select>
        <button class="lc-btn lc-btn-brand" data-action="refresh" ${isRefreshing ? 'disabled' : ''}>
          ${isRefreshing ? '<span class="lc-spinner lc-spinner-sm"></span>刷新中…' : '立即刷新'}
        </button>
      </div>
    </header>

    ${renderBanner(vm)}

    ${
      vm.groups.length > 0
        ? `
          <div class="lc-hero-grid">
            ${renderHeroOverviewCard(vm)}
            ${renderModelsCard(vm)}
          </div>
        `
        : ''
    }

    ${renderTrendsCard(vm)}

    ${
      vm.rawJson
        ? `
          <details class="lc-console">
            <summary>Console · 原始 agy usage --json 輸出</summary>
            <pre class="lc-pre">${escapeHtml(vm.rawJson)}</pre>
          </details>
        `
        : ''
    }
  `;

  const trendHost = document.getElementById('lc-trend-host');
  if (trendHost) {
    renderDailyUsageChart(
      trendHost,
      vm.trends[activeTrendTab].series,
      vm.trends[activeTrendTab].dailyActivity,
      hiddenSeries,
    );
  }

  ensureDelegatedEvents();
  scheduleAutoRefresh(autoSec);
}

function ensureDelegatedEvents(): void {
  if (eventsDelegated) return;
  eventsDelegated = true;

  rootEl.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    if (target.closest('[data-action="refresh"]')) {
      void handleRefresh();
      return;
    }

    const copyBtn = target.closest<HTMLButtonElement>('[data-copy]');
    if (copyBtn) {
      const text = copyBtn.dataset.copy ?? '';
      void copyTextSafe(text).then((ok) => {
        if (ok) {
          const orig = copyBtn.textContent;
          copyBtn.textContent = '已複製';
          showToast('已複製指令到剪貼簿');
          window.setTimeout(() => {
            if (copyBtn.isConnected && orig) copyBtn.textContent = orig;
          }, 1400);
        } else {
          showToast('剪貼簿受限，請手動選取複製', true);
        }
      });
      return;
    }

    const tabBtn = target.closest<HTMLButtonElement>('[data-trend-tab]');
    if (tabBtn?.dataset.trendTab) {
      activeTrendTab = tabBtn.dataset.trendTab as TrendTab;
      render();
      return;
    }

    const toggleBtn = target.closest<HTMLButtonElement>('[data-toggle-series]');
    if (toggleBtn?.dataset.toggleSeries) {
      const id = toggleBtn.dataset.toggleSeries;
      if (hiddenSeries.has(id)) hiddenSeries.delete(id);
      else hiddenSeries.add(id);
      render();
      return;
    }

    if (target.closest('[data-action="clear-history"]')) {
      if (!confirmClearArmed) {
        confirmClearArmed = true;
        render();
        window.setTimeout(() => {
          if (confirmClearArmed) {
            confirmClearArmed = false;
            render();
          }
        }, 4000);
        return;
      }
      confirmClearArmed = false;
      void handleClearHistory();
    }
  });

  rootEl.addEventListener('change', (event) => {
    const target = event.target as HTMLElement | null;
    if (target && target.id === 'auto-refresh-select') {
      void handleSavePreferences(Number((target as HTMLSelectElement).value));
    }
  });
}

function scheduleAutoRefresh(seconds: number): void {
  if (autoRefreshTimer !== null) {
    window.clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
  if (seconds > 0) {
    autoRefreshTimer = window.setInterval(() => {
      if (!isRefreshing) void handleRefresh('auto');
    }, seconds * 1000);
  }
}

function startCountdownTicker(): void {
  if (countdownTimer !== null) return;
  countdownTimer = window.setInterval(() => {
    rootEl.querySelectorAll<HTMLElement>('.js-countdown').forEach((el) => {
      el.textContent = formatCountdown(
        el.dataset.reset || null,
        el.dataset.full === '1',
      );
    });
  }, 1000);
}

async function handleRefresh(reason: 'manual' | 'auto' | 'return' = 'manual'): Promise<void> {
  if (isRefreshing) return;
  isRefreshing = true;
  render();
  try {
    currentVm = await bridge.refresh();
    lastCheckedMs = Date.now();
    if (currentVm.status === 'ok') {
      const timeStr = new Date(currentVm.checkedAt).toLocaleTimeString();
      const prefix =
        reason === 'return'
          ? '切回頁面已自動更新'
          : reason === 'auto'
            ? '已定時更新額度'
            : '已更新額度';
      showToast(`${prefix}（${timeStr}）`);
    } else {
      showToast(currentVm.errorMessage || '重新檢查完成', true);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showToast(`刷新失敗：${msg}`, true);
    if (currentVm) {
      currentVm = { ...currentVm, status: 'error', errorMessage: msg };
    }
  } finally {
    isRefreshing = false;
    render();
  }
}

function maybeRefreshOnReturn(): void {
  if (!currentVm || isRefreshing) return;
  if (Date.now() - lastCheckedMs < RETURN_REFRESH_COOLDOWN_MS) return;
  void handleRefresh('return');
}

function setupReturnToViewRefresh(): void {
  if (returnListenersAttached) return;
  returnListenersAttached = true;

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      maybeRefreshOnReturn();
    }
  });

  window.addEventListener('focus', () => {
    maybeRefreshOnReturn();
  });

  if (typeof IntersectionObserver !== 'undefined') {
    let wasHidden = false;
    const observer = new IntersectionObserver((entries) => {
      const visible = entries.some((e) => e.isIntersecting);
      if (!visible) {
        wasHidden = true;
      } else if (wasHidden) {
        wasHidden = false;
        maybeRefreshOnReturn();
      }
    });
    observer.observe(rootEl);
  }
}

async function handleSavePreferences(autoRefreshSeconds: number): Promise<void> {
  try {
    currentVm = await bridge.savePreferences(autoRefreshSeconds);
    showToast(
      autoRefreshSeconds === 0
        ? '已關閉自動更新'
        : `已設定每 ${autoRefreshSeconds / 60} 分鐘自動更新`,
    );
    render();
  } catch (err) {
    showToast(
      `儲存設定失敗：${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
}

async function handleClearHistory(): Promise<void> {
  try {
    currentVm = await bridge.clearHistory();
    showToast('已清空歷史快照紀錄');
    render();
  } catch (err) {
    showToast(
      `清空歷史失敗：${err instanceof Error ? err.message : String(err)}`,
      true,
    );
  }
}

async function bootstrap(): Promise<void> {
  startCountdownTicker();
  setupReturnToViewRefresh();
  try {
    await bridge.connect({
      onLoading: () => {
        if (!currentVm) {
          rootEl.innerHTML = `
            <div class="lc-loading">
              <div class="lc-spinner" aria-hidden="true"></div>
              <p>Loading model quota dashboard…</p>
            </div>
          `;
        }
      },
      onData: (vm) => {
        currentVm = vm;
        lastCheckedMs = Date.now();
        isRefreshing = false;
        render();
      },
      onError: (msg) => {
        rootEl.innerHTML = `<section class="lc-banner err"><h2>初始化錯誤</h2><p>${escapeHtml(msg)}</p></section>`;
      },
    });
  } catch (err) {
    rootEl.innerHTML = `<section class="lc-banner err"><h2>無法連線至 Antigravity 宿主</h2><p>${escapeHtml(err instanceof Error ? err.message : String(err))}</p></section>`;
  }
}

void bootstrap();
