// 從 shared/logic.js 產生 web/logic.js（瀏覽器版本），並依 app shell 內容更新 web/sw.js 的快取版本。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = resolve(root, 'shared/logic.js');
export const TARGET = resolve(root, 'web/logic.js');
export const SW_TARGET = resolve(root, 'web/sw.js');

const HEADER =
  '// 此檔由 scripts/build-web.mjs 從 shared/logic.js 自動產生，請勿手改。\n' +
  '// 修改請編輯 shared/logic.js，再執行 npm run build:web。\n\n';

const norm = (s) => s.replace(/\r\n/g, '\n');

export function buildLogicJs() {
  return HEADER + norm(readFileSync(SOURCE, 'utf8'));
}

export const INDEX_TARGET = resolve(root, 'web/index.html');
export const VIEW_TARGET = resolve(root, 'web/view.html');
// index.html 以 ?v=<內容 hash> 引用的資源檔（順序即 SHELL 清單順序）
export const ASSET_FILES = ['style.css', 'config.js', 'logic.js', 'core.js', 'app.js'];
export const VIEW_ASSET_FILES = ['style.css', 'config.js', 'logic.js', 'view-core.js', 'view.js'];
const SHELL_PAGES = ['index.html', 'view.html'];
const SHELL_ASSETS = [...new Set([...ASSET_FILES, ...VIEW_ASSET_FILES])];
export const SHELL_FILES = [...SHELL_PAGES, ...SHELL_ASSETS];

const defaultRead = (f) => norm(readFileSync(resolve(root, 'web', f), 'utf8'));

// 單一資源檔內容的 hash 前 10 碼（logic.js 以應有內容計算，不受換行或過期影響）
export function assetHashes(readShell = defaultRead, files = ASSET_FILES) {
  const out = {};
  for (const f of files) {
    const text = f === 'logic.js' ? buildLogicJs() : norm(readShell(f));
    out[f] = createHash('sha256').update(text).digest('hex').slice(0, 10);
  }
  return out;
}

const ASSET_REF = /\b(href|src)="([\w-]+\.(?:js|css))(?:\?v=[^"]*)?"/g;

function versionRefs(html, hashes) {
  return norm(html).replace(ASSET_REF, (ref, attr, f) => hashes[f] ? `${attr}="${f}?v=${hashes[f]}"` : ref);
}

// 把 index.html 對資源檔的引用改成帶 ?v=<hash> 的網址
export function buildIndexHtml(html = defaultRead('index.html'), hashes = assetHashes()) {
  return versionRefs(html, hashes);
}

export function buildViewHtml(html = defaultRead('view.html'), hashes = assetHashes(defaultRead, VIEW_ASSET_FILES)) {
  return versionRefs(html, hashes);
}

// sw.js 的 SHELL 清單：導覽頁面與帶版本的資源網址
export function shellUrls(hashes = assetHashes(defaultRead, SHELL_ASSETS)) {
  return ['./', ...SHELL_PAGES, ...SHELL_ASSETS.map((f) => `${f}?v=${hashes[f]}`)];
}

// HTML 以注入 ?v= 後的應有內容計算，涵蓋資源 hash 且不會循環。
export function shellHash(readShell = defaultRead) {
  const hashes = assetHashes(readShell, SHELL_ASSETS);
  const h = createHash('sha256');
  for (const f of SHELL_FILES) {
    let content = f === 'logic.js' ? buildLogicJs() : norm(readShell(f));
    if (SHELL_PAGES.includes(f)) content = versionRefs(content, hashes);
    h.update(f + '\n' + content + '\n');
  }
  return h.digest('hex').slice(0, 10);
}

export const VERSION_LINE = /^var VERSION = '[^']*';$/m;
export const SHELL_LINE = /^var SHELL = \[.*\];$/m;

export function buildSwJs(sw = norm(readFileSync(SW_TARGET, 'utf8')), hash = shellHash()) {
  const list = shellUrls().map((u) => `'${u}'`).join(', ');
  return sw.replace(VERSION_LINE, `var VERSION = '${hash}';`).replace(SHELL_LINE, `var SHELL = [${list}];`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(TARGET, buildLogicJs(), 'utf8');
  writeFileSync(INDEX_TARGET, buildIndexHtml(), 'utf8');
  writeFileSync(VIEW_TARGET, buildViewHtml(), 'utf8');
  writeFileSync(SW_TARGET, buildSwJs(), 'utf8');
  console.log('已產生 web/logic.js、web/index.html、web/view.html（?v= hash）與 web/sw.js 版本');
}
