import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { z } from 'zod';
import { AgyQuotaCollector } from '../collector/agy-collector.js';
import { buildDashboardViewModel } from '../analytics/stats.js';
import { QuotaStorage } from '../analytics/storage.js';
import type {
  CollectorResult,
  QuotaCollector,
  QuotaDashboardViewModel,
} from '../shared/contract.js';

export {
  AgyQuotaCollector,
  classifyCliError,
  extractJsonString,
  parseAgyUsageJson,
  resolveAgyBinary,
} from '../collector/agy-collector.js';
export {
  ALLOWED_REFRESH_INTERVALS,
  MAX_HISTORY_ENTRIES,
  QuotaStorage,
  RETENTION_DAYS,
  RETENTION_MS,
} from '../analytics/storage.js';
export {
  buildDashboardTrends,
  buildDashboardViewModel,
  classifyHealth,
} from '../analytics/stats.js';

export const APP_URI = 'ui://model-quota/app.html';

export interface ServerConfig {
  dataDir: string;
  uiHtmlPath: string;
  collector?: QuotaCollector;
}

function parseCliArgs(argv: string[]): { dataDir?: string; uiHtmlPath?: string } {
  let dataDir: string | undefined;
  let uiHtmlPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[++i];
    } else if (arg.startsWith('--ui-html=')) {
      uiHtmlPath = arg.slice('--ui-html='.length);
    } else if (arg === '--ui-html' && argv[i + 1]) {
      uiHtmlPath = argv[++i];
    }
  }
  return { dataDir, uiHtmlPath };
}

export function resolveUiHtmlPath(explicitPath?: string): string {
  const fromEnv = process.env.MODEL_QUOTA_UI_HTML?.trim();
  if (explicitPath?.trim()) return path.resolve(explicitPath.trim());
  if (fromEnv) return path.resolve(fromEnv);
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  return path.join(currentDir, 'app.html');
}

function formatSummaryText(vm: QuotaDashboardViewModel): string {
  if (vm.status === 'agy_not_installed') {
    return 'Antigravity CLI (agy) is not installed on this machine. Open the Model Quota dashboard for installation steps.';
  }
  if (vm.status === 'not_authenticated') {
    return 'Antigravity CLI (agy) is not signed in with a personal Google account. Run `agy` in a terminal to sign in.';
  }
  if (vm.status === 'error') {
    return `Failed to fetch model quota: ${vm.errorMessage ?? 'Unknown error'}`;
  }
  const lines = vm.groups.map((g) => {
    const detail = g.buckets
      .map((b) => `${b.label}: ${b.remainingPercent}%`)
      .join(' | ');
    return `- ${g.name}: ${detail}`;
  });
  return `Model Quota (${vm.checkedAt}):\n${lines.join('\n')}`;
}

export function createQuotaMcpServer(config: ServerConfig): McpServer {
  const server = new McpServer({
    name: 'model-quota',
    version: '1.0.0',
  });

  const storage = new QuotaStorage(config.dataDir);
  const collector = config.collector ?? new AgyQuotaCollector();
  let lastCollectorResult: CollectorResult | null = null;

  async function collectAndBuild(): Promise<QuotaDashboardViewModel> {
    const collectorResult = await collector.collect();
    lastCollectorResult = collectorResult;

    const history = collectorResult.snapshot
      ? storage.appendSnapshot(collectorResult.snapshot)
      : storage.loadHistory();
    const preferences = storage.loadPreferences();

    return buildDashboardViewModel({
      collectorResult,
      history,
      preferences,
    });
  }

  function buildFromCurrentState(): QuotaDashboardViewModel {
    const history = storage.loadHistory();
    const preferences = storage.loadPreferences();
    const fallbackResult: CollectorResult = lastCollectorResult ?? {
      status: history.length > 0 ? 'ok' : 'error',
      checkedAt: new Date().toISOString(),
      agyPath: null,
      snapshot: history.length > 0 ? history[history.length - 1] : null,
    };
    return buildDashboardViewModel({
      collectorResult: fallbackResult,
      history,
      preferences,
    });
  }

  // Register the swappable single-file HTML resource.
  // Re-reads from disk on every open so MODEL_QUOTA_UI_HTML hot-swap works without restarting!
  registerAppResource(
    server,
    'Model Quota Dashboard',
    APP_URI,
    {
      description: 'Interactive Global View dashboard for per-model Antigravity quotas',
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
          permissions: {
            clipboardWrite: {},
          },
        },
      },
    },
    async () => {
      const htmlPath = resolveUiHtmlPath(config.uiHtmlPath);
      const html = fs.existsSync(htmlPath)
        ? fs.readFileSync(htmlPath, 'utf8')
        : `<!doctype html><html><body><p>UI bundle not found at ${htmlPath}. Run <code>npm run build</code>.</p></body></html>`;
      return {
        contents: [
          {
            uri: APP_URI,
            mimeType: RESOURCE_MIME_TYPE,
            text: html,
            _meta: {
              ui: {
                prefersBorder: false,
                permissions: {
                  clipboardWrite: {},
                },
              },
            },
          },
        ],
      };
    },
  );

  // Global View entrypoint tool (launched with {} from the left sidebar)
  registerAppTool(
    server,
    'open_quota_dashboard',
    {
      title: 'Model Quota',
      description:
        'Open the Model Quota Monitor dashboard showing remaining quotas per model group and 7-day trends.',
      inputSchema: {},
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [{ type: 'global', title: 'Model Quota' }],
        },
      },
    },
    async () => {
      const vm = await collectAndBuild();
      return {
        content: [{ type: 'text', text: formatSummaryText(vm) }],
        structuredContent: vm as unknown as Record<string, unknown>,
      };
    },
  );

  // App-only tool: refresh quota on demand or auto-refresh timer
  registerAppTool(
    server,
    'refresh_quota',
    {
      title: 'Refresh Model Quota',
      description: 'Fetch latest model quota via agy usage --json and persist snapshot.',
      inputSchema: {},
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async () => {
      const vm = await collectAndBuild();
      return {
        content: [{ type: 'text', text: formatSummaryText(vm) }],
        structuredContent: vm as unknown as Record<string, unknown>,
      };
    },
  );

  // App-only tool: persist UI preferences (autoRefreshSeconds)
  registerAppTool(
    server,
    'save_preferences',
    {
      title: 'Save Preferences',
      description: 'Save dashboard preferences to persistent plugin storage.',
      inputSchema: {
        autoRefreshSeconds: z.number().int().min(0).max(3600),
      },
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async ({ autoRefreshSeconds }) => {
      storage.savePreferences({ autoRefreshSeconds });
      const vm = buildFromCurrentState();
      return {
        content: [{ type: 'text', text: 'Preferences saved.' }],
        structuredContent: vm as unknown as Record<string, unknown>,
      };
    },
  );

  // App-only tool: clear 7-day history snapshots
  registerAppTool(
    server,
    'clear_history',
    {
      title: 'Clear Quota History',
      description: 'Clear persisted 7-day quota history snapshots.',
      inputSchema: {},
      _meta: {
        ui: {
          visibility: ['app'],
        },
      },
    },
    async () => {
      storage.clearHistory();
      if (lastCollectorResult) {
        lastCollectorResult = {
          ...lastCollectorResult,
          snapshot: lastCollectorResult.snapshot,
        };
      }
      const vm = buildFromCurrentState();
      return {
        content: [{ type: 'text', text: 'History cleared.' }],
        structuredContent: vm as unknown as Record<string, unknown>,
      };
    },
  );

  return server;
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const dataDir =
    args.dataDir ||
    process.env.MODEL_QUOTA_DATA_DIR ||
    path.join(os.tmpdir(), 'antigravity-model-quota');
  const uiHtmlPath = resolveUiHtmlPath(args.uiHtmlPath);

  const server = createQuotaMcpServer({ dataDir, uiHtmlPath });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]).toLowerCase() ===
    path.resolve(fileURLToPath(import.meta.url)).toLowerCase();

if (isDirectRun) {
  main().catch((err) => {
    console.error('[model-quota] Fatal MCP server error:', err);
    process.exit(1);
  });
}
