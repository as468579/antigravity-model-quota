import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

const targetDir =
  process.env.MODEL_QUOTA_PLUGIN_DIR ||
  path.join(os.homedir(), '.gemini', 'config', 'plugins', 'model-quota');

const requiredDist = ['server.mjs', 'app.html'];
for (const file of requiredDist) {
  if (!fs.existsSync(path.join(distDir, file))) {
    console.error(`[deploy] Missing ${file} in dist/. Run "npm run build" first.`);
    process.exit(1);
  }
}

fs.mkdirSync(path.join(targetDir, 'dist'), { recursive: true });
fs.mkdirSync(path.join(targetDir, 'assets'), { recursive: true });

const pluginJson = {
  $schema: 'https://antigravity.google/schemas/v1/plugin.json',
  name: 'model-quota',
  displayName: 'Model Quota',
  version: '1.0.0',
  description:
    'Monitor per-model remaining quotas, reset countdowns, and 7-day consumption trends in a Global View dashboard.',
  logo: 'assets/logo.svg',
  author: 'as468579',
  repository: {
    type: 'git',
    url: 'https://github.com/as468579/antigravity-model-quota',
  },
};

const mcpConfig = {
  mcpServers: {
    quota: {
      command: 'node',
      args: ['${PLUGIN_ROOT}/dist/server.mjs', '--data-dir=${PLUGIN_DATA}'],
    },
  },
};

fs.writeFileSync(
  path.join(targetDir, 'plugin.json'),
  `${JSON.stringify(pluginJson, null, 2)}\n`,
  'utf8',
);
fs.writeFileSync(
  path.join(targetDir, 'mcp_config.json'),
  `${JSON.stringify(mcpConfig, null, 2)}\n`,
  'utf8',
);

fs.copyFileSync(
  path.join(rootDir, 'README.md'),
  path.join(targetDir, 'README.md'),
);
fs.copyFileSync(
  path.join(rootDir, 'assets', 'logo.svg'),
  path.join(targetDir, 'assets', 'logo.svg'),
);
fs.copyFileSync(
  path.join(distDir, 'server.mjs'),
  path.join(targetDir, 'dist', 'server.mjs'),
);
fs.copyFileSync(
  path.join(distDir, 'app.html'),
  path.join(targetDir, 'dist', 'app.html'),
);

console.log(`[deploy] Deployed clean plugin bundle to ${targetDir}`);
