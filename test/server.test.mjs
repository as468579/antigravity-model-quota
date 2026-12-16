import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { APP_URI, createQuotaMcpServer } from '../dist/server.mjs';

test('MCP server exposes Global View entrypoint, app-only tools, and hot-swappable UI HTML', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mq-server-test-'));
  const customHtmlPath = path.join(tmpDir, 'custom-ui.html');
  fs.writeFileSync(customHtmlPath, '<!doctype html><html><body>Theme V1</body></html>', 'utf8');

  const fakeCollector = {
    async collect() {
      return {
        status: 'ok',
        checkedAt: '2026-12-17T02:30:00.000Z',
        agyPath: 'mock-agy',
        rawJson: '{"mock":true}',
        snapshot: {
          timestamp: '2026-12-17T02:30:00.000Z',
          groups: [
            {
              id: 'gemini',
              name: 'Gemini 4',
              description: 'Neon / Carbon',
              lowestRemainingFraction: 0.85,
              buckets: [
                {
                  id: '5h',
                  label: '5 小時額度',
                  kind: 'five_hour',
                  remainingFraction: 0.85,
                  remainingPercent: 85,
                  resetTime: '2026-12-17T07:30:00.000Z',
                  isFullUnused: false,
                },
              ],
            },
          ],
        },
      };
    },
  };

  const server = createQuotaMcpServer({
    dataDir: path.join(tmpDir, 'data'),
    uiHtmlPath: customHtmlPath,
    collector: fakeCollector,
  });

  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  try {
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    const { tools } = await client.listTools();
    const openTool = tools.find((t) => t.name === 'open_quota_dashboard');
    assert.ok(openTool, 'open_quota_dashboard should be registered');
    assert.equal(openTool._meta?.ui?.resourceUri, APP_URI);
    assert.deepEqual(openTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'global', title: 'Model Quota' },
    ]);

    const refreshTool = tools.find((t) => t.name === 'refresh_quota');
    assert.deepEqual(refreshTool?._meta?.ui?.visibility, ['app']);

    // Read UI resource v1
    const resV1 = await client.readResource({ uri: APP_URI });
    assert.equal(resV1.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.match(resV1.contents[0].text, /Theme V1/);

    // Hot-swap UI HTML on disk without restarting server
    fs.writeFileSync(customHtmlPath, '<!doctype html><html><body>Theme V2 Swapped!</body></html>', 'utf8');
    const resV2 = await client.readResource({ uri: APP_URI });
    assert.match(resV2.contents[0].text, /Theme V2 Swapped!/);

    // Call open_quota_dashboard with {} (just like Global View entrypoint launch)
    const openRes = await client.callTool({ name: 'open_quota_dashboard', arguments: {} });
    const vm = openRes.structuredContent;
    assert.equal(vm.schemaVersion, '1.0');
    assert.equal(vm.status, 'ok');
    assert.equal(vm.groups.length, 1);
    assert.equal(vm.summary.snapshotCount, 1);

    // Save preferences and verify persistence
    const prefRes = await client.callTool({
      name: 'save_preferences',
      arguments: { autoRefreshSeconds: 300 },
    });
    assert.equal(prefRes.structuredContent.preferences.autoRefreshSeconds, 300);

    // Clear history and verify
    const clearRes = await client.callTool({ name: 'clear_history', arguments: {} });
    assert.equal(clearRes.structuredContent.summary.snapshotCount, 0);
  } finally {
    await client.close();
    await server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
