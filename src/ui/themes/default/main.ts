import type {
  HealthLevel,
  ModelGroupView,
  QuotaBucketView,
  QuotaDashboardViewModel,
  TrendSeries,
} from '../../../shared/contract.js';
import { createQuotaBridge } from '../../sdk/bridge.js';
import { renderTrendChart, seriesColor } from './chart.js';

type TrendTab = 'fiveHour' | 'weekly' | 'other';

const rootEl = document.getElementById('app')!;
const bridge = createQuotaBridge('Model Quota');

let currentVm: QuotaDashboardViewModel | null = null;
let isRefreshing = false;
let activeTrendTab: TrendTab = 'fiveHour';
let hiddenSeries = new Set<string>();
let confirmClearArmed = false;
let autoRefreshTimer: number | null = null;
let countdownTimer: number | null = null;
let toastState: { message: string; isError: boolean } | null = null;
let toastTimer: number | null = null;
let eventsDelegated = false;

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
  const existing = document.getElementById('mq-toast');
  if (!toastState) {
    existing?.remove();
    return;
  }
  const el = existing ?? document.createElement('div');
  el.id = 'mq-toast';
  el.className = `toast${toastState.isError ? ' toast-error' : ''}`;
  el.textContent = toastState.message;
  if (!existing) document.body.appendChild(el);
}

async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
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

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function healthLabel(health: HealthLevel): string {
  if (health === 'healthy') return '充裕';
  if (health === 'warning') return '注意';
  return '吃緊';
}

function formatCountdown(isoTime: string | null, isFullUnused: boolean): string {
  if (isFullUnused || !isoTime) {
    return '滿額（尚未啟動重置計時）';
  }
  const diffMs = new Date(isoTime).getTime() - Date.now();
  if (!Number.isFinite(diffMs)) return '—';
  if (diffMs <= 0) return '即將重置（請重新整理）';

  const totalSec = Math.floor(diffMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  if (days > 0) return `${days} 天 ${hours} 小時 ${mins} 分後重置`;
  if (hours > 0) return `${hours} 小時 ${mins} 分 ${secs} 秒後重置`;
  return `${mins} 分 ${secs} 秒後重置`;
}

function formatLocalTime(isoTime: string | null): string {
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

function formatDelta(delta: number | null): string {
  if (delta === null || delta === 0) return '';
  const sign = delta > 0 ? '+' : '';
  const cls = delta > 0 ? 'delta delta-up' : 'delta delta-down';
  return `<span class="${cls}">${sign}${delta}%</span>`;
}

function pickDefaultTrendTab(vm: QuotaDashboardViewModel): TrendTab {
  if (vm.trends[activeTrendTab].length > 0) return activeTrendTab;
  if (vm.trends.fiveHour.length > 0) return 'fiveHour';
  if (vm.trends.weekly.length > 0) return 'weekly';
  if (vm.trends.other.length > 0) return 'other';
  return 'fiveHour';
}

function renderStatusBanner(vm: QuotaDashboardViewModel): string {
  if (vm.status === 'agy_not_installed') {
    return `
      <section class="banner banner-warning">
        <h2>尚未偵測到 Antigravity CLI（agy）</h2>
        <p>本儀表板透過官方 <code>agy usage --json</code> 取得個人帳號的各模型剩餘額度。請在 PowerShell 安裝並登入一次同一組 Google 帳號：</p>
        <div class="cmd-list">
          <div class="cmd-row">
            <code>winget install Google.AntigravityCLI</code>
            <button class="btn" data-copy="winget install Google.AntigravityCLI">複製</button>
          </div>
          <div class="cmd-row">
            <code>irm https://antigravity.google/cli/install.ps1 | iex</code>
            <button class="btn" data-copy="irm https://antigravity.google/cli/install.ps1 | iex">複製</button>
          </div>
          <div class="cmd-row">
            <code>agy</code>
            <button class="btn" data-copy="agy">複製登入指令</button>
          </div>
        </div>
        <button class="btn btn-primary" data-action="refresh">我已安裝完成，重新檢查</button>
      </section>
    `;
  }

  if (vm.status === 'not_authenticated') {
    return `
      <section class="banner banner-warning">
        <h2>請先登入 Antigravity CLI</h2>
        <p>${escapeHtml(vm.errorMessage || '偵測到 agy 尚未登入個人 Google 帳號。')} 請開啟終端機執行以下指令完成瀏覽器授權：</p>
        <div class="cmd-list">
          <div class="cmd-row">
            <code>agy</code>
            <button class="btn" data-copy="agy">複製</button>
          </div>
        </div>
        <button class="btn btn-primary" data-action="refresh">已完成登入，重新整理</button>
      </section>
    `;
  }

  if (vm.status === 'error') {
    return `
      <section class="banner banner-error">
        <h2>最新查詢發生錯誤${vm.usingCachedSnapshot ? '（目前顯示上次成功紀錄）' : ''}</h2>
        <p>${escapeHtml(vm.errorMessage || '查詢模型額度時發生未知錯誤。')}</p>
        ${vm.errorDetails ? `<pre class="raw-pre" style="margin-bottom:10px">${escapeHtml(vm.errorDetails)}</pre>` : ''}
        <button class="btn btn-primary" data-action="refresh">重新嘗試</button>
      </section>
    `;
  }

  return '';
}

function renderSummary(vm: QuotaDashboardViewModel): string {
  const s = vm.summary;
  const avgText =
    s.averageRemainingPercent !== null ? `${s.averageRemainingPercent}%` : '—';
  const abundant = s.mostAbundantGroup
    ? `${escapeHtml(s.mostAbundantGroup.name)}`
    : '—';
  const abundantSub = s.mostAbundantGroup
    ? `剩餘 ${s.mostAbundantGroup.remainingPercent}%`
    : '尚無資料';
  const constrained = s.mostConstrainedGroup
    ? `${escapeHtml(s.mostConstrainedGroup.name)}`
    : '—';
  const constrainedSub = s.mostConstrainedGroup
    ? `剩餘 ${s.mostConstrainedGroup.remainingPercent}%（${healthLabel(s.mostConstrainedGroup.health)}）`
    : '尚無資料';

  return `
    <section class="summary-grid" aria-label="總覽摘要">
      <div class="kpi-card">
        <div class="kpi-label">模型群組數</div>
        <div class="kpi-value">${s.totalGroups}</div>
        <div class="kpi-sub">充裕 ${s.healthyCount} · 注意 ${s.warningCount} · 吃緊 ${s.criticalCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">平均剩餘額度</div>
        <div class="kpi-value">${avgText}</div>
        <div class="kpi-sub">依各群組最吃緊額度桶計算</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">目前最充裕</div>
        <div class="kpi-value" title="${abundant}">${abundant}</div>
        <div class="kpi-sub">${abundantSub}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">目前最吃緊</div>
        <div class="kpi-value" title="${constrained}">${constrained}</div>
        <div class="kpi-sub">${constrainedSub}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">歷史快照（近 ${s.retentionDays} 天）</div>
        <div class="kpi-value">${s.snapshotCount}</div>
        <div class="kpi-sub">自動保存於本機 Plugin 資料夾</div>
      </div>
    </section>
  `;
}

function renderBucket(b: QuotaBucketView): string {
  const countdown = formatCountdown(b.resetTime, b.isFullUnused);
  const localReset = b.resetTime ? formatLocalTime(b.resetTime) : '';
  return `
    <div class="bucket-item">
      <div class="bucket-top">
        <span class="bucket-label">${escapeHtml(b.label)}</span>
        <span class="bucket-pct-wrap">
          ${formatDelta(b.deltaPercent)}
          <span class="bucket-pct">${b.remainingPercent}%</span>
        </span>
      </div>
      <div class="progress-track">
        <div class="progress-fill fill-${b.health}" style="width:${b.remainingPercent}%"></div>
      </div>
      <div class="bucket-meta">
        <span class="js-countdown" data-reset="${escapeHtml(b.resetTime ?? '')}" data-full="${b.isFullUnused ? '1' : '0'}">${escapeHtml(countdown)}</span>
        <span>${escapeHtml(localReset)}</span>
      </div>
    </div>
  `;
}

function renderGroupCard(g: ModelGroupView): string {
  return `
    <article class="group-card">
      <div class="group-head">
        <div>
          <h3 class="group-title">${escapeHtml(g.name)}</h3>
          ${g.description ? `<p class="group-desc">${escapeHtml(g.description)}</p>` : ''}
        </div>
        <span class="pill pill-${g.health}">${healthLabel(g.health)} · ${g.lowestRemainingPercent}%</span>
      </div>
      <div class="bucket-list">
        ${g.buckets.map(renderBucket).join('')}
      </div>
    </article>
  `;
}

function renderTrendsSection(vm: QuotaDashboardViewModel): string {
  activeTrendTab = pickDefaultTrendTab(vm);
  const allTabs: Array<{ key: TrendTab; label: string; count: number }> = [
    { key: 'fiveHour', label: '5 小時額度', count: vm.trends.fiveHour.length },
    { key: 'weekly', label: '每週額度', count: vm.trends.weekly.length },
    { key: 'other', label: '其他額度', count: vm.trends.other.length },
  ];
  const tabs = allTabs.filter((t) => t.count > 0 || t.key === activeTrendTab);

  const series: TrendSeries[] = vm.trends[activeTrendTab];

  const legend = series
    .map(
      (s, idx) => `
        <button class="legend-chip ${hiddenSeries.has(s.groupId) ? 'muted' : ''}" data-toggle-series="${escapeHtml(s.groupId)}">
          <span class="legend-dot" style="background:${seriesColor(idx)}"></span>
          <span>${escapeHtml(s.groupName)}</span>
        </button>
      `,
    )
    .join('');

  return `
    <div class="section-header">
      <h2>近 ${vm.summary.retentionDays} 天額度消耗趨勢</h2>
      <div class="controls">
        <div class="tab-group" role="tablist">
          ${tabs
            .map(
              (t) =>
                `<button class="tab-btn ${t.key === activeTrendTab ? 'active' : ''}" data-trend-tab="${t.key}">${t.label}</button>`,
            )
            .join('')}
        </div>
        ${
          vm.summary.snapshotCount > 0
            ? `<button class="btn btn-danger-ghost" data-action="clear-history">${confirmClearArmed ? '再次點擊確認清空' : '清空歷史'}</button>`
            : ''
        }
      </div>
    </div>
    <section class="chart-card">
      ${legend ? `<div class="chart-legend">${legend}</div>` : ''}
      <div id="trend-chart-host"></div>
    </section>
  `;
}

function render(): void {
  if (!currentVm) return;
  const vm = currentVm;
  const lastUpdated = new Date(vm.checkedAt).toLocaleString();
  const autoSec = vm.preferences.autoRefreshSeconds;

  rootEl.innerHTML = `
    <header class="header">
      <div class="title-block">
        <h1>Model Quota Monitor</h1>
        <p class="subtitle">
          <span>上次檢查：${escapeHtml(lastUpdated)}</span>
          ${vm.agyPath ? `<span>CLI：<code>${escapeHtml(vm.agyPath)}</code></span>` : ''}
        </p>
      </div>
      <div class="controls">
        <label class="select-wrap">
          <span>自動更新</span>
          <select id="auto-refresh-select" ${isRefreshing ? 'disabled' : ''}>
            <option value="0" ${autoSec === 0 ? 'selected' : ''}>關閉</option>
            <option value="60" ${autoSec === 60 ? 'selected' : ''}>每 1 分鐘</option>
            <option value="300" ${autoSec === 300 ? 'selected' : ''}>每 5 分鐘</option>
            <option value="900" ${autoSec === 900 ? 'selected' : ''}>每 15 分鐘</option>
          </select>
        </label>
        <button class="btn btn-primary" data-action="refresh" ${isRefreshing ? 'disabled' : ''}>
          ${isRefreshing ? '<span class="spinner spinner-sm"></span>刷新中…' : '立即刷新'}
        </button>
      </div>
    </header>

    ${renderStatusBanner(vm)}
    ${vm.groups.length > 0 ? renderSummary(vm) : ''}

    ${
      vm.groups.length > 0
        ? `
          <div class="section-header">
            <h2>各模型群組剩餘額度</h2>
          </div>
          <section class="groups-grid">
            ${vm.groups.map(renderGroupCard).join('')}
          </section>
        `
        : ''
    }

    ${renderTrendsSection(vm)}

    ${
      vm.rawJson
        ? `
          <details class="raw-details">
            <summary>展開檢視原始 agy usage --json 回傳內容</summary>
            <pre class="raw-pre">${escapeHtml(vm.rawJson)}</pre>
          </details>
        `
        : ''
    }
  `;

  const chartHost = document.getElementById('trend-chart-host');
  if (chartHost) {
    renderTrendChart(chartHost, vm.trends[activeTrendTab], hiddenSeries);
  }

  ensureDelegatedEvents();
  scheduleAutoRefresh(vm.preferences.autoRefreshSeconds);
}

function ensureDelegatedEvents(): void {
  if (eventsDelegated) return;
  eventsDelegated = true;

  rootEl.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const refreshBtn = target.closest<HTMLButtonElement>('[data-action="refresh"]');
    if (refreshBtn) {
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
          showToast('剪貼簿受限，請直接選取指令複製', true);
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

    const clearBtn = target.closest<HTMLButtonElement>('[data-action="clear-history"]');
    if (clearBtn) {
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
      const select = target as HTMLSelectElement;
      void handleSavePreferences(Number(select.value));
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
      if (!isRefreshing) void handleRefresh();
    }, seconds * 1000);
  }
}

function startCountdownTicker(): void {
  if (countdownTimer !== null) return;
  countdownTimer = window.setInterval(() => {
    rootEl.querySelectorAll<HTMLElement>('.js-countdown').forEach((el) => {
      const reset = el.dataset.reset || null;
      const isFull = el.dataset.full === '1';
      el.textContent = formatCountdown(reset, isFull);
    });
  }, 1000);
}

async function handleRefresh(): Promise<void> {
  if (isRefreshing) return;
  isRefreshing = true;
  render();
  try {
    currentVm = await bridge.refresh();
    if (currentVm.status === 'ok') {
      showToast(`已更新額度（${new Date(currentVm.checkedAt).toLocaleTimeString()}）`);
    } else {
      showToast(currentVm.errorMessage || '重新檢查完成，尚未取得額度', true);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    showToast(`刷新失敗：${msg}`, true);
    if (currentVm) {
      currentVm = {
        ...currentVm,
        status: 'error',
        errorMessage: msg,
      };
    }
  } finally {
    isRefreshing = false;
    render();
  }
}

async function handleSavePreferences(autoRefreshSeconds: number): Promise<void> {
  try {
    currentVm = await bridge.savePreferences(autoRefreshSeconds);
    const label =
      autoRefreshSeconds === 0
        ? '已關閉自動更新'
        : `已設定每 ${autoRefreshSeconds / 60} 分鐘自動更新`;
    showToast(label);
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
  try {
    await bridge.connect({
      onLoading: () => {
        if (!currentVm) {
          rootEl.innerHTML = `
            <div class="loading-screen">
              <div class="spinner" aria-hidden="true"></div>
              <p>正在讀取各模型剩餘額度…</p>
            </div>
          `;
        }
      },
      onData: (vm) => {
        currentVm = vm;
        isRefreshing = false;
        render();
      },
      onError: (msg) => {
        rootEl.innerHTML = `<section class="banner banner-error"><h2>初始化錯誤</h2><p>${escapeHtml(msg)}</p></section>`;
      },
    });
  } catch (err) {
    rootEl.innerHTML = `<section class="banner banner-error"><h2>無法連線至 Antigravity 宿主</h2><p>${escapeHtml(err instanceof Error ? err.message : String(err))}</p></section>`;
  }
}

void bootstrap();
