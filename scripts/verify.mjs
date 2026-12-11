// 一鍵驗證：gas-sync、viewer-gas-sync、web-sync、tests、repo-scan。最後一行輸出 JSON 結果。
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { buildLogicGs, buildViewerLogicGs, TARGET, VIEWER_TARGET } from './build-gas.mjs';
import { buildLogicJs, buildSwJs, buildIndexHtml, INDEX_TARGET, TARGET as WEB_TARGET, SW_TARGET } from './build-web.mjs';
import { scanContent, isExcluded } from './repo-scan.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const checks = {};

// 1. gas-sync
try {
  const actual = existsSync(TARGET) ? readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n') : null;
  checks['gas-sync'] = actual === buildLogicGs() ? 'pass' : 'fail';
} catch {
  checks['gas-sync'] = 'fail';
}
if (checks['gas-sync'] === 'fail') console.error('gas-sync 失敗：gas/Logic.gs 與 shared/logic.js 不一致，請執行 npm run build:gas');

try {
  const actual = readFileSync(VIEWER_TARGET, 'utf8').replace(/\r\n/g, '\n');
  checks['viewer-gas-sync'] = actual === buildViewerLogicGs() ? 'pass' : 'fail';
} catch {
  checks['viewer-gas-sync'] = 'fail';
}
if (checks['viewer-gas-sync'] === 'fail') console.error('viewer-gas-sync 失敗，請執行 npm run build:gas -- --viewer');

// 1b. web-sync
try {
  const actual = existsSync(WEB_TARGET) ? readFileSync(WEB_TARGET, 'utf8').replace(/\r\n/g, '\n') : null;
  const sw = existsSync(SW_TARGET) ? readFileSync(SW_TARGET, 'utf8').replace(/\r\n/g, '\n') : null;
  const html = existsSync(INDEX_TARGET) ? readFileSync(INDEX_TARGET, 'utf8').replace(/\r\n/g, '\n') : null;
  checks['web-sync'] = actual === buildLogicJs() && sw === buildSwJs() && html === buildIndexHtml() ? 'pass' : 'fail';
} catch {
  checks['web-sync'] = 'fail';
}
if (checks['web-sync'] === 'fail') console.error('web-sync 失敗：web/logic.js 與 shared/logic.js 不一致，請執行 npm run build:web');

// 2. tests
{
  const testDir = join(root, 'test');
  const files = readdirSync(testDir).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => join('test', f));
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const out = (r.stdout || '') + (r.stderr || '');
  const num = (name) => {
    const m = out.match(new RegExp('^# ' + name + ' ([0-9]+)', 'm'));
    return m ? Number(m[1]) : 0;
  };
  const pass = num('pass');
  const fail = num('fail');
  // 只印失敗相關行，避免輸出過長
  for (const line of out.split('\n')) if (/^\s*not ok|^# (tests|pass|fail)/.test(line)) console.error(line);
  checks.tests = { pass, fail };
  if (r.status !== 0 || r.error) checks.tests.fail = Math.max(fail, 1);
  if (pass === 0) checks.tests.fail = Math.max(checks.tests.fail, 1);
}

// 3. repo-scan
{
  const ls = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8',
  });
  let ok = ls.status === 0;
  const hits = [];
  if (ok) {
    for (const f of ls.stdout.split('\0').filter(Boolean)) {
      if (isExcluded(f)) continue;
      const p = join(root, f);
      if (!existsSync(p)) continue;
      let text;
      try { text = readFileSync(p, 'utf8'); } catch { continue; }
      hits.push(...scanContent(f, text));
    }
  }
  ok = ok && hits.length === 0;
  hits.forEach((h) => console.error('repo-scan：' + h));
  checks['repo-scan'] = ok ? 'pass' : 'fail';
}

const pass =
  checks['gas-sync'] === 'pass' && checks['viewer-gas-sync'] === 'pass' && checks['web-sync'] === 'pass' &&
  checks.tests.fail === 0 && checks.tests.pass > 0 && checks['repo-scan'] === 'pass';
console.log(JSON.stringify({ pass, checks }));
process.exit(pass ? 0 : 1);
