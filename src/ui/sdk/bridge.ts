import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type { QuotaDashboardViewModel } from '../../shared/contract.js';

export interface QuotaBridgeHandlers {
  onLoading?: () => void;
  onData: (vm: QuotaDashboardViewModel) => void;
  onError?: (message: string) => void;
  onThemeChange?: (theme: 'light' | 'dark') => void;
}

export interface QuotaBridge {
  connect(handlers: QuotaBridgeHandlers): Promise<void>;
  refresh(): Promise<QuotaDashboardViewModel>;
  savePreferences(autoRefreshSeconds: number): Promise<QuotaDashboardViewModel>;
  clearHistory(): Promise<QuotaDashboardViewModel>;
}

function extractErrorText(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };
  if (!r.isError) return null;
  const text = r.content
    ?.filter((c) => c?.type === 'text' && typeof c.text === 'string')
    .map((c) => c.text)
    .join('\n')
    .trim();
  return text || 'MCP 工具回傳錯誤';
}

function extractViewModel(result: unknown): QuotaDashboardViewModel | null {
  if (!result || typeof result !== 'object') return null;
  const r = result as { structuredContent?: unknown };
  if (r.structuredContent && typeof r.structuredContent === 'object') {
    return r.structuredContent as QuotaDashboardViewModel;
  }
  return null;
}

function unwrapToolResult(
  result: unknown,
  fallbackError: string,
): QuotaDashboardViewModel {
  const errText = extractErrorText(result);
  if (errText) throw new Error(errText);
  const vm = extractViewModel(result);
  if (!vm) throw new Error(fallbackError);
  return vm;
}

/**
 * Reusable MCP App Bridge for any pluggable UI theme.
 * Themes only need to subscribe to `onData(vm)` and invoke `refresh`,
 * `savePreferences`, or `clearHistory` without touching JSON-RPC plumbing.
 */
export function createQuotaBridge(appName = 'Model Quota'): QuotaBridge {
  const app = new App({ name: appName, version: '1.0.0' }, {});

  function syncHostTheme(
    ctx: ReturnType<App['getHostContext']>,
    onThemeChange?: (theme: 'light' | 'dark') => void,
  ): void {
    if (!ctx) return;
    if (ctx.theme === 'light' || ctx.theme === 'dark') {
      applyDocumentTheme(ctx.theme);
      document.documentElement.dataset.theme = ctx.theme;
      onThemeChange?.(ctx.theme);
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  }

  return {
    async connect(handlers: QuotaBridgeHandlers): Promise<void> {
      app.ontoolinput = () => {
        handlers.onLoading?.();
      };
      app.ontoolresult = (result) => {
        const vm = extractViewModel(result);
        if (vm) {
          handlers.onData(vm);
        } else {
          handlers.onError?.('收到的資料格式不符合 ViewModel 規範');
        }
      };
      app.onhostcontextchanged = (ctx) => {
        syncHostTheme(ctx, handlers.onThemeChange);
      };

      await app.connect();
      syncHostTheme(app.getHostContext(), handlers.onThemeChange);
    },

    async refresh(): Promise<QuotaDashboardViewModel> {
      const result = await app.callServerTool({
        name: 'refresh_quota',
        arguments: {},
      });
      return unwrapToolResult(result, '無法取得更新後的額度資料');
    },

    async savePreferences(
      autoRefreshSeconds: number,
    ): Promise<QuotaDashboardViewModel> {
      const result = await app.callServerTool({
        name: 'save_preferences',
        arguments: { autoRefreshSeconds },
      });
      return unwrapToolResult(result, '儲存設定後回傳格式錯誤');
    },

    async clearHistory(): Promise<QuotaDashboardViewModel> {
      const result = await app.callServerTool({
        name: 'clear_history',
        arguments: {},
      });
      return unwrapToolResult(result, '清空歷史後回傳格式錯誤');
    },
  };
}
