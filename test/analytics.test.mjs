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

function makeSnapshot(timestamp, gemini5h, claude5h, resetTime = '2026-12-17T07:00:00.000Z') {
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
            resetTime,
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
            resetTime,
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

  assert.equal(vm.schemaVersion, '1.1');
  assert.equal(vm.usingCachedSnapshot, false);
  assert.equal(vm.summary.totalGroups, 2);
  assert.equal(vm.summary.healthyCount, 1);
  assert.equal(vm.summary.criticalCount, 1);
  assert.equal(vm.summary.mostAbundantGroup?.id, 'gemini');
  assert.equal(vm.summary.mostConstrainedGroup?.id, 'claude');
  assert.equal(vm.groups[0].buckets[0].deltaPercent, -8);
  assert.equal(vm.groups[1].buckets[0].deltaPercent, -15);
  assert.equal(vm.trends.fiveHour.series.length, 2);
  assert.equal(vm.trends.fiveHour.series[0].points.length, 2);
  // First snapshot baseline: gemini used 20%, then +8% -> 28%
  assert.equal(vm.trends.fiveHour.series[0].points[0].cumulativeUsedPercent, 20);
  assert.equal(vm.trends.fiveHour.series[0].points[1].cumulativeUsedPercent, 28);
  assert.equal(vm.trends.fiveHour.series[0].points[1].deltaUsedPercent, 8);
  // Claude: used 70%, then +15% -> 85%
  assert.equal(vm.trends.fiveHour.series[1].totalUsedPercent, 85);
  assert.equal(vm.trends.fiveHour.dailyActivity.length, 7);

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

test('cumulative usage accumulates across 5h bucket resets even beyond 100%', () => {
  // Window 1: gemini 20% remaining (80% used), then resets to new window with 55% remaining (45% used)
  const w1 = makeSnapshot('2026-12-17T02:00:00.000Z', 0.2, 1.0, '2026-12-17T05:00:00.000Z');
  const w2 = makeSnapshot('2026-12-17T08:00:00.000Z', 0.55, 0.9, '2026-12-17T10:00:00.000Z');

  const vm = buildDashboardViewModel({
    collectorResult: {
      status: 'ok',
      checkedAt: w2.timestamp,
      agyPath: 'agy.exe',
      snapshot: w2,
    },
    history: [w1, w2],
    preferences: { autoRefreshSeconds: 0 },
  });

  const geminiSeries = vm.trends.fiveHour.series.find((s) => s.groupId === 'gemini');
  assert.equal(geminiSeries.points[0].cumulativeUsedPercent, 80);
  assert.equal(geminiSeries.points[1].deltaUsedPercent, 45);
  assert.equal(geminiSeries.points[1].cumulativeUsedPercent, 125);
  assert.equal(geminiSeries.totalUsedPercent, 125);
  assert.equal(vm.trends.fiveHour.totalUsedPercent, 135);
});
