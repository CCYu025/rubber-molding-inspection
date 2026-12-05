import test from 'node:test';
import assert from 'node:assert/strict';
import { scanContent, isExcluded } from '../scripts/repo-scan.mjs';

// 假字串一律動態組合，避免 repo-scan 掃到本檔
const id = (n) => 'A'.repeat(n);
const bs = String.fromCharCode(92);

test('repo-scan：30 字元疑似 ID 被抓到', () => {
  const hits = scanContent('src/a.js', 'x = "' + id(30) + '"');
  assert.equal(hits.length, 1);
});
test('repo-scan：29 字元不抓', () => {
  assert.deepEqual(scanContent('src/a.js', 'x = "' + id(29) + '"'), []);
});
test('repo-scan：含 -、_、數字的 ID 也被抓到', () => {
  assert.equal(scanContent('a.js', ['abc', '12_', '-xyz'].join('').repeat(4)).length, 1);
});
test('repo-scan：純 - 或 _ 的分隔線不算', () => {
  assert.deepEqual(scanContent('a.md', '-'.repeat(60) + '\n' + '_'.repeat(40)), []);
});
test('repo-scan：docs/ 下的檔案要被掃（含簡報）', () => {
  assert.equal(scanContent('docs/x.md', id(30)).length, 1);
  assert.equal(scanContent('docs/briefs/phase-1.md', id(30)).length, 1);
});
test('repo-scan：reference/ 被排除（含 Windows 路徑分隔）', () => {
  assert.equal(isExcluded('reference/a.txt'), true);
  assert.equal(isExcluded('reference' + bs + 'a.txt'), true);
  assert.deepEqual(scanContent('reference/a.txt', id(40)), []);
  assert.equal(isExcluded('docs/reference/a.txt'), false);
});
test('repo-scan：Windows 與 macOS 家目錄路徑被抓到', () => {
  assert.equal(scanContent('a.md', 'C:' + bs + 'Users' + bs + 'someone').length, 1);
  assert.equal(scanContent('a.md', '/Us' + 'ers/someone').length, 1);
});
test('repo-scan：一般內容不誤報', () => {
  assert.deepEqual(scanContent('a.md', '一般文字 C:' + bs + 'dev 與 /usr/bin'), []);
});
test('repo-scan：一個檔案多個命中各自回報', () => {
  assert.equal(scanContent('a.md', id(30) + ' ' + 'B'.repeat(31)).length, 2);
});

// ---- 第二期：web/config.js 的 Web App 網址例外 ----
const webAppUrl = (idLen) => 'https://script.google.com/macros/s/' + 'B'.repeat(idLen) + '/exec';
test('repo-scan A-web：web/config.js 合法 Web App 網址通過', () => {
  const text = 'window.APP_CONFIG = { apiUrl: "' + webAppUrl(60) + '" };';
  assert.deepEqual(scanContent('web/config.js', text), []);
  assert.deepEqual(scanContent('web' + bs + 'config.js', text), []);
});
test('repo-scan A-web：config.js 夾帶 Sheet 形式長 ID 失敗', () => {
  const text = 'apiUrl: "' + webAppUrl(60) + '", x: "' + id(44) + '"';
  assert.equal(scanContent('web/config.js', text).length, 1);
});
test('repo-scan A-web：config.js 內網址以外的長字串失敗（不因含網址而整檔放行）', () => {
  assert.equal(scanContent('web/config.js', webAppUrl(60) + ' ' + 'C'.repeat(35)).length, 1);
});
test('repo-scan A-web：config.js 網址格式不符（非 https、非 /exec、尾端夾帶）不放行', () => {
  assert.equal(scanContent('web/config.js', 'http://script.google.com/macros/s/' + 'B'.repeat(60) + '/exec').length, 1);
  assert.equal(scanContent('web/config.js', 'https://script.google.com/macros/s/' + 'B'.repeat(60) + '/dev').length, 1);
  assert.equal(scanContent('web/config.js', 'https://example.com/macros/s/' + 'B'.repeat(60) + '/exec').length, 1);
});
test('repo-scan A-web：其他檔案含 Web App 網址失敗', () => {
  for (const f of ['web/app.js', 'docs/deploy-web.md', 'config.js', 'web/sub/config.js', 'x/web/config.js']) {
    assert.equal(scanContent(f, webAppUrl(60)).length, 1, f);
  }
});
