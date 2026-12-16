import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

function parseThemeArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--ui=')) return argv[i].slice('--ui='.length);
    if (argv[i] === '--ui' && argv[i + 1]) return argv[i + 1];
  }
  return process.env.MODEL_QUOTA_UI_THEME || 'leetcode';
}

const themeName = parseThemeArg(process.argv.slice(2));
const themeDir = path.join(rootDir, 'src', 'ui', 'themes', themeName);

if (!fs.existsSync(themeDir)) {
  console.error(`[build] UI theme "${themeName}" not found at ${themeDir}`);
  process.exit(1);
}

fs.mkdirSync(distDir, { recursive: true });

// 1. Bundle MCP Server (single self-contained ESM file)
await esbuild.build({
  entryPoints: [path.join(rootDir, 'src', 'server', 'index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  outfile: path.join(distDir, 'server.mjs'),
  banner: {
    js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
  },
});

// 2. Bundle UI Theme into a single self-contained HTML file (CSP-compliant)
const uiBundle = await esbuild.build({
  entryPoints: [path.join(themeDir, 'main.ts')],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  minify: true,
  write: false,
});

const jsCode = uiBundle.outputFiles[0].text;
const cssCode = fs.readFileSync(path.join(themeDir, 'styles.css'), 'utf8');
const htmlTemplate = fs.readFileSync(path.join(themeDir, 'index.html'), 'utf8');

const finalHtml = htmlTemplate
  .replace('/*__INLINE_CSS__*/', () => cssCode)
  .replace('/*__INLINE_JS__*/', () => jsCode);

fs.writeFileSync(path.join(distDir, 'app.html'), finalHtml, 'utf8');

const serverKb = (fs.statSync(path.join(distDir, 'server.mjs')).size / 1024).toFixed(1);
const htmlKb = (fs.statSync(path.join(distDir, 'app.html')).size / 1024).toFixed(1);

console.log(
  `[build] Built server (${serverKb} KB) and UI theme "${themeName}" (${htmlKb} KB) into ${distDir}`,
);
