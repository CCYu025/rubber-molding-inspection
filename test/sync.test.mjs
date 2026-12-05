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
