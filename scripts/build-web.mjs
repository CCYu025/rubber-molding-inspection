// 從 shared/logic.js 產生 web/logic.js（瀏覽器版本），並依 app shell 內容更新 web/sw.js 的快取版本。
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = resolve(root, 'shared/logic.js');
export const TARGET = resolve(root, 'web/logic.js');
export const SW_TARGET = resolve(root, 'web/sw.js');
export const SHELL_FILES = ['index.html', 'style.css', 'config.js', 'logic.js', 'core.js', 'app.js'];

const HEADER =
  '// 此檔由 scripts/build-web.mjs 從 shared/logic.js 自動產生，請勿手改。\n' +
  '// 修改請編輯 shared/logic.js，再執行 npm run build:web。\n\n';

const norm = (s) => s.replace(/\r\n/g, '\n');

export function buildLogicJs() {
  return HEADER + norm(readFileSync(SOURCE, 'utf8'));
}

export const INDEX_TARGET = resolve(root, 'web/index.html');
// index.html 以 ?v=<內容 hash> 引用的資源檔（順序即 SHELL 清單順序）
export const ASSET_FILES = ['style.css', 'config.js', 'logic.js', 'core.js', 'app.js'];

const defaultRead = (f) => norm(readFileSync(resolve(root, 'web', f), 'utf8'));

// 單一資源檔內容的 hash 前 10 碼（logic.js 以應有內容計算，不受換行或過期影響）
export function assetHashes(readShell = defaultRead) {
  const out = {};
  for (const f of ASSET_FILES) {
    const text = f === 'logic.js' ? buildLogicJs() : norm(readShell(f));
    out[f] = createHash('sha256').update(text).digest('hex').slice(0, 10);
  }
  return out;
}

const ASSET_REF = new RegExp('\\b(href|src)="(' + ASSET_FILES.map((f) => f.replace('.', '\\.')).join('|') + ')(?:\\?v=[^"]*)?"', 'g');

// 把 index.html 對資源檔的引用改成帶 ?v=<hash> 的網址
export function buildIndexHtml(html = defaultRead('index.html'), hashes = assetHashes()) {
  return norm(html).replace(ASSET_REF, (_m, attr, f) => `${attr}="${f}?v=${hashes[f]}"`);
}

// sw.js 的 SHELL 清單：./、index.html 與帶版本的資源網址
export function shellUrls(hashes = assetHashes()) {
  return ['./', 'index.html', ...ASSET_FILES.map((f) => `${f}?v=${hashes[f]}`)];
}

// shell 檔案內容的 hash（index.html 以注入 ?v= 後的應有內容計算，因此涵蓋所有資源的 hash，且不會循環）
export function shellHash(readShell = defaultRead) {
  const hashes = assetHashes(readShell);
  const h = createHash('sha256');
  for (const f of SHELL_FILES) {
    const text = f === 'logic.js' ? buildLogicJs() : f === 'index.html' ? buildIndexHtml(readShell(f), hashes) : norm(readShell(f));
    h.update(f + '\n' + text + '\n');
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
  writeFileSync(SW_TARGET, buildSwJs(), 'utf8');
  console.log('已產生 web/logic.js、web/index.html（?v= hash）與 web/sw.js 版本');
}
