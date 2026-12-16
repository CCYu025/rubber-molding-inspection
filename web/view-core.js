/* 查閱頁的資料處理與通行證。 */
(function (root, factory) {
  if (typeof module === 'object' && module && module.exports) module.exports = factory();
  else root.ViewerCore = factory();
})(globalThis, function () {
  'use strict';

  const DAY = 86400000;
  const TAIPEI_OFFSET = 8 * 60 * 60 * 1000;
  const TOKEN_KEY = 'rmi:viewer-token';
  const LOCAL_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
  const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  const FORMAT = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  });
  const LIMITS = [
    ['厚度最小值', '厚度下限', true], ['厚度最大值', '厚度上限', false],
    ['防爆膜最小值', '防爆膜下限', true], ['防爆膜最大值', '防爆膜上限', false]
  ];
  const VIEW_NAV_TABLE = {
    closed: { title: '查閱紀錄', backText: '‹ 回選人員', target: 'index' },
    login: { title: '查閱紀錄', backText: '‹ 回選人員', target: 'index' },
    list: { title: '查閱紀錄', backText: '‹ 回選人員', target: 'index' },
    detail: { title: (row) => formatTime(row['伺服器時間']), backText: '‹ 清單', target: 'list' }
  };

  function isBlank(value) {
    return value == null || (typeof value === 'string' && value.trim() === '');
  }

  function numberAtThreePlaces(value) {
    if (typeof value === 'string') {
      const normalized = value.normalize('NFKC').trim();
      if (!normalized) return null;
      value = Number(normalized);
    }
    if (!Number.isFinite(value)) return null;
    if (Math.abs(value) >= Number.MAX_SAFE_INTEGER / 1000) return value;
    // 移動十進位小數點，避免 0.5005 * 1000 落在 500.5 的下方。
    const [digits, exponent = '0'] = Math.abs(value).toString().split('e');
    const scaled = Number(digits + 'e' + (Number(exponent) + 3));
    return Math.sign(value) * Math.round(scaled) / 1000;
  }

  function outOfSpec(row) {
    return LIMITS.filter(([measurement, bound, lower]) => {
      const value = numberAtThreePlaces(row[measurement]);
      const limit = numberAtThreePlaces(row[bound]);
      return value !== null && limit !== null && (lower ? value < limit : value > limit);
    }).map(([measurement]) => measurement);
  }

  function formatTime(value) {
    if (isBlank(value)) return '—';
    if (typeof value !== 'string') return String(value);
    const iso = LOCAL_TIME.test(value) ? value.replace(' ', 'T') + '+08:00' : value;
    const ms = ISO_TIME.test(iso) ? Date.parse(iso) : NaN;
    if (!Number.isFinite(ms)) return value;
    const parts = Object.fromEntries(FORMAT.formatToParts(ms).map(({ type, value }) => [type, value]));
    return `${Number(parts.month)}/${Number(parts.day)} ${parts.hour}:${parts.minute}`;
  }

  function dateRange(days, now = Date.now()) {
    if (days === 'all') return {};
    const today = now + TAIPEI_OFFSET;
    const dateOnly = (ms) => new Date(ms).toISOString().slice(0, 10);
    return { dateFrom: dateOnly(today - (Number(days) - 1) * DAY), dateTo: dateOnly(today) };
  }

  function searchText(value) {
    return value.trim().slice(0, 50).trim();
  }

  function listRequest(token, { days, machine, category, ngOnly, q }, cursor, now) {
    const filter = dateRange(days, now);
    if (machine) filter.machine = machine;
    if (category) filter.category = category;
    if (ngOnly) filter.ngOnly = true;
    const query = searchText(q);
    if (query) filter.q = query;
    const body = { action: 'list', token, filter, limit: 30 };
    if (cursor !== null) body.cursor = cursor;
    return body;
  }

  function isTokenCurrent(pass, now = Date.now()) {
    return typeof pass?.token === 'string' && pass.token !== '' && typeof pass.expiresAt === 'string' &&
      ISO_TIME.test(pass.expiresAt) && Date.parse(pass.expiresAt) > now;
  }

  function readToken(storage, now) {
    try {
      const raw = storage.getItem(TOKEN_KEY);
      if (raw === null) return null;
      const pass = JSON.parse(raw);
      if (isTokenCurrent(pass, now)) return { token: pass.token, expiresAt: pass.expiresAt };
    } catch { /* 儲存空間可能停用，或資料已損壞。 */ }
    removeToken(storage);
    return null;
  }

  function removeToken(storage) {
    try { storage.removeItem(TOKEN_KEY); } catch { /* 此裝置的儲存空間停用。 */ }
  }

  function loadToken(local, session, now = Date.now()) {
    const temporary = readToken(session, now);
    const remembered = readToken(local, now);
    return temporary || remembered;
  }

  function clearToken(local, session) {
    removeToken(local);
    removeToken(session);
  }

  function saveToken(local, session, { token, expiresAt }, remember) {
    clearToken(local, session);
    try {
      (remember ? local : session).setItem(TOKEN_KEY, JSON.stringify({ token, expiresAt }));
    } catch { /* 儲存失敗時，本頁仍可使用記憶體中的通行證。 */ }
  }

  function retryMinutes(seconds) {
    return Math.max(0, Math.ceil(seconds / 60));
  }

  async function requestWithAuth(send, body, isCurrent) {
    const result = await send(body);
    if (result?.code === 'AUTH' && isCurrent()) return send(body);
    return result;
  }

  return { VIEW_NAV_TABLE, isBlank, outOfSpec, formatTime, dateRange, searchText, listRequest, isTokenCurrent, loadToken, clearToken, saveToken, retryMinutes, requestWithAuth };
});
