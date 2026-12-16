import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  BucketKind,
  CollectorResult,
  ModelQuotaGroup,
  QuotaBucket,
  QuotaCollector,
  QuotaSnapshot,
  QuotaStatus,
} from '../shared/contract.js';

const execFileAsync = promisify(execFile);

const ANSI_REGEX = /\u001B\[[0-9;]*[a-zA-Z]/g;

export function resolveAgyBinary(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string | null {
  const explicit = env.AGY_CLI_PATH?.trim();
  if (explicit && fs.existsSync(explicit)) {
    return explicit;
  }

  const candidateNames =
    platform === 'win32' ? ['agy.exe', 'agy.cmd', 'agy.bat', 'agy'] : ['agy'];

  const pathEnv = env.PATH || env.Path || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue;
    for (const name of candidateNames) {
      const fullPath = path.join(dir, name);
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
    }
  }

  const home = os.homedir();
  const extraDirs: string[] = [];
  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    const appData = env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const wingetPackages = path.join(localAppData, 'Microsoft', 'WinGet', 'Packages');
    if (fs.existsSync(wingetPackages)) {
      try {
        for (const entry of fs.readdirSync(wingetPackages, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name.toLowerCase().includes('antigravitycli')) {
            extraDirs.push(path.join(wingetPackages, entry.name));
          }
        }
      } catch {
        // Ignore directory read errors
      }
    }
    extraDirs.push(
      path.join(localAppData, 'Microsoft', 'WinGet', 'Links'),
      path.join(localAppData, 'Programs', 'agy'),
      path.join(localAppData, 'Programs', 'AntigravityCLI'),
      path.join(localAppData, 'Google', 'AntigravityCLI'),
      path.join(localAppData, 'AntigravityCLI'),
      path.join(home, '.local', 'bin'),
      path.join(home, '.agy', 'bin'),
      path.join(appData, 'npm'),
    );
  } else {
    extraDirs.push(
      path.join(home, '.local', 'bin'),
      path.join(home, '.agy', 'bin'),
      '/usr/local/bin',
      '/opt/homebrew/bin',
    );
  }

  for (const dir of extraDirs) {
    for (const name of candidateNames) {
      const fullPath = path.join(dir, name);
      if (fs.existsSync(fullPath)) {
        return fullPath;
      }
    }
  }

  return null;
}

function stripAnsi(text: string): string {
  return text.replace(ANSI_REGEX, '');
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function inferBucketKind(id: string, label: string, windowHint = ''): BucketKind {
  const haystack = `${windowHint} ${id} ${label}`.toLowerCase();
  if (/5\s*h|five.?hour|short|rolling|session/.test(haystack)) {
    return 'five_hour';
  }
  if (/week|7\s*d|weekly|long/.test(haystack)) {
    return 'weekly';
  }
  return 'other';
}

function friendlyBucketLabel(
  id: string,
  rawLabel: string | undefined,
  kind: BucketKind,
): string {
  if (kind === 'five_hour') return '5 小時額度';
  if (kind === 'weekly') return '每週額度';
  if (rawLabel && rawLabel.trim()) return rawLabel.trim();
  return id || '額度';
}

function parseResetTime(
  raw: unknown,
  remainingFraction: number,
): { resetTime: string | null; isFullUnused: boolean } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { resetTime: null, isFullUnused: remainingFraction >= 0.999 };
  }
  const date = new Date(raw);
  if (Number.isNaN(date.getTime()) || date.getUTCFullYear() <= 1971) {
    return { resetTime: null, isFullUnused: remainingFraction >= 0.999 };
  }
  return { resetTime: date.toISOString(), isFullUnused: false };
}

function readFraction(obj: Record<string, unknown>): number | null {
  const frac =
    obj.remaining_fraction ??
    obj.remainingFraction ??
    obj.fraction_remaining ??
    obj.fractionRemaining;
  if (typeof frac === 'number' && Number.isFinite(frac)) {
    return clamp01(frac);
  }
  if (typeof frac === 'string' && frac.trim() !== '' && Number.isFinite(Number(frac))) {
    return clamp01(Number(frac));
  }

  const pct =
    obj.remaining_percent ??
    obj.remainingPercent ??
    obj.remaining_percentage ??
    obj.remainingPercentage;
  if (typeof pct === 'number' && Number.isFinite(pct)) {
    return clamp01(pct > 1 ? pct / 100 : pct);
  }

  const usedFrac = obj.used_fraction ?? obj.usedFraction;
  if (typeof usedFrac === 'number' && Number.isFinite(usedFrac)) {
    return clamp01(1 - usedFrac);
  }
  return null;
}

function normalizeBucket(raw: unknown, index: number): QuotaBucket | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const fraction = readFraction(obj);
  if (fraction === null) return null;

  const id = String(
    obj.id ?? obj.bucket_id ?? obj.bucketId ?? obj.window ?? `bucket-${index}`,
  );
  const rawLabel =
    typeof obj.label === 'string'
      ? obj.label
      : typeof obj.name === 'string'
        ? obj.name
        : typeof obj.description === 'string'
          ? obj.description
          : undefined;
  const windowHint = typeof obj.window === 'string' ? obj.window : '';
  const kind = inferBucketKind(id, rawLabel ?? '', windowHint);
  const label = friendlyBucketLabel(id, rawLabel, kind);
  const { resetTime, isFullUnused } = parseResetTime(
    obj.reset_time ?? obj.resetTime ?? obj.resets_at ?? obj.resetsAt,
    fraction,
  );

  return {
    id,
    label,
    kind,
    remainingFraction: fraction,
    remainingPercent: Math.round(fraction * 1000) / 10,
    resetTime,
    isFullUnused,
  };
}

function normalizeGroup(raw: unknown, index: number): ModelQuotaGroup | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const rawId = obj.id ?? obj.group_id ?? obj.groupId ?? obj.name ?? obj.model ?? `group-${index}`;
  const id = String(rawId)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || `group-${index}`;
  const name = String(
    obj.display_name ??
      obj.displayName ??
      obj.title ??
      obj.name ??
      obj.description ??
      id,
  ).trim();
  const description =
    typeof obj.description === 'string' && obj.description.trim() !== name
      ? obj.description.trim()
      : Array.isArray(obj.models)
        ? obj.models.map((m) => String(m)).join(', ')
        : '';

  const rawBuckets = obj.buckets ?? obj.limits ?? obj.windows;
  const buckets: QuotaBucket[] = [];

  if (Array.isArray(rawBuckets)) {
    rawBuckets.forEach((entry, i) => {
      const normalized = normalizeBucket(entry, i);
      if (normalized) buckets.push(normalized);
    });
  } else {
    const single = normalizeBucket(obj, 0);
    if (single) buckets.push(single);
  }

  if (buckets.length === 0) return null;

  const order: Record<BucketKind, number> = { five_hour: 0, weekly: 1, other: 2 };
  buckets.sort((a, b) => order[a.kind] - order[b.kind]);

  const lowestRemainingFraction = buckets.reduce(
    (min, b) => Math.min(min, b.remainingFraction),
    1,
  );

  return {
    id,
    name: name || id,
    description,
    buckets,
    lowestRemainingFraction,
  };
}

export function extractJsonString(rawOutput: string): string {
  const cleaned = stripAnsi(rawOutput).trim();
  if (!cleaned) {
    throw new Error('agy usage 回傳內容為空');
  }
  try {
    JSON.parse(cleaned);
    return cleaned;
  } catch {
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      const candidate = cleaned.slice(firstBrace, lastBrace + 1);
      JSON.parse(candidate);
      return candidate;
    }
    throw new Error('無法將 agy usage 輸出解析為 JSON');
  }
}

export function parseAgyUsageJson(
  rawOutput: string,
  timestamp: string = new Date().toISOString(),
): { snapshot: QuotaSnapshot; rawJson: string } {
  const rawJson = extractJsonString(rawOutput);
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;

  const command = parsed.command as Record<string, unknown> | undefined;
  const commandData = command?.data as Record<string, unknown> | undefined;
  const rootData = parsed.data as Record<string, unknown> | undefined;
  const quotaObj = parsed.quota as Record<string, unknown> | undefined;

  const rawGroups =
    commandData?.groups ??
    rootData?.groups ??
    quotaObj?.groups ??
    parsed.groups ??
    commandData?.models ??
    rootData?.models ??
    parsed.models;

  if (!Array.isArray(rawGroups)) {
    throw new Error('在 agy usage JSON 中找不到模型額度群組資料（groups）');
  }

  const groups: ModelQuotaGroup[] = [];
  rawGroups.forEach((entry, idx) => {
    const group = normalizeGroup(entry, idx);
    if (group) groups.push(group);
  });

  if (groups.length === 0) {
    throw new Error('模型額度群組列表為空，請確認帳號已啟用 Antigravity 方案');
  }

  return {
    snapshot: { timestamp, groups },
    rawJson,
  };
}

export function classifyCliError(message: string): {
  status: QuotaStatus;
  errorMessage: string;
} {
  const lower = message.toLowerCase();
  if (
    lower.includes('enoent') ||
    lower.includes('not recognized') ||
    lower.includes('cannot find')
  ) {
    return {
      status: 'agy_not_installed',
      errorMessage: '本機尚未安裝 Antigravity CLI（agy）',
    };
  }
  if (
    lower.includes('api key') ||
    (lower.includes('not available') && lower.includes('gemini_api_key'))
  ) {
    return {
      status: 'not_authenticated',
      errorMessage:
        '目前 agy CLI 使用的是自備 API Key，請改用個人 Google 帳號登入 agy',
    };
  }
  if (
    lower.includes('not logged in') ||
    lower.includes('unauthenticated') ||
    lower.includes('sign in') ||
    lower.includes('login') ||
    lower.includes('auth') ||
    lower.includes('credentials') ||
    lower.includes('401')
  ) {
    return {
      status: 'not_authenticated',
      errorMessage:
        '尚未登入 Antigravity CLI，請在終端機執行 agy 完成 Google 帳號登入',
    };
  }
  return {
    status: 'error',
    errorMessage: '執行 agy usage --json 時發生錯誤',
  };
}

export class AgyQuotaCollector implements QuotaCollector {
  constructor(private readonly env: NodeJS.ProcessEnv = process.env) {}

  async collect(): Promise<CollectorResult> {
    const checkedAt = new Date().toISOString();
    const agyPath = resolveAgyBinary(this.env);
    if (!agyPath) {
      return {
        status: 'agy_not_installed',
        checkedAt,
        agyPath: null,
        snapshot: null,
        errorMessage: '本機尚未偵測到 Antigravity CLI（agy）',
      };
    }

    try {
      const isWinBatch =
        process.platform === 'win32' && /\.(cmd|bat)$/i.test(agyPath);
      const { stdout, stderr } = isWinBatch
        ? await execFileAsync(
            'cmd.exe',
            ['/d', '/s', '/c', agyPath, 'usage', '--json'],
            {
              timeout: 20_000,
              maxBuffer: 2 * 1024 * 1024,
              windowsHide: true,
            },
          )
        : await execFileAsync(agyPath, ['usage', '--json'], {
            timeout: 20_000,
            maxBuffer: 2 * 1024 * 1024,
            windowsHide: true,
          });

      const combinedOutput = stdout?.trim() ? stdout : stderr || '';
      try {
        const { snapshot, rawJson } = parseAgyUsageJson(combinedOutput, checkedAt);
        return {
          status: 'ok',
          checkedAt,
          agyPath,
          snapshot,
          rawJson,
        };
      } catch (parseErr) {
        const detail = `${stderr || ''}\n${stdout || ''}`.trim();
        const classified = classifyCliError(detail || String(parseErr));
        return {
          status: classified.status,
          checkedAt,
          agyPath,
          snapshot: null,
          rawJson: combinedOutput || undefined,
          errorMessage:
            classified.status === 'error'
              ? parseErr instanceof Error
                ? parseErr.message
                : String(parseErr)
              : classified.errorMessage,
          errorDetails: detail || undefined,
        };
      }
    } catch (err) {
      const e = err as {
        code?: string;
        message?: string;
        stdout?: string;
        stderr?: string;
        killed?: boolean;
      };
      if (e.killed) {
        return {
          status: 'error',
          checkedAt,
          agyPath,
          snapshot: null,
          errorMessage: '查詢逾時（超過 20 秒），請確認網路連線或稍後重試',
          errorDetails: e.stderr || e.message,
        };
      }
      const detail = [e.code, e.stderr, e.stdout, e.message]
        .filter(Boolean)
        .join('\n')
        .trim();
      const classified = classifyCliError(detail);
      return {
        status: classified.status,
        checkedAt,
        agyPath,
        snapshot: null,
        errorMessage: classified.errorMessage,
        errorDetails: detail || undefined,
      };
    }
  }
}
