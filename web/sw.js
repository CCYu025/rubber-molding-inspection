/*
 * Service worker：只快取 app shell（html、css、js），讓沒網路時也能開啟頁面。
 * API 請求（跨來源）一律不攔截、不快取。
 * VERSION 由 scripts/build-web.mjs 依 shell 檔案內容的 hash 自動寫入（請勿手改；npm run build:web）。
 * 啟用時會刪掉舊版快取。
 */
var VERSION = '7db562c618';
var CACHE = 'rmi-shell-' + VERSION;
var SHELL = ['./', 'index.html', 'style.css', 'config.js', 'logic.js', 'core.js', 'app.js'];
var NETWORK_WAIT_MS = 4000;

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (c) { return c.addAll(SHELL); }).then(function () { return self.skipWaiting(); })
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
function networkFirst(request) {
  var network = new Promise(function (resolve, reject) {
    var timer = setTimeout(function () { reject(new Error('timeout')); }, NETWORK_WAIT_MS);
    fetch(request).then(function (resp) {
      clearTimeout(timer);
      if (resp && resp.ok) {
        var copy = resp.clone();
        caches.open(CACHE).then(function (c) { return c.put(request, copy); });
      }
      resolve(resp);
    }, function (err) { clearTimeout(timer); reject(err); });
  });
  return network.catch(function () {
    // ignoreSearch：index.html?m=H2 也能對到快取的 index.html
    return caches.match(request, { ignoreSearch: true }).then(function (hit) {
      return hit || caches.match('index.html');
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
