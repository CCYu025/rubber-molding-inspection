// 從 shared/ 產生兩個 Apps Script 專案的共用邏輯。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const SOURCE = resolve(root, 'shared/logic.js');
export const TARGET = resolve(root, 'gas/Logic.gs');
export const VIEWER_TARGET = resolve(root, 'viewer-gas/ViewerLogic.gs');

const HEADER =
  '// 此檔由 scripts/build-gas.mjs 從 shared/logic.js 自動產生，請勿手改。\n' +
  '// 修改請編輯 shared/logic.js，再執行 npm run build:gas。\n\n';

export function buildLogicGs() {
  const src = readFileSync(SOURCE, 'utf8').replace(/\r\n/g, '\n');
  return HEADER + src;
}

export function buildViewerLogicGs() {
  const source = readFileSync(resolve(root, 'shared/viewer-logic.js'), 'utf8').replace(/\r\n/g, '\n');
  return '// 此檔由 scripts/build-gas.mjs 從 shared/viewer-logic.js 自動產生，請勿手改。\n' +
    '// 修改請編輯 shared/viewer-logic.js，再執行 npm run build:gas -- --viewer。\n\n' + source;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.argv.includes('--viewer')) {
    writeFileSync(TARGET, buildLogicGs(), 'utf8');
    console.log('已產生 gas/Logic.gs');
  }
  writeFileSync(VIEWER_TARGET, buildViewerLogicGs(), 'utf8');
  console.log('已產生 viewer-gas/ViewerLogic.gs');
}
