import fs from 'node:fs';
import path from 'node:path';
import type { QuotaSnapshot, UserPreferences } from '../shared/contract.js';

export const RETENTION_DAYS = 7;
export const RETENTION_MS = RETENTION_DAYS * 24 * 60 * 60 * 1000;
export const MAX_HISTORY_ENTRIES = 1500;
export const ALLOWED_REFRESH_INTERVALS = [0, 60, 300, 900] as const;

const DEFAULT_PREFERENCES: UserPreferences = {
  autoRefreshSeconds: 0,
};

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

export class QuotaStorage {
  private readonly historyPath: string;
  private readonly settingsPath: string;

  constructor(private readonly dataDir: string) {
    fs.mkdirSync(this.dataDir, { recursive: true });
    this.historyPath = path.join(this.dataDir, 'history.json');
    this.settingsPath = path.join(this.dataDir, 'settings.json');
  }

  loadHistory(nowMs: number = Date.now()): QuotaSnapshot[] {
    if (!fs.existsSync(this.historyPath)) {
      return [];
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(this.historyPath, 'utf8'));
      if (!Array.isArray(parsed)) return [];
      return this.pruneHistory(parsed as QuotaSnapshot[], nowMs);
    } catch {
      return [];
    }
  }

  pruneHistory(
    entries: QuotaSnapshot[],
    nowMs: number = Date.now(),
  ): QuotaSnapshot[] {
    const cutoff = nowMs - RETENTION_MS;
    const valid = entries.filter((entry) => {
      if (
        !entry ||
        typeof entry.timestamp !== 'string' ||
        !Array.isArray(entry.groups)
      ) {
        return false;
      }
      const ts = new Date(entry.timestamp).getTime();
      return Number.isFinite(ts) && ts >= cutoff;
    });
    valid.sort(
      (a, b) =>
        new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
    );
    if (valid.length > MAX_HISTORY_ENTRIES) {
      return valid.slice(valid.length - MAX_HISTORY_ENTRIES);
    }
    return valid;
  }

  appendSnapshot(
    snapshot: QuotaSnapshot,
    nowMs: number = Date.now(),
  ): QuotaSnapshot[] {
    const existing = this.loadHistory(nowMs);
    const updated = this.pruneHistory([...existing, snapshot], nowMs);
    writeJsonAtomic(this.historyPath, updated);
    return updated;
  }

  clearHistory(): QuotaSnapshot[] {
    writeJsonAtomic(this.historyPath, []);
    return [];
  }

  loadPreferences(): UserPreferences {
    if (!fs.existsSync(this.settingsPath)) {
      return { ...DEFAULT_PREFERENCES };
    }
    try {
      const parsed = JSON.parse(
        fs.readFileSync(this.settingsPath, 'utf8'),
      ) as Partial<UserPreferences>;
      return this.sanitizePreferences(parsed);
    } catch {
      return { ...DEFAULT_PREFERENCES };
    }
  }

  savePreferences(partial: Partial<UserPreferences>): UserPreferences {
    const next = this.sanitizePreferences({
      ...this.loadPreferences(),
      ...partial,
    });
    writeJsonAtomic(this.settingsPath, next);
    return next;
  }

  private sanitizePreferences(input: Partial<UserPreferences>): UserPreferences {
    const candidate = Number(input.autoRefreshSeconds);
    const allowed = ALLOWED_REFRESH_INTERVALS.includes(
      candidate as (typeof ALLOWED_REFRESH_INTERVALS)[number],
    );
    return {
      autoRefreshSeconds: allowed
        ? candidate
        : DEFAULT_PREFERENCES.autoRefreshSeconds,
    };
  }
}
