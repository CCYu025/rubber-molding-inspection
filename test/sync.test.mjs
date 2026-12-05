import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildLogicGs, TARGET } from '../scripts/build-gas.mjs';

test('gas/Logic.gs 與 shared/logic.js 同步', () => {
  assert.equal(readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n'), buildLogicGs());
});
test('Logic.gs 檔頭註明自動產生', () => {
  assert.match(readFileSync(TARGET, 'utf8'), /請勿手改/);
});
test('appsscript.json 設定', () => {
  const j = JSON.parse(readFileSync(new URL('../gas/appsscript.json', import.meta.url), 'utf8'));
  assert.equal(j.timeZone, 'Asia/Taipei');
  assert.equal(j.runtimeVersion, 'V8');
  assert.equal(j.webapp.executeAs, 'USER_DEPLOYING');
  assert.equal(j.webapp.access, 'ANYONE_ANONYMOUS');
});

import { buildLogicJs, TARGET as WEB_TARGET } from '../scripts/build-web.mjs';
test('web/logic.js 與 shared/logic.js 同步', () => {
  assert.equal(readFileSync(WEB_TARGET, 'utf8').replace(/\r\n/g, '\n'), buildLogicJs());
});
test('web/logic.js 檔頭註明自動產生', () => {
  assert.match(readFileSync(WEB_TARGET, 'utf8'), /請勿手改/);
});

import { buildSwJs, shellHash, SW_TARGET, SHELL_FILES, VERSION_LINE } from '../scripts/build-web.mjs';
test('web/sw.js 的快取版本與 shell 檔案內容同步', () => {
  assert.equal(readFileSync(SW_TARGET, 'utf8').replace(/\r\n/g, '\n'), buildSwJs());
});
test('shell 檔案內容改變 → hash 改變 → 舊 sw.js 與 buildSwJs() 不一致（web-sync 會失敗）', () => {
  const base = shellHash();
  const changed = shellHash((f) => (f === 'core.js' ? 'changed' : readFileSync(new URL('../web/' + f, import.meta.url), 'utf8').replace(/\r\n/g, '\n')));
  assert.notEqual(base, changed);
  const sw = readFileSync(SW_TARGET, 'utf8').replace(/\r\n/g, '\n');
  assert.notEqual(buildSwJs(sw, changed), sw);
});
test('shell 檔案清單涵蓋 index.html 載入的 css 與 js', () => {
  for (const f of ['index.html', 'style.css', 'config.js', 'logic.js', 'core.js', 'app.js']) assert.ok(SHELL_FILES.includes(f), f);
});
test('sw.js 有且只有一行 VERSION 宣告', () => {
  const sw = readFileSync(SW_TARGET, 'utf8').replace(/\r\n/g, '\n');
  assert.equal(sw.split('\n').filter((l) => VERSION_LINE.test(l)).length, 1);
});
