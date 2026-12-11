// 此檔由 scripts/build-gas.mjs 從 shared/viewer-logic.js 自動產生，請勿手改。
// 修改請編輯 shared/viewer-logic.js，再執行 npm run build:gas -- --viewer。

// 4.1 查閱副本的純邏輯。欄名與正式端的一致性由測試驗證。
var ViewerLogic = (() => {
  const HEADERS = [
    '紀錄ID', '伺服器時間', '機台', '檢查人員', '檢驗類別', '模號', '品名',
    '上模溫度', '下模溫度1', '下模溫度2', '下模溫度3', '厚度最小值', '厚度最大值',
    '厚度下限', '厚度上限', '規格時間戳記',
    '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間',
    '防爆膜最小值', '防爆膜最大值', '防爆膜下限', '防爆膜上限',
  ];
  const COL = Object.fromEntries(HEADERS.map((name, index) => [name, index]));
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const WEEK = 7 * DAY;
  const LOGIN_WINDOW = 10 * 60 * 1000;
  const LOGIN_LIMIT = 10;
  const BLOCK = 2000;
  const SCAN_LIMIT = 10000;
  const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
  const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  const LOCAL_TIME = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
  const BASE64URL = /^[A-Za-z0-9_-]+$/;
  const FILTER_TEXT = ['machine', 'dateFrom', 'dateTo', 'q', 'inspector', 'category'];

  function normalizePassword(password) {
    return typeof password === 'string' ? password.normalize('NFKC') : null;
  }

  function isStrong(password) {
    return Array.from(password).length >= 8 && !/^\p{Decimal_Number}+$/u.test(password);
  }

  function equalsFixed(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
  }

  function issueToken(key, generation, now, remember, codec) {
    const exp = now + (remember === true ? WEEK : 12 * HOUR);
    const encoded = codec.encode(JSON.stringify({ v: 1, exp, gen: generation }));
    return { token: encoded + '.' + codec.sign(encoded, key), expiresAt: new Date(exp).toISOString() };
  }

  function verifyToken(token, key, generation, now, codec) {
    if (typeof token !== 'string' || token.length > 256) return false;
    const parts = token.split('.');
    if (parts.length !== 2 || parts[1].length !== 43 || !parts.every(p => BASE64URL.test(p))) return false;
    const [encoded, signature] = parts;
    if (!equalsFixed(signature, codec.sign(encoded, key))) return false;
    try {
      const json = codec.decode(encoded);
      if (codec.encode(json) !== encoded) return false;
      const data = JSON.parse(json);
      return data && data.v === 1 && data.gen === generation && Number.isSafeInteger(data.exp) &&
        data.exp > now && data.exp <= now + WEEK;
    } catch {
      return false;
    }
  }

  function recentFailures(times, now) {
    return times.filter(time => time > now - DAY);
  }

  function retryAfter(times, now) {
    const recent = times.filter(time => time > now - LOGIN_WINDOW);
    if (recent.length < LOGIN_LIMIT) return 0;
    return Math.max(1, Math.ceil((recent[recent.length - LOGIN_LIMIT] + LOGIN_WINDOW - now) / 1000));
  }

  function taipeiMidnight(date) {
    if (!DATE_ONLY.test(date)) return NaN;
    const utc = new Date(date + 'T00:00:00Z');
    if (!Number.isFinite(utc.getTime()) || utc.toISOString().slice(0, 10) !== date) return NaN;
    return utc.getTime() - 8 * HOUR;
  }

  function timeOf(value) {
    if (Object.prototype.toString.call(value) === '[object Date]') return value.getTime();
    if (typeof value !== 'string') return NaN;
    if (LOCAL_TIME.test(value)) return Date.parse(value.replace(' ', 'T') + '+08:00');
    return ISO_TIME.test(value) ? Date.parse(value) : NaN;
  }

  function isoTime(value) {
    const time = timeOf(value);
    return Number.isFinite(time) ? new Date(time).toISOString() : null;
  }

  function isStale(lastCheck, now) {
    const checked = timeOf(lastCheck);
    return !Number.isFinite(checked) || checked > now || now - checked > HOUR;
  }

  function fold(value) {
    return String(value ?? '').normalize('NFKC').toLowerCase();
  }

  function machineName(value) {
    const machine = fold(value).trim().toUpperCase();
    return /^[A-Z0-9]{1,8}$/.test(machine) ? machine : '';
  }

  function parseFilter(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
    const filter = { lower: -Infinity, upper: Infinity };
    for (const name of Object.keys(input)) {
      const value = input[name];
      if (name === 'ngOnly') {
        if (typeof value !== 'boolean') return null;
      } else if (!FILTER_TEXT.includes(name) || typeof value !== 'string' || Array.from(value).length > 50) {
        return null;
      }
      filter[name] = value;
    }
    if (filter.dateFrom !== undefined) filter.lower = taipeiMidnight(filter.dateFrom);
    if (filter.dateTo !== undefined) filter.upper = taipeiMidnight(filter.dateTo) + DAY;
    if (Number.isNaN(filter.lower) || Number.isNaN(filter.upper) || filter.lower >= filter.upper) return null;
    filter.q = fold(filter.q).trim();
    if (filter.machine) filter.machineCode = machineName(filter.machine);
    return filter;
  }

  function recordId(value) {
    return String(value ?? '').trim();
  }

  function matches(row, filter, time) {
    if (filter.lower !== -Infinity || filter.upper !== Infinity) {
      if (!(time >= filter.lower && time < filter.upper)) return false;
    }
    if (filter.machine && (!filter.machineCode || machineName(row[COL['機台']]) !== filter.machineCode)) {
      return false;
    }
    if (filter.inspector && row[COL['檢查人員']] !== filter.inspector) return false;
    if (filter.category && row[COL['檢驗類別']] !== filter.category) return false;
    if (filter.ngOnly && row[COL['判定']] !== 'NG') return false;
    return !filter.q || fold(row[COL['模號']]).includes(filter.q) || fold(row[COL['品名']]).includes(filter.q);
  }

  function rowObject(row) {
    return Object.fromEntries(HEADERS.map((name, i) => {
      const value = row[i] ?? '';
      const isTimeColumn = name === '伺服器時間' || name === '規格時間戳記' || name === '用戶端時間';
      return [name, isTimeColumn || Object.prototype.toString.call(value) === '[object Date]'
        ? isoTime(value) ?? value : value];
    }));
  }

  function parseCursor(cursor, last) {
    if (typeof cursor !== 'string' || cursor.length > 4096) return null;
    try {
      const [next, anchor, id, ...extra] = JSON.parse(cursor);
      if (extra.length || !Number.isSafeInteger(next) || next < 2 || next > last ||
          !Number.isSafeInteger(anchor) || anchor <= next || typeof id !== 'string' ||
          JSON.stringify([next, anchor, id]) !== cursor) return null;
      return { next, anchor, id };
    } catch {
      return null;
    }
  }

  function cursorFor(next, anchor) {
    return JSON.stringify([next, anchor.row, anchor.id]);
  }

  function scanPage(readBlock, start, filter, limit, previousAnchor) {
    let next = start;
    let scanned = 0;
    let sawOlder = false;
    let anchor = previousAnchor;
    let boundary;
    const rows = [];
    while (next >= 2 && scanned < SCAN_LIMIT) {
      const size = Math.min(BLOCK, next - 1, SCAN_LIMIT - scanned);
      const first = next - size + 1;
      const block = readBlock(first, size);
      scanned += size;
      const checkOlderBlock = sawOlder;
      let allOlder = true;
      let hasOlder = false;
      for (let i = block.length - 1; i >= 0; i--) {
        const row = block[i];
        const id = recordId(row[COL['紀錄ID']]);
        const rowNumber = first + i;
        boundary = { row: rowNumber, id };
        if (!id) continue;
        const time = timeOf(row[COL['伺服器時間']]);
        if (time < filter.lower) hasOlder = true;
        else allOlder = false;
        if (!matches(row, filter, time)) continue;
        if (rows.length === limit) return { rows, nextCursor: cursorFor(anchor.row - 1, anchor) };
        rows.push(rowObject(row));
        anchor = { row: rowNumber, id };
      }
      next = first - 1;
      if (checkOlderBlock && allOlder && hasOlder) return { rows, nextCursor: null };
      sawOlder = sawOlder || hasOlder;
    }
    return { rows, nextCursor: next >= 2 ? cursorFor(next, anchor || boundary) : null };
  }

  return {
    HEADERS, COL, normalizePassword, isStrong, equalsFixed, issueToken, verifyToken,
    recentFailures, retryAfter, isoTime, isStale, machineName, parseFilter, recordId,
    rowObject, parseCursor, scanPage,
  };
})();
