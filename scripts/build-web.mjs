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

// shell 檔案內容的 hash（logic.js 以應有內容計算，不受換行或過期影響）
export function shellHash(readShell = (f) => norm(readFileSync(resolve(root, 'web', f), 'utf8'))) {
  const h = createHash('sha256');
  for (const f of SHELL_FILES) {
    h.update(f + '\n' + (f === 'logic.js' ? buildLogicJs() : readShell(f)) + '\n');
  }
  return h.digest('hex').slice(0, 10);
}

export const VERSION_LINE = /^var VERSION = '[^']*';$/m;

export function buildSwJs(sw = norm(readFileSync(SW_TARGET, 'utf8')), hash = shellHash()) {
  return sw.replace(VERSION_LINE, `var VERSION = '${hash}';`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(TARGET, buildLogicJs(), 'utf8');
  writeFileSync(SW_TARGET, buildSwJs(), 'utf8');
  console.log('已產生 web/logic.js 與 web/sw.js 版本');
}
