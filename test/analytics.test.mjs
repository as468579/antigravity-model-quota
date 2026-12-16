import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  QuotaStorage,
  buildDashboardViewModel,
  classifyHealth,
} from '../dist/server.mjs';

function makeSnapshot(timestamp, gemini5h, claude5h) {
  return {
    timestamp,
    groups: [
      {
        id: 'gemini',
        name: 'Gemini',
        description: '',
        lowestRemainingFraction: gemini5h,
        buckets: [
          {
            id: '5h',
            label: '5 小時額度',
            kind: 'five_hour',
            remainingFraction: gemini5h,
            remainingPercent: Math.round(gemini5h * 1000) / 10,
            resetTime: '2026-12-17T07:00:00.000Z',
            isFullUnused: false,
          },
        ],
      },
      {
        id: 'claude',
        name: 'Claude',
        description: '',
        lowestRemainingFraction: claude5h,
        buckets: [
          {
            id: '5h',
            label: '5 小時額度',
            kind: 'five_hour',
            remainingFraction: claude5h,
            remainingPercent: Math.round(claude5h * 1000) / 10,
            resetTime: '2026-12-17T07:00:00.000Z',
            isFullUnused: false,
          },
        ],
      },
    ],
  };
}

test('classifyHealth applies >50% healthy, 20-50% warning, <20% critical thresholds', () => {
  assert.equal(classifyHealth(0.8), 'healthy');
  assert.equal(classifyHealth(0.5), 'warning');
  assert.equal(classifyHealth(0.2), 'warning');
  assert.equal(classifyHealth(0.19), 'critical');
});

test('QuotaStorage prunes snapshots older than 7 days and persists preferences', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-storage-test-'));
  try {
    const storage = new QuotaStorage(tmpDir);
    const now = new Date('2026-12-17T12:00:00.000Z').getTime();

    const oldSnap = makeSnapshot('2026-12-09T00:00:00.000Z', 0.9, 0.9);
    const recentSnap = makeSnapshot('2026-12-17T10:00:00.000Z', 0.8, 0.4);
    const latestSnap = makeSnapshot('2026-12-17T11:30:00.000Z', 0.75, 0.15);

    storage.appendSnapshot(oldSnap, now);
    storage.appendSnapshot(recentSnap, now);
    const history = storage.appendSnapshot(latestSnap, now);

    assert.equal(history.length, 2);
    assert.equal(history[0].timestamp, recentSnap.timestamp);
    assert.equal(history[1].timestamp, latestSnap.timestamp);

    const prefs = storage.savePreferences({ autoRefreshSeconds: 300 });
    assert.equal(prefs.autoRefreshSeconds, 300);
    assert.equal(storage.loadPreferences().autoRefreshSeconds, 300);

    // Invalid interval falls back to 0
    assert.equal(storage.savePreferences({ autoRefreshSeconds: 12345 }).autoRefreshSeconds, 0);

    storage.clearHistory();
    assert.equal(storage.loadHistory(now).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildDashboardViewModel computes KPI highlights, deltas, trends, and cached fallback on error', () => {
  const s1 = makeSnapshot('2026-12-17T10:00:00.000Z', 0.8, 0.3);
  const s2 = makeSnapshot('2026-12-17T11:00:00.000Z', 0.72, 0.15);

  const vm = buildDashboardViewModel({
    collectorResult: {
      status: 'ok',
      checkedAt: s2.timestamp,
      agyPath: 'C:\\bin\\agy.exe',
      snapshot: s2,
      rawJson: '{}',
    },
    history: [s1, s2],
    preferences: { autoRefreshSeconds: 60 },
  });

  assert.equal(vm.schemaVersion, '1.0');
  assert.equal(vm.usingCachedSnapshot, false);
  assert.equal(vm.summary.totalGroups, 2);
  assert.equal(vm.summary.healthyCount, 1);
  assert.equal(vm.summary.criticalCount, 1);
  assert.equal(vm.summary.mostAbundantGroup?.id, 'gemini');
  assert.equal(vm.summary.mostConstrainedGroup?.id, 'claude');
  assert.equal(vm.groups[0].buckets[0].deltaPercent, -8);
  assert.equal(vm.groups[1].buckets[0].deltaPercent, -15);
  assert.equal(vm.trends.fiveHour.length, 2);
  assert.equal(vm.trends.fiveHour[0].points.length, 2);

  // Error fallback preserves latest cached snapshot
  const fallbackVm = buildDashboardViewModel({
    collectorResult: {
      status: 'error',
      checkedAt: '2026-12-17T12:00:00.000Z',
      agyPath: 'C:\\bin\\agy.exe',
      snapshot: null,
      errorMessage: 'Network timeout',
    },
    history: [s1, s2],
    preferences: { autoRefreshSeconds: 60 },
  });

  assert.equal(fallbackVm.status, 'error');
  assert.equal(fallbackVm.usingCachedSnapshot, true);
  assert.equal(fallbackVm.groups.length, 2);
});
