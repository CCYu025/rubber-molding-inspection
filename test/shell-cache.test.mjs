import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';
import vm from 'node:vm';
import { assetHashes, buildIndexHtml, buildViewHtml, shellUrls, shellHash, buildSwJs, ASSET_FILES, VIEW_ASSET_FILES } from '../scripts/build-web.mjs';

const webDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'web');
const read = (f) => readFileSync(join(webDir, f), 'utf8').replace(/\r\n/g, '\n');
const refsOf = (html) => [...html.matchAll(/\b(?:src|href)="([^"#]+)"/g)].map((m) => m[1]);
const shellOf = (sw) => vm.runInNewContext(sw.match(/^var SHELL = (\[.*\]);$/m)[1]);

// C1
test('C1 index.html 引用的每個 shell 資源都帶 ?v=，且 hash 等於該檔目前內容的 hash', () => {
  const html = read('index.html');
  const hashes = assetHashes();
  const refs = refsOf(html);
  for (const f of ASSET_FILES) {
    const hit = refs.filter((r) => r.startsWith(f));
    assert.equal(hit.length, 1, f + ' 應被引用一次');
    assert.equal(hit[0], `${f}?v=${hashes[f]}`, f);
  }
  assert.equal(html, buildIndexHtml());
});
test('C1 資源檔內容改變 → 該檔 hash 改變，index.html 引用隨之改變（舊 index.html 與 buildIndexHtml 不一致）', () => {
  const real = (f) => read(f);
  const base = assetHashes();
  const changed = assetHashes((f) => (f === 'app.js' ? real(f) + '\n// x' : real(f)));
  assert.notEqual(base['app.js'], changed['app.js']);
  for (const f of ASSET_FILES.filter((x) => x !== 'app.js')) assert.equal(base[f], changed[f], f);
  const html = read('index.html');
  assert.notEqual(buildIndexHtml(html, changed), html);
  assert.match(buildIndexHtml(html, changed), new RegExp('src="app\\.js\\?v=' + changed['app.js'] + '"'));
});
test('C1 ?v= 被改錯的 index.html 會被 buildIndexHtml 判為不同步，且能被修正', () => {
  const html = read('index.html');
  const bad = html.replace(/(src="core\.js\?v=)[0-9a-f]{10}/, '$10000000000');
  assert.notEqual(bad, html);
  assert.notEqual(bad, buildIndexHtml());
  assert.equal(buildIndexHtml(bad), buildIndexHtml());
});
test('C1 hash 與換行無關（CRLF 與 LF 相同）', () => {
  const lf = assetHashes((f) => read(f));
  const crlf = assetHashes((f) => read(f).replace(/\n/g, '\r\n'));
  assert.deepEqual(lf, crlf);
});

// C2
test('C1 view.html 資源帶 ?v=，而且與目前內容的 hash 相同', () => {
  const html = read('view.html');
  const hashes = assetHashes(undefined, VIEW_ASSET_FILES);
  assert.deepEqual(refsOf(html), VIEW_ASSET_FILES.map((file) => `${file}?v=${hashes[file]}`));
  assert.equal(html, buildViewHtml());
});
test('C2 SHELL 包含兩個 HTML 頁面和兩頁共用或各自使用的所有資源', () => {
  const shell = shellOf(read('sw.js'));
  const refs = new Set(['./', 'index.html', 'view.html', ...refsOf(read('index.html')), ...refsOf(read('view.html'))]);
  assert.deepEqual([...shell].sort(), [...refs].sort());
  assert.deepEqual([...shell], shellUrls());
});
test('C2 SHELL 的資源網址都帶 ?v=', () => {
  for (const u of shellOf(read('sw.js'))) {
    if (u === './' || u.endsWith('.html')) continue;
    assert.match(u, /^[a-z-]+\.(css|js)\?v=[0-9a-f]{10}$/, u);
  }
});

// C3
test("C3 install 以 cache: 'reload' 建 Request 抓 shell（不再直接 addAll(SHELL)）", () => {
  const sw = read('sw.js');
  const install = sw.slice(sw.indexOf("addEventListener('install'"), sw.indexOf("addEventListener('activate'"));
  assert.match(install, /new Request\(u, \{ cache: 'reload' \}\)/);
  assert.match(install, /addAll\(SHELL\.map/);
  assert.ok(!/addAll\(SHELL\)/.test(install));
});
test("C3 網路優先：一般請求 fetch(request, { cache: 'no-cache' })；導覽請求用新 Request（url、no-cache、credentials）", () => {
  const sw = read('sw.js');
  const nf = sw.slice(sw.indexOf('function networkFirst'), sw.indexOf("addEventListener('fetch'"));
  assert.match(nf, /request\.mode === 'navigate'/);
  assert.match(nf, /fetch\(request, \{ cache: 'no-cache' \}\)/);
  assert.match(nf, /new Request\(request\.url, \{ cache: 'no-cache', credentials: request\.credentials \}\)/);
  assert.ok(!/fetch\(request\)/.test(nf), '不得有預設快取模式的 fetch(request)');
});

// C4
test('C4 快取後援：ignoreSearch 只出現在導覽分支；資源請求精確比對，未命中回 Response.error()', () => {
  const sw = read('sw.js');
  const nf = sw.slice(sw.indexOf('function networkFirst'), sw.indexOf("addEventListener('fetch'"));
  assert.equal((nf.match(/ignoreSearch/g) || []).length, 1);
  const nav = nf.slice(nf.indexOf('if (isNav)'), nf.indexOf('// js、css'));
  assert.match(nav, /ignoreSearch: true/);
  const res = nf.slice(nf.indexOf('// js、css'));
  assert.ok(!/ignoreSearch/.test(res));
  assert.match(res, /caches\.match\(request\)/);
  assert.match(res, /Response\.error\(\)/);
  assert.ok(!/caches\.match\('index\.html'\)/.test(res), '資源後援不得拿 index.html 頂替');
});

// C4 行為：以假的 caches／fetch 在 vm 內執行 sw.js
function runSw({ fetchImpl, cached = {}, onPut = () => {} }) {
  const listeners = {};
  const store = new Map(Object.entries(cached));
  const norm = (u, ignoreSearch) => { const x = new URL(u, 'https://x.test/app/'); return ignoreSearch ? x.origin + x.pathname : x.href; };
  const caches = {
    open: async () => ({ put: async (req, resp) => { onPut(req); store.set(norm(req.url || req), resp); }, addAll: async () => {} }),
    keys: async () => [], delete: async () => true,
    match: async (req, opt) => {
      const target = norm(typeof req === 'string' ? req : req.url, opt && opt.ignoreSearch);
      for (const [k, v] of store) if (norm(k, opt && opt.ignoreSearch) === target) return v;
      return undefined;
    },
  };
  const ctx = {
    self: { addEventListener: (n, f) => { listeners[n] = f; }, location: { origin: 'https://x.test' }, skipWaiting() {}, clients: { claim() {} } },
    caches, fetch: fetchImpl, setTimeout, clearTimeout, URL, Promise, Error,
    Request: class { constructor(u, o) { this.url = new URL(u, 'https://x.test/app/').href; Object.assign(this, o || {}); } },
    Response: { error: () => 'NETWORK_ERROR' },
  };
  vm.runInNewContext(read('sw.js'), ctx);
  return (req) => {
    let response;
    listeners.fetch({ request: Object.assign({ method: 'GET', mode: 'no-cors' }, req), respondWith: (p) => { response = p; } });
    return response;
  };
}
const down = () => Promise.reject(new Error('offline'));
test('C4 行為：離線時資源請求命中同網址才回快取；不同 ?v= 回網路錯誤；導覽請求忽略 ?m=', async () => {
  const send = runSw({
    fetchImpl: down,
    cached: {
      'https://x.test/app/app.js?v=aaaaaaaaaa': 'APP_A',
      'https://x.test/app/index.html': 'INDEX',
    },
  });
  assert.equal(await send({ url: 'https://x.test/app/app.js?v=aaaaaaaaaa' }), 'APP_A');
  assert.equal(await send({ url: 'https://x.test/app/app.js?v=bbbbbbbbbb' }), 'NETWORK_ERROR');
  assert.equal(await send({ url: 'https://x.test/app/app.js' }), 'NETWORK_ERROR');
  assert.equal(await send({ url: 'https://x.test/app/index.html?m=H2', mode: 'navigate' }), 'INDEX');
  assert.equal(await send({ url: 'https://x.test/app/?m=H2', mode: 'navigate' }), 'INDEX');
});
test('C4 行為：網路請求都帶 no-cache（導覽為新 Request）', async () => {
  const seen = [];
  const send = runSw({ fetchImpl: (r, o) => { seen.push({ r, o }); return Promise.resolve({ ok: false }); } });
  await send({ url: 'https://x.test/app/app.js?v=aaaaaaaaaa' });
  assert.equal(seen[0].o.cache, 'no-cache');
  await send({ url: 'https://x.test/app/?m=H2', mode: 'navigate', credentials: 'same-origin' });
  assert.equal(seen[1].r.cache, 'no-cache');
  assert.equal(seen[1].r.url, 'https://x.test/app/?m=H2');
  assert.equal(seen[1].r.credentials, 'same-origin');
});
test('C4 離線導覽 view.html 回查閱頁，缺查閱頁快取時不回填寫頁', async () => {
  const index = { 'https://x.test/app/index.html': 'INDEX' };
  const send = runSw({ fetchImpl: down, cached: { ...index, 'https://x.test/app/view.html': 'VIEW' } });
  assert.equal(await send({ url: 'https://x.test/app/view.html', mode: 'navigate' }), 'VIEW');
  assert.equal(await send({ url: 'https://x.test/app/view.html?offline=1', mode: 'navigate' }), 'VIEW');
  const noView = runSw({ fetchImpl: down, cached: index });
  assert.equal(await noView({ url: 'https://x.test/app/view.html', mode: 'navigate' }), 'NETWORK_ERROR');
});
test('C4 POST、跨來源 GET 與跨來源 POST 都不攔截、不寫快取', async () => {
  const fetched = [];
  const cached = [];
  const send = runSw({
    fetchImpl: async (request) => {
      fetched.push(request.url);
      return { ok: true, clone: () => 'COPY' };
    },
    onPut: (request) => cached.push(request.url),
  });
  const requests = [
    { url: 'https://x.test/app/api', method: 'POST' },
    { url: 'https://other.test/api' },
    { url: 'https://other.test/api', method: 'POST' },
  ];
  const responses = await Promise.all(requests.map(send));
  assert.deepEqual(cached, []);
  assert.deepEqual(fetched, []);
  assert.deepEqual(responses, [undefined, undefined, undefined]);
});

// C5
test('C5 VERSION 依 shell 內容自動更新：index.html 或任一資源改變 → VERSION 改變', () => {
  const real = (f) => read(f);
  const base = shellHash();
  assert.notEqual(base, shellHash((f) => (f === 'style.css' ? real(f) + '\n/* x */' : real(f))));
  assert.notEqual(base, shellHash((f) => (f === 'index.html' ? real(f).replace('<title>', '<title>x') : real(f))));
  assert.notEqual(base, shellHash((f) => (f === 'view.html' ? real(f).replace('<title>', '<title>x') : real(f))));
  assert.notEqual(base, shellHash((f) => (f === 'view.js' ? real(f) + '\n// x' : real(f))));
  const sw = read('sw.js');
  assert.equal(sw, buildSwJs());
  assert.match(sw, new RegExp("^var VERSION = '" + base + "';$", 'm'));
});
test('C5 index.html 未建置（無 ?v=）時 VERSION 與已建置相同（hash 不依賴 index 是否過期）', () => {
  const stripped = (f) => (f.endsWith('.html') ? read(f).replace(/\?v=[0-9a-f]+/g, '') : read(f));
  assert.equal(shellHash(stripped), shellHash());
});
