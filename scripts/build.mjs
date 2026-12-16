import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const uiDir = path.join(rootDir, 'src', 'ui');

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

// 2. Bundle default UI into a single self-contained HTML file (CSP-compliant)
const uiBundle = await esbuild.build({
  entryPoints: [path.join(uiDir, 'main.ts')],
  bundle: true,
  platform: 'browser',
  target: 'es2022',
  format: 'esm',
  minify: true,
  write: false,
});

const jsCode = uiBundle.outputFiles[0].text;
const cssCode = fs.readFileSync(path.join(uiDir, 'styles.css'), 'utf8');
const htmlTemplate = fs.readFileSync(path.join(uiDir, 'index.html'), 'utf8');

const finalHtml = htmlTemplate
  .replace('/*__INLINE_CSS__*/', () => cssCode)
  .replace('/*__INLINE_JS__*/', () => jsCode);

fs.writeFileSync(path.join(distDir, 'app.html'), finalHtml, 'utf8');

const serverKb = (fs.statSync(path.join(distDir, 'server.mjs')).size / 1024).toFixed(1);
const htmlKb = (fs.statSync(path.join(distDir, 'app.html')).size / 1024).toFixed(1);

console.log(
  `[build] Built server (${serverKb} KB) and UI (${htmlKb} KB) into ${distDir}`,
);
