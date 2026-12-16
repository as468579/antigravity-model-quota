import assert from 'node:assert/strict';
import test from 'node:test';
import {
  classifyCliError,
  parseAgyUsageJson,
} from '../dist/server.mjs';

test('parseAgyUsageJson parses standard command.data.groups payload with 5h and weekly buckets', () => {
  const sample = JSON.stringify({
    command: {
      data: {
        groups: [
          {
            id: 'gemini',
            description: 'Gemini 4 Models',
            buckets: [
              {
                id: 'weekly_limit',
                remaining_fraction: 0.725,
                reset_time: '2026-12-23T00:00:00Z',
              },
              {
                id: '5h_rolling',
                remaining_fraction: 0.4234,
                reset_time: '2026-12-17T06:30:00Z',
              },
            ],
          },
          {
            id: 'claude_partner',
            description: 'Claude & Partner Models',
            buckets: [
              {
                id: 'five_hour',
                remaining_fraction: 1.0,
                reset_time: '1970-01-01T00:00:00Z',
              },
            ],
          },
        ],
      },
    },
  });

  const { snapshot } = parseAgyUsageJson(sample, '2026-12-17T02:00:00.000Z');
  assert.equal(snapshot.timestamp, '2026-12-17T02:00:00.000Z');
  assert.equal(snapshot.groups.length, 2);

  const gemini = snapshot.groups[0];
  assert.equal(gemini.id, 'gemini');
  // Sorted: five_hour before weekly
  assert.equal(gemini.buckets[0].kind, 'five_hour');
  assert.equal(gemini.buckets[0].remainingPercent, 42.3);
  assert.equal(gemini.buckets[0].isFullUnused, false);
  assert.equal(gemini.buckets[1].kind, 'weekly');
  assert.equal(gemini.buckets[1].remainingPercent, 72.5);
  assert.equal(gemini.lowestRemainingFraction, 0.4234);

  const claude = snapshot.groups[1];
  assert.equal(claude.buckets[0].resetTime, null);
  assert.equal(claude.buckets[0].isFullUnused, true);
});

test('parseAgyUsageJson strips ANSI escape codes and surrounding log noise', () => {
  const noisy = `\u001b[32mFetching...\u001b[0m\n${JSON.stringify({
    groups: [
      {
        id: 'pro',
        name: 'Gemini Pro',
        buckets: [{ id: '5h', remaining_fraction: 0.15, reset_time: '2026-12-17T05:00:00Z' }],
      },
    ],
  })}\nDone`;

  const { snapshot } = parseAgyUsageJson(noisy, '2026-12-17T02:00:00.000Z');
  assert.equal(snapshot.groups.length, 1);
  assert.equal(snapshot.groups[0].buckets[0].remainingPercent, 15);
});

test('parseAgyUsageJson parses real agy v1.5.32 payload where groups have name without id', () => {
  const realSample = JSON.stringify({
    status: 'SUCCESS',
    command: {
      name: 'usage',
      data: {
        groups: [
          {
            name: 'Gemini Models',
            description: 'Models within this group: Gemini 4 Neon, Gemini 4 Carbon',
            buckets: [
              {
                id: 'gemini-weekly',
                name: 'Weekly Limit Remaining',
                window: 'weekly',
                remaining_fraction: 0.96973,
                reset_time: '2026-12-23T17:51:42Z',
              },
              {
                id: 'gemini-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 0.93947,
                reset_time: '2026-12-16T22:51:42Z',
              },
            ],
          },
          {
            name: 'Claude and GPT models',
            description: 'Models within this group: Claude Opus 5.5',
            buckets: [
              {
                id: '3p-5h',
                name: 'Five Hour Limit Remaining',
                window: '5h',
                remaining_fraction: 1,
                reset_time: '2026-12-17T00:14:27Z',
              },
            ],
          },
        ],
      },
    },
  });

  const { snapshot } = parseAgyUsageJson(realSample, '2026-12-17T03:14:00.000Z');
  assert.equal(snapshot.groups.length, 2);
  assert.equal(snapshot.groups[0].id, 'gemini-models');
  assert.equal(snapshot.groups[0].buckets[0].kind, 'five_hour');
  assert.equal(snapshot.groups[0].buckets[0].remainingPercent, 93.9);
  assert.equal(snapshot.groups[0].buckets[1].kind, 'weekly');
  assert.equal(snapshot.groups[0].buckets[1].remainingPercent, 97);
  assert.equal(snapshot.groups[1].id, 'claude-and-gpt-models');
});

test('classifyCliError accurately categorizes missing CLI, unauthenticated, and generic errors', () => {
  assert.equal(classifyCliError('spawn agy ENOENT').status, 'agy_not_installed');
  assert.equal(
    classifyCliError('Error: User is not logged in. Run agy to sign in.').status,
    'not_authenticated',
  );
  assert.equal(
    classifyCliError('agy usage is unavailable with raw API key').status,
    'not_authenticated',
  );
  assert.equal(classifyCliError('HTTP 503 Service Unavailable').status, 'error');
});
