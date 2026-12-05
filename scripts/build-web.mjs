// 從 shared/logic.js 產生 web/logic.js（瀏覽器版本）。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = resolve(root, 'shared/logic.js');
export const TARGET = resolve(root, 'web/logic.js');

const HEADER =
  '// 此檔由 scripts/build-web.mjs 從 shared/logic.js 自動產生，請勿手改。\n' +
  '// 修改請編輯 shared/logic.js，再執行 npm run build:web。\n\n';

export function buildLogicJs() {
  const src = readFileSync(SOURCE, 'utf8').replace(/\r\n/g, '\n');
  return HEADER + src;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(TARGET, buildLogicJs(), 'utf8');
  console.log('已產生 web/logic.js');
}
