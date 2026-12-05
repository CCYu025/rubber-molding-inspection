// repo-scan 邏輯：輸入檔名與內容，回傳命中清單。不讀檔，方便測試。
const HOME_PATHS = ['C:' + String.fromCharCode(92) + 'Users', '/Us' + 'ers/'];
const ID_LIKE = /[A-Za-z0-9_-]{30,}/g;
// 例外：只有 web/config.js 可含完全符合此格式的 Web App 網址，且只放行其中的 <ID>。
const WEB_APP_URL = /https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec(?![A-Za-z0-9_\/-])/g;
const CONFIG_FILE = 'web/config.js';

export function isExcluded(name) {
  return name.split(String.fromCharCode(92)).join('/').startsWith('reference/');
}

export function scanContent(name, text) {
  const hits = [];
  if (isExcluded(name)) return hits;
  if (text.includes(String.fromCharCode(0))) return hits; // 二進位檔
  for (const b of HOME_PATHS) if (text.includes(b)) hits.push(`${name}: 含個人路徑 ${b}`);
  let body = text;
  if (name.split(String.fromCharCode(92)).join('/') === CONFIG_FILE) {
    body = text.replace(WEB_APP_URL, 'https://script.google.com/macros/s/ID/exec');
  }
  for (const m of body.match(ID_LIKE) || []) {
    if (/^[-_]+$/.test(m)) continue;
    hits.push(`${name}: 疑似 Google 檔案 ID（${m.length} 字元）`);
  }
  return hits;
}
