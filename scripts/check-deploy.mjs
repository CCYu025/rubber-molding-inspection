// 部署後檢查：抓正式網址的 index.html，逐一下載 ?v= 引用的資源比對內容 hash，並確認 sw.js 的 VERSION 與 repo 的 build 結果一致。
// 只用 node 與 curl，不需要額外套件。用法：node scripts/check-deploy.mjs <正式網址> [重試間隔秒數] [最多重試次數]
// Pages 生效可能有延遲：預設每 15 秒重試、最多 12 次（約 3 分鐘）。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { assetHashes, shellHash } from './build-web.mjs';

const norm = (s) => s.replace(/\r\n/g, '\n');
export const sha10 = (text) => createHash('sha256').update(norm(text)).digest('hex').slice(0, 10);

// index.html 裡所有 <檔名>?v=<hash> 的引用
export function extractRefs(html) {
  const out = [];
  for (const m of html.matchAll(/\b(?:href|src)="([A-Za-z0-9_.-]+)\?v=([0-9a-f]+)"/g)) out.push({ file: m[1], v: m[2] });
  return out;
}

export function swVersion(text) {
  const m = /^var VERSION = '([^']*)';$/m.exec(norm(text));
  return m ? m[1] : null;
}

// fetched：{ html, assets: { 檔名: 內容 }, sw }；expected：{ hashes: { 檔名: hash }, version }。回問題清單（空陣列 ＝ 通過）
export function compareDeploy(fetched, expected) {
  const problems = [];
  const refs = extractRefs(fetched.html || '');
  if (refs.length === 0) problems.push('index.html 沒有任何 ?v= 引用');
  for (const name of Object.keys(expected.hashes)) {
    if (!refs.some((r) => r.file === name)) problems.push(`index.html 缺少 ${name} 的 ?v= 引用`);
  }
  for (const r of refs) {
    if (expected.hashes[r.file] !== undefined && expected.hashes[r.file] !== r.v) {
      problems.push(`${r.file} 的 ?v=${r.v} 與 repo 的 build 結果（${expected.hashes[r.file]}）不同`);
    }
    const body = fetched.assets ? fetched.assets[r.file] : undefined;
    if (typeof body !== 'string') problems.push(`${r.file} 沒有下載到`);
    else if (sha10(body) !== r.v) problems.push(`${r.file} 的內容 hash（${sha10(body)}）與 ?v=${r.v} 不符`);
  }
  const v = typeof fetched.sw === 'string' ? swVersion(fetched.sw) : null;
  if (v === null) problems.push('sw.js 沒有下載到或找不到 VERSION');
  else if (v !== expected.version) problems.push(`sw.js VERSION（${v}）與 repo 的 build 結果（${expected.version}）不同`);
  return problems;
}

function curl(url) {
  return execFileSync('curl', ['-fsS', '--max-time', '30', '-H', 'Cache-Control: no-cache', url], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

export function fetchDeployed(baseUrl, get = curl) {
  const base = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  const bust = `cb=${Date.now()}`;
  const html = get(`${base}index.html?${bust}`);
  const assets = {};
  for (const r of extractRefs(html)) assets[r.file] = get(`${base}${r.file}?v=${r.v}&${bust}`);
  const sw = get(`${base}sw.js?${bust}`);
  return { html, assets, sw };
}

const defaultSleep = (ms) => new Promise((res) => setTimeout(res, ms));

// 重試執行檢查，回傳結果碼（0 ＝ 通過，1 ＝ 失敗）。get、sleep、expected、log 可注入（測試用）
export async function run(url, opts = {}) {
  const {
    get = curl, sleep = defaultSleep, retries = 12, intervalSec = 15,
    expected = { hashes: assetHashes(), version: shellHash() },
    log = (m) => console.error(m), info = (m) => console.log(m),
  } = opts;
  for (let i = 1; i <= retries; i++) {
    let problems;
    try {
      problems = compareDeploy(fetchDeployed(url, get), expected);
    } catch (e) {
      problems = [`下載失敗：${String(e.message || e).split(String.fromCharCode(10))[0]}`];
    }
    if (problems.length === 0) { info(`部署後檢查通過（第 ${i} 次嘗試）`); return 0; }
    log(`第 ${i} 次嘗試未通過：${problems.join('；')}`);
    if (i < retries) await sleep(intervalSec * 1000);
  }
  log('部署後檢查失敗');
  return 1;
}

// 解析命令列：<網址> [重試間隔秒數] [最多重試次數]
export function parseArgs(argv) {
  const [url, intervalSec = '15', maxTries = '12'] = argv;
  return { url, intervalSec: Number(intervalSec), retries: Number(maxTries) };
}

// 回傳結果碼（0 通過、1 失敗、2 用法錯誤）。runFn 可注入（測試用）
export async function main(argv, runFn = run) {
  const a = parseArgs(argv);
  if (!a.url) { console.error('用法：node scripts/check-deploy.mjs <正式網址>'); return 2; }
  return runFn(a.url, { retries: a.retries, intervalSec: a.intervalSec });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exit(await main(process.argv.slice(2)));
