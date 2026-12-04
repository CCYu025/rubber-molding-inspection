// 一鍵驗證：gas-sync、tests、repo-scan。最後一行輸出 JSON 結果。
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';
import { buildLogicGs, TARGET } from './build-gas.mjs';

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
  const ls = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
    cwd: root, encoding: 'utf8',
  });
  let ok = ls.status === 0;
  const hits = [];
  if (ok) {
    const bad = ['C:' + String.fromCharCode(92) + 'Users', '/Us' + 'ers/'];
    const idLike = /[A-Za-z0-9_-]{40,}/g;
    for (const f of ls.stdout.split('\n').map((s) => s.trim()).filter(Boolean)) {
      // reference/ 為內部資料；docs/briefs/ 的簡報會引用掃描規則本身的字樣
      if (f.startsWith('reference/') || f.startsWith('docs/briefs/')) continue;
      const p = join(root, f);
      if (!existsSync(p)) continue;
      let text;
      try { text = readFileSync(p, 'utf8'); } catch { continue; }
      if (text.includes('\u0000')) continue; // 二進位檔
      for (const b of bad) if (text.includes(b)) hits.push(`${f}: 含個人路徑 ${b}`);
      for (const m of text.match(idLike) || []) {
        if (/^[-_]+$/.test(m)) continue;
        hits.push(`${f}: 疑似 Google 檔案 ID（${m.length} 字元）`);
      }
    }
  }
  ok = ok && hits.length === 0;
  hits.forEach((h) => console.error('repo-scan：' + h));
  checks['repo-scan'] = ok ? 'pass' : 'fail';
}

const pass =
  checks['gas-sync'] === 'pass' && checks.tests.fail === 0 && checks.tests.pass > 0 && checks['repo-scan'] === 'pass';
console.log(JSON.stringify({ pass, checks }));
process.exit(pass ? 0 : 1);
