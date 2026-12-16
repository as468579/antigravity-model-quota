# Antigravity Model Quota Monitor

A Google Antigravity **Global View MCP App** plugin for monitoring per-model remaining quotas, reset countdowns, and 7-day consumption trends.

> 專為 Google Antigravity 打造的左側導覽列全頁（Global View）MCP App 外掛，透過官方 `agy usage --json` 即時視覺化監控各模型群組剩餘額度、重置倒數與近 7 天消耗趨勢。

## Features

- **Global View Dashboard**：獨立置於 Antigravity 左側導覽列，大畫面一覽所有模型群組。
- **Per-Model Quota Cards**：清楚呈現 5 小時滾動窗口與每週上限進度條、精確剩餘百分比、高／中／低狀態警示色，以及即時倒數與當地重置時間。
- **7-Day Consumption Trend Chart**：透過 `${PLUGIN_DATA}` 本機持久化每次查詢快照，自動滾動保留 7 天並以零依賴純 SVG 繪製消耗曲線（支援切換 5 小時／每週與清空歷史）。
- **Flexible Refresh Controls**：開啟頁面自動查詢、手動刷新按鈕、以及可持久化的頁面內自動更新間隔（關閉／1／5／15 分鐘）。
- **Native Antigravity Theming**：自動跟隨宿主淺色／深色主題與系統字體。
- **Friendly Onboarding & Raw JSON Inspector**：若尚未安裝或登入 `agy` CLI，提供一鍵複製安裝指令；同時內建可摺疊原始 JSON 除錯檢視區。

## Prerequisites

1. **Google Antigravity** (Personal Google Account)
2. **Node.js** >= 20
3. **Antigravity CLI (`agy`)** installed and signed in with the same Google account:

```powershell
# Option 1: Winget (Windows)
winget install Google.AntigravityCLI

# Option 2: Official PowerShell installer
irm https://antigravity.google/cli/install.ps1 | iex

# Sign in once
agy
```

> If `agy` is installed outside your default `PATH`, you can set the `AGY_CLI_PATH` environment variable in `mcp_config.json`.

## Development & Deployment

```bash
# Install dependencies
npm install

# Type-check, build, and run unit tests
npm run typecheck
npm run build
npm test

# Build and deploy clean bundle to ~/.gemini/config/plugins/model-quota
npm run deploy
```

After deploying, open **Customizations / Plugins** in Antigravity to verify **Model Quota** is enabled, then open **Model Quota** from the left navigation sidebar.

## Architecture (Decoupled Data/Analytics vs. Swappable UI)

The codebase is intentionally split into three independent layers connected by a versioned ViewModel contract (`QuotaDashboardViewModel` v1.0 in `src/shared/contract.ts`):

1. **Collector (`src/collector/agy-collector.ts`)**: Runs `agy usage --json` and normalizes raw CLI output into `QuotaSnapshot`.
2. **Analytics & Storage (`src/analytics/`)**: Persists 7-day rolling snapshots and user preferences in `${PLUGIN_DATA}`, and pre-computes all statistics (health tiers, deltas, KPI highlights, trend series).
3. **Pluggable UI (`src/ui/`)**: Consumes only the pre-computed `QuotaDashboardViewModel` via the reusable `src/ui/sdk/bridge.ts` helper.

### Swapping the UI Quickly

- **Option A — Build-time Theme Switch**: Included themes live under `src/ui/themes/` (`leetcode` is the default; `default` is also included). Add your own theme folder (`index.html`, `styles.css`, `main.ts`) importing `createQuotaBridge` from `../../sdk/bridge.js`, then build with:

```bash
npm run build -- --ui=leetcode
# or switch back to the classic theme:
npm run build -- --ui=default
```

- **Option B — Runtime Hot-Swap (No Rebuild)**: Set `MODEL_QUOTA_UI_HTML` in `mcp_config.json` (or pass `--ui-html=<path>`) to any self-contained HTML file. The server re-reads the HTML file each time the view opens, so reopening **Model Quota** immediately shows your new UI.

### MCP Server Surface (`src/server/index.ts`)

- Resource: `ui://model-quota/app.html` (`text/html;profile=mcp-app`)
- Global View entrypoint tool: `open_quota_dashboard` (`com.google.antigravity/ui.entrypoints: [{ type: "global", title: "Model Quota" }]`)
- App-only tools: `refresh_quota`, `save_preferences`, `clear_history`

## License

[MIT](./LICENSE)
