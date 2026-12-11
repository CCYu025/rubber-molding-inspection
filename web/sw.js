/*
 * Service worker：只快取 app shell（html、css、js），讓沒網路時也能開啟頁面。
 * API 請求（跨來源）一律不攔截、不快取。
 * VERSION 與 SHELL 清單（資源網址帶 ?v=<內容 hash>）由 scripts/build-web.mjs 自動寫入（請勿手改；npm run build:web）。
 * 安裝時以 cache: 'reload' 抓檔；網路優先時以 no-cache 向伺服器驗證；離線後援只有導覽請求忽略查詢字串。
 * 啟用時會刪掉舊版快取。
 */
var VERSION = '06e55b4c76';
var CACHE = 'rmi-shell-' + VERSION;
var SHELL = ['./', 'index.html', 'view.html', 'style.css?v=de113b8f80', 'config.js?v=81cb84500b', 'logic.js?v=28c615c76c', 'core.js?v=080b4e8906', 'app.js?v=70884a1590', 'view-core.js?v=99df7cbd1a', 'view.js?v=bdf3b314c9'];
var NETWORK_WAIT_MS = 4000;

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (c) {
      // cache: 'reload'：略過 HTTP 快取，直接向伺服器抓
      return c.addAll(SHELL.map(function (u) { return new Request(u, { cache: 'reload' }); }));
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
    }).then(function () { return self.clients.claim(); })
  );
});

// 網路優先（拿得到最新版），逾時或失敗才用快取；成功時更新快取
// 向伺服器驗證（no-cache，ETag 回 304），不直接拿瀏覽器 HTTP 快取裡的舊檔。
// 導覽請求（mode 為 navigate）不能帶 cache 選項，改用同網址的新 Request。
function networkFirst(request) {
  var isNav = request.mode === 'navigate';
  var network = new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('timeout')); }, NETWORK_WAIT_MS);
    var outgoing = isNav
      ? fetch(new Request(request.url, { cache: 'no-cache', credentials: request.credentials }))
      : fetch(request, { cache: 'no-cache' });
    outgoing.then(function (resp) {
      clearTimeout(timer);
      if (resp && resp.ok) {
        var copy = resp.clone();
        caches.open(CACHE).then(function (c) { return c.put(request, copy); });
      }
      resolve(resp);
    }, function (err) { clearTimeout(timer); reject(err); });
  });
  return network.catch(function () {
    if (isNav) {
      // 只有頁面導覽忽略查詢字串：index.html?m=H2 也能對到快取的 index.html
      var page = new URL(request.url).pathname.endsWith('/view.html') ? 'view.html' : 'index.html';
      return caches.match(request, { ignoreSearch: true }).then(function (hit) {
        return hit || caches.match(page).then(function (fallback) { return fallback || Response.error(); });
      });
    }
    // js、css 以完整網址（含 ?v=）精確比對；比對不到就回網路錯誤，不拿別版檔案頂替
    return caches.match(request).then(function (hit) {
      return hit || Response.error();
    });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;
  var url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // API 等跨來源請求不碰
  event.respondWith(networkFirst(req));
});
