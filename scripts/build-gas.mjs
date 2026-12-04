// 從 shared/logic.js 產生 gas/Logic.gs（Apps Script 版本）。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = resolve(root, 'shared/logic.js');
export const TARGET = resolve(root, 'gas/Logic.gs');

const HEADER =
  '// 此檔由 scripts/build-gas.mjs 從 shared/logic.js 自動產生，請勿手改。\n' +
  '// 修改請編輯 shared/logic.js，再執行 npm run build:gas。\n\n';

export function buildLogicGs() {
  const src = readFileSync(SOURCE, 'utf8').replace(/\r\n/g, '\n');
  return HEADER + src;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(TARGET, buildLogicGs(), 'utf8');
  console.log('已產生 gas/Logic.gs');
}
