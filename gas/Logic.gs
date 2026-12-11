// 此檔由 scripts/build-gas.mjs 從 shared/logic.js 自動產生，請勿手改。
// 修改請編輯 shared/logic.js，再執行 npm run build:gas。

/*
 * 橡膠成型檢查紀錄表：共用邏輯（純函式，無外部相依）。
 * 瀏覽器：全域 InspectionLogic；Node：module.exports；Apps Script：全域 InspectionLogic。
 * 修改本檔後須執行 npm run build:gas 重新產生 gas/Logic.gs。
 */
(function (root, factory) {
  if (typeof module === 'object' && module && module.exports) {
    module.exports = factory();
  } else {
    root.InspectionLogic = factory();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var CATEGORIES = ['首模', '巡檢'];
  var JUDGMENTS = ['OK', 'NG'];
  var DEFECTS = [
    '針孔拉傷', '製品壓痕', '側邊成型不良', '塞孔', '毛刺過長', '膠屑', '製品剝離',
    '異物', '模具受損', '模髒', '透氣不良', '成型不良', '起泡', '針裂', '厚度不良',
    '撕破', '防爆孔缺損', '首模', '針孔油漬', '壓料', '針孔壓痕'
  ];
  var RECORD_HEADERS = [
    '紀錄ID', '伺服器時間', '機台', '檢查人員', '檢驗類別', '模號', '品名',
    '上模溫度', '下模溫度1', '下模溫度2', '下模溫度3', '厚度最小值', '厚度最大值',
    '厚度下限', '厚度上限', '規格時間戳記',
    '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間',
    '防爆膜最小值', '防爆膜最大值', '防爆膜下限', '防爆膜上限' // 3.7 期：加在最後
  ];
  // 3.7 期以前的舊版標題（21 欄）。setupSheets 欄位延伸與 migrateRecords32 用。
  var LEGACY_RECORD_HEADERS_37 = RECORD_HEADERS.slice(0, 21);
  // 3.7 期：「品名規格」新增的欄（第 7、8 欄）
  var SPEC_NEW_HEADERS = ['防爆膜下限', '防爆膜上限'];
  var SPEC_LEGACY_COLUMNS = 6;
  // 3.1 期以前的舊版標題（18 欄）。只供 migrateRecords32 辨識舊版試算表。
  var LEGACY_RECORD_HEADERS_32 = [
    '紀錄ID', '伺服器時間', '機台', '檢查人員', '檢驗類別', '模號', '品名',
    '上模溫度', '下模溫度', '產品厚度', '厚度下限', '厚度上限', '規格時間戳記',
    '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間'
  ];
  // 欄位索引（0 起算）一律由標題名稱推導，不寫死欄號
  var COL = {
    recordId: RECORD_HEADERS.indexOf('紀錄ID'),
    serverTime: RECORD_HEADERS.indexOf('伺服器時間'),
    machine: RECORD_HEADERS.indexOf('機台'),
    inspector: RECORD_HEADERS.indexOf('檢查人員'),
    category: RECORD_HEADERS.indexOf('檢驗類別'),
    mold: RECORD_HEADERS.indexOf('模號'),
    product: RECORD_HEADERS.indexOf('品名'),
    judgment: RECORD_HEADERS.indexOf('判定')
  };
  // 文字欄（純文字格式）的標題
  var TEXT_COLUMN_NAMES = [
    '紀錄ID', '機台', '檢查人員', '檢驗類別', '模號', '品名', '外觀檢查', '判定',
    '異常內容', '改善處置措施', '用戶端時間'
  ];
  // 文字欄的欄號（1 起算），由標題推導
  function textColumns() {
    return TEXT_COLUMN_NAMES.map(function (n) { return RECORD_HEADERS.indexOf(n) + 1; });
  }
  function sameHeaders(a, b) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  }
  var MAX_TEXT = 500;
  var MAX_MOLD = 50;
  var RECENT_MINUTES = 5;
  var RECENT_MAX_ITEMS = 2;
  var FUTURE_TOLERANCE_MS = 60 * 1000;
  var SPEC_CHANGE_WARN_RATIO = 0.2;
  var SPEC_MAX_UPPER = 50;
  var SPEC_MAX_DECIMALS = 3;
  var MAX_EXISTING_PRODUCT = 60;

  var UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  var ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;
  var NUMBER_RE = /^-?\d+(\.\d+)?$/;
  var MACHINE_RE = /^[A-Z0-9]{1,8}$/;
  var PRODUCT_RE = /^[A-Z0-9][A-Z0-9\-_.\/()]{0,39}$/;

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isDate(v) {
    return Object.prototype.toString.call(v) === '[object Date]';
  }

  // 全形 U+FF01–FF5E 轉半形、全形空白轉半形空白
  function toHalfWidth(s) {
    return s.replace(/[！-～]/g, function (c) {
      return String.fromCharCode(c.charCodeAt(0) - 0xFEE0);
    }).replace(/　/g, ' ');
  }

  function normalizeText(s) {
    if (typeof s !== 'string') return '';
    return toHalfWidth(s).trim().toUpperCase();
  }

  function normalizeMachine(s) {
    var t = normalizeText(s);
    return MACHINE_RE.test(t) ? t : null;
  }

  function parseNumber(s) {
    if (typeof s === 'number') return isFinite(s) ? s : null;
    if (typeof s !== 'string') return null;
    var t = toHalfWidth(s).trim();
    if (!NUMBER_RE.test(t)) return null;
    var n = Number(t);
    return isFinite(n) ? n : null;
  }

  // zh-TW 字串，例如「2026/12/4 下午 1:54:05」「2026/12/04 09:05:00」，視為 Asia/Taipei（UTC+8）。
  // 其他格式（例如 ISO 8601）交給 Date.parse。
  var ZH_TIME = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})(?:\s|T)+(?:(上午|下午)\s*)?(\d{1,2}):(\d{2})(?::(\d{2}))?$/;
  function parseTaipeiString(v) {
    var t = toHalfWidth(v).trim();
    var m = ZH_TIME.exec(t);
    if (!m) return Date.parse(v.trim());
    var y = +m[1], mo = +m[2], d = +m[3], h = +m[5], mi = +m[6], sec = m[7] ? +m[7] : 0;
    if (m[4]) {
      if (h < 1 || h > 12) return NaN;
      h = h % 12 + (m[4] === '下午' ? 12 : 0);
    }
    if (h > 23 || mi > 59 || sec > 59 || mo < 1 || mo > 12 || d < 1) return NaN;
    var ms = Date.UTC(y, mo - 1, d, h, mi, sec) - 8 * 3600 * 1000;
    var back = new Date(ms + 8 * 3600 * 1000);
    if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return NaN;
    return ms;
  }

  // 回傳毫秒數；無法解析回傳 null
  function parseTimestamp(v) {
    var ms;
    if (isDate(v)) ms = v.getTime();
    else if (typeof v === 'string' && v.trim() !== '') ms = parseTaipeiString(v);
    else return null;
    return isFinite(ms) ? ms : null;
  }

  var STATUS_DISABLED = '停用';
  var STATUS_MERGED = '已併入';
  var STATUS_CORRECTED = '更正'; // 變更紀錄裡「更正」那一筆的狀態字（不寫進試算表）
  var SAME_MS_TOLERANCE = 1000; // 比對同一次更正的時間（試算表時間欄可能有毫秒誤差）
  var SPEC_HISTORY_MAX = 20;
  // 樂觀鎖的 baseTimestamp 必須帶時區（Z 或 ±HH:MM），且與目前最新一列的時間（毫秒）嚴格相等
  var ISO_WITH_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

  function cellStr(v) {
    return typeof v === 'string' ? v : (v == null ? '' : String(v));
  }

  function isBlankCell(v) {
    return v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  }

  function decimalsOkN(n) {
    return Math.round(n * Math.pow(10, 3)) / Math.pow(10, 3) === n;
  }

  // 3.7 期：防爆膜上下限兩個儲存格 → { membrane: {lower, upper} | null, invalid: bool }
  // 兩格都空白＝沒有；兩格都是數字且 0 < 下限 < 上限（不設上限，3.7.1 期）、小數 ≤ 3 位＝有效；其他＝無效（membrane null）
  function parseMembraneCells(a, b) {
    if (isBlankCell(a) && isBlankCell(b)) return { membrane: null, invalid: false };
    var lo = parseNumber(a);
    var up = parseNumber(b);
    if (lo === null || up === null || !(lo > 0) || !(lo < up) ||!decimalsOkN(lo) || !decimalsOkN(up)) {
      return { membrane: null, invalid: true };
    }
    return { membrane: { lower: lo, upper: up }, invalid: false };
  }

  function membraneEqual(a, b) {
    var x = a || null;
    var y = b || null;
    if (x === null || y === null) return x === y;
    return x.lower === y.lower && x.upper === y.upper;
  }

  // 解析規格分頁的一列；不合格回 { skip: 原因 }。status 為第 6 欄去頭尾空白後的原文
  // 第 7、8 欄（3.7 期）為防爆膜下限、上限：壞掉的值不略過整列，只標 membraneInvalid
  function parseSpecRow(r, idx) {
    r = r || [];
    var key = normalizeText(cellStr(r[1]));
    if (key === '') return { skip: '品名空白' };
    var lower = parseNumber(r[2]);
    var upper = parseNumber(r[3]);
    if (lower === null || upper === null) return { skip: '上下限不是數字' };
    var ms = parseTimestamp(r[0]);
    if (ms === null) return { skip: '時間戳記無法解析' };
    var status = cellStr(r[5]).trim();
    var mem = parseMembraneCells(r[6], r[7]);
    return {
      key: key, lower: lower, upper: upper, ms: ms, idx: idx,
      membrane: mem.membrane, membraneInvalid: mem.invalid, membraneRaw: [r[6], r[7]],
      registrant: cellStr(r[4]).trim(),
      status: status,
      disabled: status === STATUS_DISABLED,
      merged: status === STATUS_MERGED
    };
  }

  function specFromParsed(p) {
    var out = {
      product: p.key,
      lower: p.lower,
      upper: p.upper,
      timestamp: new Date(p.ms).toISOString(),
      invalid: p.lower >= p.upper,
      disabled: p.disabled,
      registrant: p.registrant,
      membrane: p.membrane || null
    };
    if (p.membraneInvalid === true) { out.membraneInvalid = true; out.membraneRaw = p.membraneRaw; }
    if (p.merged) out.merged = true; // 3.6 期：已併入（更正品名後的錯誤品名）
    return out;
  }

  /**
   * rows: 規格 Sheet 資料列（不含標題列）[時間戳記, 品名, 下限, 上限, 登錄人員, 狀態, 防爆膜下限, 防爆膜上限]
   * skipped 的 row 為 Sheet 列號（資料第 1 列 = 第 2 列）。
   * 狀態（第 6 欄）為「停用」→ disabled: true；空白或其他值 → 使用中。
   */
  function latestSpecs(rows) {
    var specs = {};
    var best = {}; // key -> {ms, idx}
    var skipped = [];
    (rows || []).forEach(function (r, idx) {
      var p = parseSpecRow(r, idx);
      if (p.skip) {
        skipped.push({ row: idx + 2, reason: p.skip });
        return;
      }
      if (hasOwn(best, p.key) && p.ms < best[p.key].ms) return; // 相同時間取較後列
      best[p.key] = { ms: p.ms, idx: idx };
      specs[p.key] = specFromParsed(p);
    });
    return { specs: specs, skipped: skipped };
  }

  /**
   * 管理畫面用的完整清單（含停用）與變更紀錄。回傳陣列，依品名自然排序：
   * [{ product, lower, upper, timestamp, registrant, disabled, invalid, history: [{ timestamp, lower, upper, registrant, status }] }]
   * history 由新到舊（同時間較後列在前），每品名最多 SPEC_HISTORY_MAX 筆；最新一列與 latestSpecs 的結果一致。
   * 3.6 期：corrections（「品名更正紀錄」資料列）有給時，已更正（別名）與已併入的品名不列出；
   * 正確品名的 history 併入舊名的歷史（history 項目帶 origin：原品名）並加一筆 status「更正」；
   * 更正之後舊名又出現新列（例如舊表單寫入）→ 正確品名的 alerts 有警示文字。
   */
  function specCatalog(rows, corrections) {
    var table = buildAliasTable(corrections || []);
    var groups = {};
    (rows || []).forEach(function (r, idx) {
      var p = parseSpecRow(r, idx);
      if (p.skip) return;
      if (!hasOwn(groups, p.key)) groups[p.key] = [];
      groups[p.key].push(p);
    });
    function ownerOf(key) { return hasOwn(table.map, key) ? table.map[key].targetKey : key; }
    var extra = {}; // 正確品名 key -> 併入的舊名歷史與更正紀錄
    var alerts = {};
    function addExtra(key, entry) { if (!hasOwn(extra, key)) extra[key] = []; extra[key].push(entry); }
    Object.keys(table.map).forEach(function (wk) {
      var e = table.map[wk];
      var owner = e.targetKey;
      (groups[wk] || []).forEach(function (p) {
        if (p.merged) return;
        if (e.ms !== null && p.ms > e.ms) {
          if (!hasOwn(alerts, owner)) alerts[owner] = [];
          var msg = '舊品名 ' + e.from + ' 在更正後又出現新的規格列（可能來自舊表單），已忽略';
          if (alerts[owner].indexOf(msg) < 0) alerts[owner].push(msg);
          return;
        }
        addExtra(owner, { ms: p.ms, idx: p.idx, lower: p.lower, upper: p.upper, membrane: p.membrane, registrant: p.registrant, status: p.status, origin: e.from });
      });
    });
    table.list.forEach(function (c) {
      var owner = ownerOf(c.targetKey);
      if (c.ms === null) return;
      var w = c.wrongSpec || { lower: NaN, upper: NaN };
      addExtra(owner, {
        ms: c.ms, idx: 1e9 + c.idx, lower: w.lower, upper: w.upper, membrane: w.membrane || null, registrant: c.registrant, status: STATUS_CORRECTED,
        origin: c.wrongKey, mode: c.mode, count: c.count, correction: true
      });
    });
    var keys = Object.keys(groups).filter(function (k) { return !hasOwn(table.map, k) && !hasOwn(table.broken, k); });
    var out = [];
    keys.forEach(function (key) {
      var list = groups[key].sort(function (a, b) { return a.ms !== b.ms ? b.ms - a.ms : b.idx - a.idx; });
      var item = specFromParsed(list[0]);
      if (item.merged === true) return; // 已併入但沒有更正紀錄（資料不全）：不列出
      var hist = list.filter(function (p) {
        // 改名時追加在正確品名的那一列，由「更正」那一筆取代
        return !table.list.some(function (c) {
          return c.mode === MODE_RENAME && c.targetKey === key && c.ms !== null && Math.abs(p.ms - c.ms) <= SAME_MS_TOLERANCE && !p.merged;
        });
      }).map(function (p) { return { ms: p.ms, idx: p.idx, lower: p.lower, upper: p.upper, membrane: p.membrane, registrant: p.registrant, status: p.status }; });
      hist = hist.concat(extra[key] || []).sort(function (a, b) { return a.ms !== b.ms ? b.ms - a.ms : b.idx - a.idx; });
      item.history = hist.slice(0, SPEC_HISTORY_MAX).map(function (h) {
        var o = {
          timestamp: new Date(h.ms).toISOString(),
          lower: h.lower,
          upper: h.upper,
          membrane: h.membrane || null,
          registrant: h.registrant,
          status: h.status
        };
        if (h.origin !== undefined) o.origin = h.origin;
        if (h.correction === true) { o.mode = h.mode; o.count = h.count; }
        return o;
      });
      if (hasOwn(alerts, key)) item.alerts = alerts[key];
      out.push(item);
    });
    return out.sort(function (a, b) { return naturalCompare(a.product, b.product); });
  }

  // 控制字元（C0/C1）、零寬字元、雙向控制字元。allowNewline 時允許 \n 與 \r。
  function hasBadChars(s, allowNewline) {
    var re = allowNewline
      ? /[\u0000-\u0009\u000B\u000C\u000E-\u001F\u007F-\u009F\u200B-\u200D\uFEFF\u202A-\u202E\u2066-\u2069]/
      : /[\u0000-\u001F\u007F-\u009F\u200B-\u200D\uFEFF\u202A-\u202E\u2066-\u2069]/;
    return re.test(s);
  }

  var MIN_GT_MAX_MESSAGE = '最小值不能大於最大值';
  var NEW_MEASURE_KEYS = ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax'];

  function decimalsOk(n) {
    return Math.round(n * Math.pow(10, SPEC_MAX_DECIMALS)) / Math.pow(10, SPEC_MAX_DECIMALS) === n;
  }

  // 單一厚度值（最小值或最大值）：必填、數字、> 0、≤ SPEC_MAX_UPPER、小數位數。通過回數字，否則記錯誤並回 null。
  function checkThickness(raw, field, label, err) {
    var n = parseNumber(raw);
    if (n === null) { err(field, label + '必須為數字'); return null; }
    if (!(n > 0)) { err(field, label + '必須大於 0'); return null; }
    if (n > SPEC_MAX_UPPER) { err(field, '厚度不得超過 ' + SPEC_MAX_UPPER + ' mm，請確認小數點'); return null; }
    if (!decimalsOk(n)) { err(field, label + '最多 ' + SPEC_MAX_DECIMALS + ' 位小數'); return null; }
    return n;
  }

  // 防爆膜量測值（最小值或最大值）：數字、> 0、小數位數（不設上限，3.7.1 期）。通過回數字，否則記錯誤並回 null。
  function checkMembraneValue(raw, field, label, err) {
    var n = parseNumber(raw);
    if (n === null) { err(field, label + '必須為數字'); return null; }
    if (!(n > 0)) { err(field, label + '必須大於 0'); return null; }
    if (!decimalsOk(n)) { err(field, label + '最多 ' + SPEC_MAX_DECIMALS + ' 位小數'); return null; }
    return n;
  }

  function validateSubmission(input, ctx) {
    var errors = [];
    var value = {};
    function err(field, message) { errors.push({ field: field, message: message }); }
    ctx = ctx || {};
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, errors: [{ field: '', message: '資料格式錯誤' }], value: null };
    }

    // 紀錄ID
    if (typeof input.recordId === 'string' && UUID_V4.test(input.recordId)) {
      value.recordId = input.recordId.toLowerCase();
    } else {
      err('recordId', '紀錄ID 格式錯誤');
    }

    // 機台號碼
    var machine = normalizeMachine(input.machine);
    if (machine !== null && ctx.machines && ctx.machines.has(machine)) {
      value.machine = machine;
    } else {
      err('machine', '機台號碼無效或不在機台清單');
    }

    // 檢查人員
    // 3.3 期：佇列補送（fromQueue 必須是布林 true）時，已停用但存在於「人員」分頁的人也放行
    if (typeof input.inspector === 'string' && ctx.inspectors && ctx.inspectors.has(input.inspector)) {
      value.inspector = input.inspector;
    } else if (typeof input.inspector === 'string' && input.fromQueue === true &&
        ctx.allInspectors && ctx.allInspectors.has(input.inspector)) {
      value.inspector = input.inspector;
    } else {
      err('inspector', '檢查人員不在啟用名單');
    }

    // 檢驗類別
    if (CATEGORIES.indexOf(input.category) >= 0) {
      value.category = input.category;
    } else {
      err('category', '檢驗類別必須為首模或巡檢');
    }

    // 品名
    var retryLater = false;
    var membraneRequired = false;
    var membraneProduct = '';
    var product = normalizeText(input.product);
    var al = aliasOf(ctx.aliases, product);
    if (al.state === 'broken') {
      err('product', '品名更正紀錄異常，請通知管理者');
    } else if (al.state === 'alias') {
      // 3.6 期：品名已更正。即時送出拒絕並回正確品名；佇列補送（fromQueue 必須是布林 true）換成正確品名照收，
      // 規格快照用錯誤品名當時（更正紀錄存的）上下限與時間戳記
      var tk = al.entry.targetKey;
      if (input.fromQueue !== true) {
        errors.push({ field: 'product', message: '品名已更正為 ' + al.entry.target + '，請重新確認', correctedTo: al.entry.target });
      } else if (ctx.specs && hasOwn(ctx.specs, tk) && ctx.specs[tk].merged !== true) {
        value.product = tk;
        if (al.entry.wrongSpec) value.specOverride = al.entry.wrongSpec;
      } else if (ctx.specs && hasOwn(ctx.specs, tk)) {
        err('product', '品名不在規格清單');
      } else {
        retryLater = true; // 更正進行中、正確品名的規格列還沒追加：可重試，不是拒絕
      }
    } else if (product !== '' && ctx.specs && hasOwn(ctx.specs, product)) {
      // 3.4 期：已停用的品名，即時送出拒絕；佇列補送（fromQueue 必須是布林 true）照收，規格快照用停用列帶的上下限
      if (ctx.specs[product].merged === true) {
        err('product', '品名已併入其他品名，請重新選擇');
      } else if (ctx.specs[product].disabled === true && input.fromQueue !== true) {
        err('product', '品名已停用，請重新選擇');
      } else {
        value.product = product;
      }
    } else {
      err('product', '品名不在規格清單');
    }

    // 模號
    var mold = normalizeText(input.mold);
    if (typeof input.mold === 'string' && hasBadChars(input.mold, false)) {
      err('mold', '模號含不允許的控制或不可見字元');
    } else if (mold === '') {
      err('mold', '模號必填');
    } else if (mold.length > MAX_MOLD) {
      err('mold', '模號長度不得超過 ' + MAX_MOLD + ' 字');
    } else {
      value.mold = mold;
    }

    // 溫度
    var tu = parseNumber(input.tempUpper);
    if (tu === null) err('tempUpper', '上模溫度必須為數字'); else value.tempUpper = tu;

    // 舊格式（3.2 期以前、存在手機裡尚未送出的紀錄）：5 個新欄位的鍵都不存在，且有 tempLower 或 thickness。
    // 舊格式：tempLower → 下模溫度1、thickness → 厚度最小值，其餘留空（不捏造數值）。
    var legacy = NEW_MEASURE_KEYS.every(function (k) { return !hasOwn(input, k); }) &&
      (hasOwn(input, 'tempLower') || hasOwn(input, 'thickness'));
    if (legacy) {
      var tl = parseNumber(input.tempLower);
      if (tl === null) err('tempLower', '下模溫度必須為數字'); else value.tempLower1 = tl;
      var th = parseNumber(input.thickness);
      if (th === null) err('thickness', '產品厚度必須為數字');
      else if (!(th > 0)) err('thickness', '產品厚度必須大於 0');
      else value.thicknessMin = th;
    } else {
      [['tempLower1', '下模溫度1'], ['tempLower2', '下模溫度2'], ['tempLower3', '下模溫度3']].forEach(function (p) {
        var t = parseNumber(input[p[0]]);
        if (t === null) err(p[0], p[1] + '必須為數字'); else value[p[0]] = t;
      });
      var thMin = checkThickness(input.thicknessMin, 'thicknessMin', '厚度最小值', err);
      var thMax = checkThickness(input.thicknessMax, 'thicknessMax', '厚度最大值', err);
      if (thMin !== null && thMax !== null) {
        if (thMin > thMax) err('thicknessMax', MIN_GT_MAX_MESSAGE);
        else { value.thicknessMin = thMin; value.thicknessMax = thMax; }
      }
    }

    // 3.7 期：防爆膜厚度（選填規格）。必填判斷以後端當下、最終品名的規格為準
    var memHasKeys = hasOwn(input, 'membraneMin') || hasOwn(input, 'membraneMax');
    var memMinBlank = isBlankCell(input.membraneMin);
    var memMaxBlank = isBlankCell(input.membraneMax);
    var memSpec = typeof value.product === 'string' && ctx.specs && hasOwn(ctx.specs, value.product) ? ctx.specs[value.product].membrane : null;
    if (memMinBlank && memMaxBlank) {
      if (memSpec && memHasKeys && input.fromQueue !== true) {
        membraneRequired = true;
        membraneProduct = value.product;
        err('membraneMin', '這個品名有防爆膜厚度規格，請填防爆膜最小值與最大值');
      }
    } else {
      var mMin = null;
      var mMax = null;
      if (memMinBlank) err('membraneMin', '防爆膜最小值也要填');
      else mMin = checkMembraneValue(input.membraneMin, 'membraneMin', '防爆膜最小值', err);
      if (memMaxBlank) err('membraneMax', '防爆膜最大值也要填');
      else mMax = checkMembraneValue(input.membraneMax, 'membraneMax', '防爆膜最大值', err);
      // 只填一格是一般欄位錯誤（標在空的那格），不帶 membraneRequired（只有兩格都空才算「被加上防爆膜規格」）
      if (mMin !== null && mMax !== null) {
        if (mMin > mMax) err('membraneMax', MIN_GT_MAX_MESSAGE);
        else { value.membraneMin = mMin; value.membraneMax = mMax; }
      }
    }

    // 外觀檢查
    var defects = input.defects == null ? [] : input.defects;
    if (!Array.isArray(defects)) {
      err('defects', '外觀檢查格式錯誤');
    } else {
      var seen = {};
      var bad = false;
      defects.forEach(function (d) {
        if (typeof d !== 'string' || DEFECTS.indexOf(d) < 0) {
          err('defects', '外觀檢查含不存在的項目');
          bad = true;
        } else if (hasOwn(seen, d)) {
          err('defects', '外觀檢查項目重複：' + d);
          bad = true;
        }
        if (typeof d === 'string') seen[d] = true;
      });
      if (!bad) {
        value.defects = DEFECTS.filter(function (d) { return hasOwn(seen, d); });
      }
    }

    // 判定
    if (JUDGMENTS.indexOf(input.judgment) >= 0) {
      value.judgment = input.judgment;
    } else {
      err('judgment', '判定必須為 OK 或 NG');
    }

    // 選填文字
    [['abnormal', '異常內容'], ['measure', '改善／處置措施']].forEach(function (p) {
      var v = input[p[0]];
      if (v == null) { value[p[0]] = ''; return; }
      if (typeof v !== 'string') { err(p[0], p[1] + '必須為文字'); return; }
      if (hasBadChars(v, true)) { err(p[0], p[1] + '含不允許的控制或不可見字元'); return; }
      v = v.trim();
      if (v.length > MAX_TEXT) err(p[0], p[1] + '長度不得超過 ' + MAX_TEXT + ' 字');
      else value[p[0]] = v;
    });

    // 用戶端時間
    if (typeof input.clientTime === 'string' && ISO_8601.test(input.clientTime) &&
        isFinite(Date.parse(input.clientTime))) {
      value.clientTime = input.clientTime;
    } else {
      err('clientTime', '用戶端時間格式錯誤');
    }

    if (!retryLater && errors.length === 0 && typeof value.product !== 'string') err('product', '品名無效'); // 不靠例外兜底
    var good = errors.length === 0 && !retryLater;
    var res = { ok: good, errors: errors, value: good ? value : null, retry: retryLater && errors.length === 0 };
    if (membraneRequired && !good) { res.membraneRequired = true; res.membraneProduct = membraneProduct; }
    return res;
  }

  // 防公式注入：字串以 = + - @ 開頭時前面加 '
  function escapeCell(v) {
    if (typeof v === 'string' && /^[=+\-@]/.test(v)) return "'" + v;
    return v;
  }

  // 規格時間戳記存成 Date；無法解析時保留原值
  function specTime(ts) {
    if (isDate(ts)) return ts;
    var ms = parseTimestamp(ts);
    return ms === null ? ts : new Date(ms);
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  // ISO 8601 → 台灣時間文字 YYYY-MM-DD HH:mm:ss（加 8 小時後以 UTC 欄位格式化，不依賴執行環境時區）。
  // 無法解析時回原字串。
  function clientTimeText(iso) {
    var ms = typeof iso === 'string' ? Date.parse(iso) : NaN;
    if (!isFinite(ms)) return iso;
    var d = new Date(ms + 8 * 3600 * 1000);
    return d.getUTCFullYear() + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate()) + ' ' +
      pad2(d.getUTCHours()) + ':' + pad2(d.getUTCMinutes()) + ':' + pad2(d.getUTCSeconds());
  }

  // 相對舊值變動是否超過 20%（嚴格大於；容許浮點誤差）
  function ratioExceeds(oldV, newV) {
    if (typeof oldV !== 'number' || typeof newV !== 'number' || !isFinite(oldV) || !isFinite(newV)) return false;
    if (oldV === 0) return newV !== 0;
    return Math.abs(newV - oldV) / Math.abs(oldV) > SPEC_CHANGE_WARN_RATIO + 1e-9;
  }

  // 上下限任一相對舊規格變動超過 20%
  function specChangeExceeds(existing, lower, upper) {
    if (!existing || typeof existing !== 'object') return false;
    return ratioExceeds(existing.lower, lower) || ratioExceeds(existing.upper, upper);
  }

  // 上下限驗證（新增與管理共用）。回 { lower, upper, lowerOk, upperOk, ok }；錯誤經 err(field, message) 回報
  function checkSpecLimits(input, err) {
    var lower = parseNumber(input.lower);
    var upper = parseNumber(input.upper);
    var lowerOk = false;
    var upperOk = false;
    if (lower === null) err('lower', '厚度下限必須為數字');
    else if (!(lower > 0)) err('lower', '厚度下限必須大於 0');
    else if (!decimalsOk(lower)) err('lower', '厚度下限最多 ' + SPEC_MAX_DECIMALS + ' 位小數');
    else lowerOk = true;
    if (upper === null) err('upper', '厚度上限必須為數字');
    else if (!(upper > 0)) err('upper', '厚度上限必須大於 0');
    else if (upper > SPEC_MAX_UPPER) err('upper', '厚度上限不得超過 ' + SPEC_MAX_UPPER);
    else if (!decimalsOk(upper)) err('upper', '厚度上限最多 ' + SPEC_MAX_DECIMALS + ' 位小數');
    else upperOk = true;
    var ok = lowerOk && upperOk;
    if (ok && !(lower < upper)) {
      err('lower', '下限必須小於上限');
      err('upper', '下限必須小於上限');
      ok = false;
    }
    return { lower: lower, upper: upper, lowerOk: lowerOk, upperOk: upperOk, ok: ok };
  }

  // 防爆膜規格輸入（membraneLower、membraneUpper）的驗證。existing：目前的規格（可為 null）。
  // 回 { ok, membrane: {lower, upper} | null, absent }。兩個鍵都沒有（舊版網頁）→ absent，沿用 existing 的防爆膜
  function checkSpecMembrane(input, existing, err) {
    var present = hasOwn(input, 'membraneLower') || hasOwn(input, 'membraneUpper');
    // 缺鍵＝保留：連有誤的原始儲存格值（existing.membraneRaw）也原樣保留，不清掉
    if (!present) return { ok: true, membrane: existing && existing.membrane ? existing.membrane : null, absent: true, raw: existing && existing.membraneInvalid === true ? existing.membraneRaw : null };
    var loBlank = isBlankCell(input.membraneLower);
    var upBlank = isBlankCell(input.membraneUpper);
    if (loBlank && upBlank) return { ok: true, membrane: null, absent: false };
    var lo = null;
    var up = null;
    var okLo = false;
    var okUp = false;
    function one(raw, field, label) {
      var n = parseNumber(raw);
      if (n === null) { err(field, label + '必須為數字'); return null; }
      if (!(n > 0)) { err(field, label + '必須大於 0'); return null; }
      if (!decimalsOk(n)) { err(field, label + '最多 ' + SPEC_MAX_DECIMALS + ' 位小數'); return null; }
      return n;
    }
    if (loBlank) err('membraneLower', '防爆膜下限也要填；沒有防爆膜就兩格都清空');
    else { lo = one(input.membraneLower, 'membraneLower', '防爆膜下限'); okLo = lo !== null; }
    if (upBlank) err('membraneUpper', '防爆膜上限也要填；沒有防爆膜就兩格都清空');
    else { up = one(input.membraneUpper, 'membraneUpper', '防爆膜上限'); okUp = up !== null; }
    if (okLo && okUp) {
      if (!(lo < up)) {
        err('membraneLower', '防爆膜下限必須小於上限');
        err('membraneUpper', '防爆膜下限必須小於上限');
        return { ok: false, membrane: null, absent: false };
      }
      return { ok: true, membrane: { lower: lo, upper: up }, absent: false };
    }
    return { ok: false, membrane: null, absent: false };
  }

  // 防爆膜規格的 20% 警告。有→有：任一值變動超過 20%；有→沒有：提醒不再要求；沒有→有：不警告
  function pushMembraneWarnings(warnings, existing, newMembrane) {
    var old = existing && existing.membrane ? existing.membrane : null;
    if (old && newMembrane) {
      if (ratioExceeds(old.lower, newMembrane.lower) || ratioExceeds(old.upper, newMembrane.upper)) warnings.push('防爆膜規格變動超過 20%');
    } else if (old && !newMembrane) {
      warnings.push('移除後，填這個品名不再要求防爆膜');
    }
  }

  /**
   * 新增／更新品名規格的驗證。ctx：{ inspectors: Set, specs: {正規化品名: spec} }。
   * 回傳 { ok, errors, value, existing, warnings }；existing 為已存在品名的最新規格（沒有則 null）。
   */
  function validateSpecAdd(input, ctx) {
    var errors = [];
    var value = {};
    function err(field, message) { errors.push({ field: field, message: message }); }
    ctx = ctx || {};
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, errors: [{ field: '', message: '資料格式錯誤' }], value: null, existing: null, warnings: [] };
    }
    var specs = ctx.specs || {};

    if (typeof input.requestId === 'string' && UUID_V4.test(input.requestId)) {
      value.requestId = input.requestId.toLowerCase();
    } else {
      err('requestId', '要求ID 格式錯誤');
    }

    // 品名
    var product = normalizeText(input.product);
    var addAlias = aliasOf(ctx.aliases, product);
    var retired = addAlias.state !== 'none' || (product !== '' && hasOwn(specs, product) && specs[product].merged === true);
    var exists = !retired && product !== '' && hasOwn(specs, product);
    var existing = null;
    if (exists) {
      var sp = specs[product];
      existing = {
        product: sp.product, lower: sp.lower, upper: sp.upper, timestamp: sp.timestamp, disabled: sp.disabled === true,
        membrane: sp.membrane || null
      };
      if (sp.membraneInvalid === true) { existing.membraneInvalid = true; existing.membraneRaw = sp.membraneRaw; }
    }
    if (retired) {
      // 3.6 期：已更正（或已併入）的品名不能再新增
      if (addAlias.state === 'alias') errors.push({ field: 'product', message: '此品名已更正為 ' + addAlias.entry.target, correctedTo: addAlias.entry.target });
      else err('product', addAlias.state === 'broken' ? '品名更正紀錄異常，請通知管理者' : '此品名已併入其他品名');
    } else if (exists) {
      // 既有品名（可能是中文或含空白的舊品名）：不套 PRODUCT_RE
      if (hasBadChars(product, false)) err('product', '品名含不允許的控制或不可見字元');
      else if (product.length > MAX_EXISTING_PRODUCT) err('product', '品名長度不得超過 ' + MAX_EXISTING_PRODUCT + ' 字');
      else value.product = product;
    } else if (PRODUCT_RE.test(product)) {
      value.product = product;
    } else {
      err('product', '品名只能用英數字與 - _ . / ( )，最多 40 字');
    }

    // 上下限
    var lim = checkSpecLimits(input, err);
    if (lim.ok) {
      value.lower = lim.lower;
      value.upper = lim.upper;
    }
    var lowerOk = lim.lowerOk;
    var upperOk = lim.upperOk;
    var lower = lim.lower;
    var upper = lim.upper;

    // 防爆膜規格（3.7 期）。請求完全沒有兩個鍵（舊版網頁）：新品名＝沒有；既有品名＝保留目前的
    var mem = checkSpecMembrane(input, existing, err);
    if (mem.ok) { value.membrane = mem.membrane; if (mem.raw) value.membraneRaw = mem.raw; }

    // 登錄人員
    if (typeof input.registrant === 'string' && ctx.inspectors && ctx.inspectors.has(input.registrant)) {
      value.registrant = input.registrant;
    } else {
      err('registrant', '登錄人員不在啟用名單');
    }

    // 已存在品名需確認
    if (exists && input.confirmUpdate !== true) {
      err('confirmUpdate', existing.disabled ? '品名曾停用，請確認重新啟用' : '品名已存在，請確認更新規格');
    }

    var warnings = [];
    if (exists && lowerOk && upperOk && specChangeExceeds(existing, lower, upper)) {
      warnings.push('厚度規格變動超過 20%');
    }
    if (exists && mem.ok) pushMembraneWarnings(warnings, existing, mem.membrane);
    if (errors.length === 0) {
      value.updated = exists;
      value.reenabled = exists && existing.disabled === true;
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      value: errors.length === 0 ? value : null,
      existing: existing,
      warnings: warnings
    };
  }

  // 「品名規格」分頁的一列：[伺服器時間, 品名, 下限, 上限, 登錄人員, 狀態, 防爆膜下限, 防爆膜上限]（value.membrane 為 {lower, upper} 或空）。使用中的列狀態留空；停用列狀態為「停用」；更正品名後的錯誤品名為「已併入」
  function buildSpecRow(value, serverTime, status) {
    var st = status === STATUS_DISABLED ? STATUS_DISABLED : (status === STATUS_MERGED ? STATUS_MERGED : '');
    var m = value.membrane || null;
    var raw = !m && Array.isArray(value.membraneRaw) ? value.membraneRaw : null; // 有誤的原始儲存格值，原樣寫回
    var row = [serverTime, value.product, value.lower, value.upper, value.registrant, st].map(escapeCell);
    row.push(m ? m.lower : (raw ? escapeCell(blank(raw[0])) : ''), m ? m.upper : (raw ? escapeCell(blank(raw[1])) : ''));
    return row;
  }

  var SPEC_OPS = ['update', 'disable', 'enable'];

  /**
   * 品名規格管理（修改、停用、重新啟用）的驗證。ctx：{ inspectors: Set, specs: {正規化品名: spec（含 disabled）} }。
   * 回傳 { ok, errors, value, current, warnings }；current 為目前最新規格（品名不存在為 null）。
   * 閘門各自獨立：requestId／op／品名存在／登錄人員／樂觀鎖（stale）／目前狀態／上下限／無變更。
   * 樂觀鎖不過時只回 stale（不再檢查狀態與上下限，前端會重新讀取後再來）。
   */
  function validateSpecAction(input, ctx) {
    var errors = [];
    var value = {};
    function err(field, message) { errors.push({ field: field, message: message }); }
    ctx = ctx || {};
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, errors: [{ field: '', message: '資料格式錯誤' }], value: null, current: null, warnings: [] };
    }
    var specs = ctx.specs || {};

    if (typeof input.requestId === 'string' && UUID_V4.test(input.requestId)) {
      value.requestId = input.requestId.toLowerCase();
    } else {
      err('requestId', '要求ID 格式錯誤');
    }

    var op = typeof input.op === 'string' && SPEC_OPS.indexOf(input.op) >= 0 ? input.op : null;
    if (op === null) err('op', '操作類型無效');
    else value.op = op;

    if (typeof input.registrant === 'string' && ctx.inspectors && ctx.inspectors.has(input.registrant)) {
      value.registrant = input.registrant;
    } else {
      err('registrant', '登錄人員不在啟用名單');
    }

    var product = normalizeText(input.product);
    var current = null;
    var actAlias = aliasOf(ctx.aliases, product);
    if (actAlias.state === 'alias') {
      // 3.6 期：已更正的品名不能修改、停用、重新啟用
      errors.push({ field: 'product', message: '此品名已更正為 ' + actAlias.entry.target, correctedTo: actAlias.entry.target });
    } else if (actAlias.state === 'broken') {
      err('product', '品名更正紀錄異常，請通知管理者');
    } else if (product !== '' && hasOwn(specs, product) && specs[product].merged === true) {
      err('product', '此品名已併入其他品名');
    } else if (product !== '' && hasOwn(specs, product)) {
      var sp = specs[product];
      current = {
        product: sp.product, lower: sp.lower, upper: sp.upper, timestamp: sp.timestamp,
        disabled: sp.disabled === true, registrant: sp.registrant || '', invalid: sp.invalid === true,
        membrane: sp.membrane || null
      };
      if (sp.membraneInvalid === true) { current.membraneInvalid = true; current.membraneRaw = sp.membraneRaw; }
      value.product = product;
    } else {
      err('product', '品名不存在');
    }

    var warnings = [];
    if (current !== null) {
      var baseMs = typeof input.baseTimestamp === 'string' && ISO_WITH_TZ.test(input.baseTimestamp) ? Date.parse(input.baseTimestamp) : NaN;
      var curMs = Date.parse(current.timestamp);
      if (!isFinite(baseMs)) {
        err('baseTimestamp', '缺少規格時間戳記，請重新讀取');
      } else if (baseMs !== curMs) {
        err('stale', '規格已被更新，請重新確認');
      } else if (op !== null) {
        value.baseTimestamp = current.timestamp;
        var wantDisabled = op === 'enable';
        if (current.disabled !== wantDisabled) {
          err('state', op === 'enable' ? '這個品名目前是使用中，不需要重新啟用' : (op === 'disable' ? '這個品名已經停用' : '這個品名已停用，請先重新啟用'));
        } else if (op === 'disable') {
          value.lower = current.lower;
          value.upper = current.upper;
          value.membrane = current.membrane;
          if (current.membraneInvalid === true) value.membraneRaw = current.membraneRaw; // 停用列原樣保留有誤的原始值
        } else {
          var lim = checkSpecLimits(input, err);
          var mem = checkSpecMembrane(input, current, err);
          if (lim.ok && mem.ok) {
            value.lower = lim.lower;
            value.upper = lim.upper;
            value.membrane = mem.membrane;
            if (mem.raw) value.membraneRaw = mem.raw;
            // 防爆膜壞掉（membraneInvalid）時，明確清空（兩格空白）算一項變更；舊版網頁（缺鍵）不算
            var memSame = membraneEqual(current.membrane, mem.membrane) && (mem.absent || current.membraneInvalid !== true);
            if (op === 'update' && lim.lower === current.lower && lim.upper === current.upper && memSame) {
              err('unchanged', '規格沒有變更');
            }
            if (op === 'update' && specChangeExceeds(current, lim.lower, lim.upper)) {
              warnings.push('厚度規格變動超過 20%');
            }
            if (op === 'update') pushMembraneWarnings(warnings, current, mem.membrane);
          }
        }
      }
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      value: errors.length === 0 ? value : null,
      current: current,
      warnings: warnings
    };
  }

  function blank(v) { return v === undefined || v === null ? '' : v; }

  function buildRecordRow(value, spec, serverTime) {
    if (value.specOverride) spec = value.specOverride; // 3.6 期：佇列補送經別名換名時，用錯誤品名當時的上下限與時間戳記
    var row = [
      value.recordId, serverTime, value.machine, value.inspector, value.category,
      value.mold, value.product, value.tempUpper,
      blank(value.tempLower1), blank(value.tempLower2), blank(value.tempLower3),
      blank(value.thicknessMin), blank(value.thicknessMax),
      spec.lower, spec.upper, specTime(spec.timestamp),
      value.defects.join('、'), value.judgment, value.abnormal, value.measure, clientTimeText(value.clientTime),
      blank(value.membraneMin), blank(value.membraneMax),
      spec.membrane ? spec.membrane.lower : '', spec.membrane ? spec.membrane.upper : ''
    ];
    return row.map(escapeCell);
  }

  // 還原 escapeCell 加上的前導 '
  function unescapeCell(v) {
    if (typeof v === 'string' && /^'[=+\-@]/.test(v)) return v.slice(1);
    return v;
  }

  function cellText(v) {
    v = unescapeCell(v);
    return v === null || v === undefined ? '' : String(v);
  }

  /**
   * 最近紀錄提醒。rows：「檢查紀錄」資料列（欄位順序依 RECORD_HEADERS）；machine：已正規化的機台。
   * 只取「伺服器時間」為 Date、且距 nowMs 在 minutes 分鐘內（含）的列；未來時間超過 1 分鐘不算。
   * 每個模號只取最新一筆，最多 2 筆，新到舊。
   * 回傳 [{ minutesAgo, category, inspector, mold, product, judgment }]。
   */
  function findRecent(rows, machine, nowMs, minutes) {
    var limit = minutes * 60000;
    var found = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r, idx) {
      if (!Array.isArray(r) || !isDate(r[COL.serverTime])) return;
      var t = r[COL.serverTime].getTime();
      if (!isFinite(t)) return;
      var age = nowMs - t;
      if (age < -FUTURE_TOLERANCE_MS || age > limit) return;
      if (normalizeMachine(cellText(r[COL.machine])) !== machine) return;
      found.push({ age: age, idx: idx, row: r });
    });
    // 新到舊；同一時間以較後的列為新
    found.sort(function (a, b) { return a.age !== b.age ? a.age - b.age : b.idx - a.idx; });
    var seen = {};
    var out = [];
    for (var i = 0; i < found.length && out.length < RECENT_MAX_ITEMS; i++) {
      var r = found[i].row;
      var mold = cellText(r[COL.mold]);
      var key = normalizeText(mold);
      if (hasOwn(seen, key)) continue;
      seen[key] = true;
      out.push({
        minutesAgo: Math.max(0, Math.floor(found[i].age / 60000)),
        category: cellText(r[COL.category]),
        inspector: cellText(r[COL.inspector]),
        mold: mold,
        product: cellText(r[COL.product]),
        judgment: cellText(r[COL.judgment])
      });
    }
    return out;
  }

  function naturalChunks(s) {
    return normalizeText(typeof s === 'string' ? s : '').match(/\d+|\D+/g) || [];
  }

  /**
   * 自然排序（大小寫不影響）：數字段依數值比較，A20 在 A100 前；TEST 在 TEST-A100 前。回傳 -1／0／1。
   */
  function naturalCompare(a, b) {
    var x = naturalChunks(a);
    var y = naturalChunks(b);
    var n = Math.min(x.length, y.length);
    for (var i = 0; i < n; i++) {
      var p = x[i];
      var q = y[i];
      var pd = /^\d/.test(p);
      var qd = /^\d/.test(q);
      if (pd && qd) {
        var pn = p.replace(/^0+(?=\d)/, '');
        var qn = q.replace(/^0+(?=\d)/, '');
        if (pn.length !== qn.length) return pn.length < qn.length ? -1 : 1;
        if (pn !== qn) return pn < qn ? -1 : 1;
      } else if (p !== q) {
        return p < q ? -1 : 1;
      }
    }
    if (x.length !== y.length) return x.length < y.length ? -1 : 1;
    var ra = typeof a === 'string' ? a : '';
    var rb = typeof b === 'string' ? b : '';
    return ra === rb ? 0 : (ra < rb ? -1 : 1);
  }

  /**
   * 這台機台最近用過的品名。rows：「檢查紀錄」資料列；machine 以 normalizeMachine 比對。
   * 不限時間窗；不重複（normalizeText）；新到舊；最多 limit 筆。伺服器時間不是有效 Date 的列略過。
   * 回傳 [{ product, timestamp }]（timestamp 為 ISO 字串）。
   */
  function recentProducts(rows, machine, limit) {
    var m = normalizeMachine(typeof machine === 'string' ? machine : '');
    var max = typeof limit === 'number' && limit >= 0 ? Math.floor(limit) : 3;
    if (m === null || max === 0) return [];
    var found = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r, idx) {
      if (!Array.isArray(r) || !isDate(r[COL.serverTime])) return;
      var t = r[COL.serverTime].getTime();
      if (!isFinite(t)) return;
      if (normalizeMachine(cellText(r[COL.machine])) !== m) return;
      var product = cellText(r[COL.product]);
      if (normalizeText(product) === '') return;
      found.push({ t: t, idx: idx, product: product });
    });
    found.sort(function (a, b) { return a.t !== b.t ? b.t - a.t : b.idx - a.idx; });
    var seen = {};
    var out = [];
    for (var i = 0; i < found.length && out.length < max; i++) {
      var key = normalizeText(found[i].product);
      if (hasOwn(seen, key)) continue;
      seen[key] = true;
      out.push({ product: found[i].product, timestamp: new Date(found[i].t).toISOString() });
    }
    return out;
  }

  // ======================= 3.6 期：更正品名 =======================
  var MODE_RENAME = '改名';
  var MODE_MERGE = '合併';
  var CORR_RUNNING = '進行中';
  var CORR_DONE = '完成';
  var CORR_REVERTED = '已復原';
  var ALIAS_MAX_DEPTH = 10;
  var CORRECTION_HEADERS = [
    '更正ID', '時間', '錯誤品名', '正確品名', '方式', '錯誤下限', '錯誤上限', '錯誤規格時間戳記',
    '正確下限', '正確上限', '正確規格時間戳記', '人員', '筆數', '狀態',
    '錯誤防爆膜下限', '錯誤防爆膜上限', '正確防爆膜下限', '正確防爆膜上限' // 3.7 期：加在最後
  ];
  var LEGACY_CORRECTION_HEADERS_37 = CORRECTION_HEADERS.slice(0, 14);
  var CORRECTION_DETAIL_HEADERS = ['更正ID', '紀錄ID'];
  // 欄位索引（0 起算）由標題名稱推導
  var CORR = {
    id: CORRECTION_HEADERS.indexOf('更正ID'), time: CORRECTION_HEADERS.indexOf('時間'),
    wrong: CORRECTION_HEADERS.indexOf('錯誤品名'), target: CORRECTION_HEADERS.indexOf('正確品名'),
    mode: CORRECTION_HEADERS.indexOf('方式'), wLower: CORRECTION_HEADERS.indexOf('錯誤下限'),
    wUpper: CORRECTION_HEADERS.indexOf('錯誤上限'), wTs: CORRECTION_HEADERS.indexOf('錯誤規格時間戳記'),
    tLower: CORRECTION_HEADERS.indexOf('正確下限'), tUpper: CORRECTION_HEADERS.indexOf('正確上限'),
    tTs: CORRECTION_HEADERS.indexOf('正確規格時間戳記'), who: CORRECTION_HEADERS.indexOf('人員'),
    count: CORRECTION_HEADERS.indexOf('筆數'), status: CORRECTION_HEADERS.indexOf('狀態'),
    wmLower: CORRECTION_HEADERS.indexOf('錯誤防爆膜下限'), wmUpper: CORRECTION_HEADERS.indexOf('錯誤防爆膜上限'),
    tmLower: CORRECTION_HEADERS.indexOf('正確防爆膜下限'), tmUpper: CORRECTION_HEADERS.indexOf('正確防爆膜上限')
  };
  // 更正紀錄分頁的文字欄（1 起算，由標題推導）：更正ID、錯誤品名、正確品名、方式、人員、狀態
  var CORRECTION_TEXT_COLUMNS = ['更正ID', '錯誤品名', '正確品名', '方式', '人員', '狀態'].map(function (n) {
    return CORRECTION_HEADERS.indexOf(n) + 1;
  });

  function requestIdOf(v) {
    return typeof v === 'string' && UUID_V4.test(v) ? v.toLowerCase() : null;
  }

  // 解析「品名更正紀錄」的一列；不合格回 { skip }
  function parseCorrectionRow(r, idx) {
    r = r || [];
    var id = cellStr(r[CORR.id]).trim().toLowerCase();
    var wrong = normalizeText(cellStr(r[CORR.wrong]));
    var target = normalizeText(cellStr(r[CORR.target]));
    if (id === '' || wrong === '' || target === '') return { skip: '欄位不全' };
    var wl = parseNumber(r[CORR.wLower]);
    var wu = parseNumber(r[CORR.wUpper]);
    var wms = parseTimestamp(r[CORR.wTs]);
    var tms = parseTimestamp(r[CORR.time]);
    var wmem = parseMembraneCells(r[CORR.wmLower], r[CORR.wmUpper]).membrane; // 舊的 14 欄紀錄沒有這兩欄＝沒有
    return {
      id: id, idx: idx, ms: tms,
      wrongKey: wrong, wrong: wrong, targetKey: target, target: target,
      mode: cellStr(r[CORR.mode]).trim(),
      wrongSpec: wl !== null && wu !== null ? { lower: wl, upper: wu, timestamp: wms === null ? '' : new Date(wms).toISOString(), membrane: wmem } : null,
      registrant: cellStr(r[CORR.who]).trim(),
      count: parseNumber(r[CORR.count]),
      status: cellStr(r[CORR.status]).trim()
    };
  }

  /**
   * 別名表：狀態為「完成」或「進行中」的更正紀錄，錯誤品名鍵（正規化）→ 最終的正確品名。
   * 路徑壓縮（A→B、B→C ⇒ A→C）；循環或超過 ALIAS_MAX_DEPTH 層的鏈視為錯誤（broken），不在 map 內。「已復原」不算。
   * 同一錯誤品名有多筆（復原後再更正）以較後列為準。
   * 回傳 { map: { 鍵: { id, from, target, targetKey, mode, wrongSpec, ms, registrant, status } }, broken: { 鍵: true }, list: [有效的更正紀錄] }
   */
  function buildAliasTable(rows) {
    var direct = {};
    var list = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r, idx) {
      var c = parseCorrectionRow(r, idx);
      if (c.skip) return;
      if (c.status !== CORR_DONE && c.status !== CORR_RUNNING) return;
      direct[c.wrongKey] = c;
      list.push(c);
    });
    // 被後來的同名更正取代的列不再計入 list
    list = list.filter(function (c) { return direct[c.wrongKey] === c; });
    var map = {};
    var broken = {};
    Object.keys(direct).forEach(function (k) {
      var seen = {};
      seen[k] = true;
      var cur = direct[k];
      var depth = 1;
      var bad = false;
      var finalName = cur.target;
      for (;;) {
        var nextKey = cur.targetKey;
        if (hasOwn(seen, nextKey)) { bad = true; break; }
        seen[nextKey] = true;
        finalName = cur.target;
        if (!hasOwn(direct, nextKey)) break;
        depth++;
        if (depth > ALIAS_MAX_DEPTH) { bad = true; break; }
        cur = direct[nextKey];
      }
      if (bad) { broken[k] = true; return; }
      var first = direct[k];
      map[k] = {
        id: first.id, from: first.wrong, target: finalName, targetKey: normalizeText(finalName), mode: first.mode,
        wrongSpec: first.wrongSpec, ms: first.ms, registrant: first.registrant, status: first.status
      };
    });
    return { map: map, broken: broken, list: list };
  }

  // 查別名：{ state: 'none' } | { state: 'alias', entry } | { state: 'broken' }
  function aliasOf(table, key) {
    if (!table || typeof key !== 'string' || key === '') return { state: 'none' };
    if (table.broken && hasOwn(table.broken, key)) return { state: 'broken' };
    if (table.map && hasOwn(table.map, key)) return { state: 'alias', entry: table.map[key] };
    return { state: 'none' };
  }

  // init.productAliases：{ 舊品名鍵: 正確品名 }
  function aliasMapForInit(table) {
    var out = {};
    if (table && table.map) Object.keys(table.map).forEach(function (k) { out[k] = table.map[k].target; });
    return out;
  }

  // 還沒做完的更正（狀態「進行中」）：[{ id, product, target, mode }]
  function incompleteCorrections(table) {
    return ((table && table.list) || []).filter(function (c) { return c.status === CORR_RUNNING; }).map(function (c) {
      return { id: c.id, product: c.wrongKey, target: c.targetKey, mode: c.mode };
    });
  }

  // 填表用的品名清單：排除停用、已併入、有別名（或別名異常）的品名
  function listableSpecs(specs, table) {
    var out = [];
    Object.keys(specs || {}).forEach(function (k) {
      var s = specs[k];
      if (s.disabled === true || s.merged === true) return;
      if (aliasOf(table, k).state !== 'none') return;
      out.push(s);
    });
    return out;
  }

  // init.recentProducts：舊名換成正確品名（保留時間順序、去重）；停用、已併入、不在清單的品名拿掉
  function filterRecentProducts(recent, specs, table) {
    var seen = {};
    var out = [];
    (Array.isArray(recent) ? recent : []).forEach(function (r) {
      if (r === null || typeof r !== 'object') return;
      var key = normalizeText(cellStr(r.product));
      var al = aliasOf(table, key);
      if (al.state === 'broken') return;
      var name = r.product;
      if (al.state === 'alias') { key = al.entry.targetKey; name = al.entry.target; }
      var sp = hasOwn(specs || {}, key) ? specs[key] : null;
      if (sp !== null && (sp.disabled === true || sp.merged === true)) return; // 不在規格清單的品名照舊保留（和 3.5 期以前一致）
      if (hasOwn(seen, key)) return;
      seen[key] = true;
      out.push({ product: name, timestamp: r.timestamp });
    });
    return out;
  }

  // 「人員」分頁第 3 欄「可更正」：整欄空白 → null（所有人都可以）；有任何填值 → 只有填 Y 的人
  function correctorSet(rows) {
    var any = false;
    var set = new Set();
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (!Array.isArray(r)) return;
      var flag = normalizeText(cellStr(r[2]));
      if (flag !== '') any = true;
      var name = cellStr(r[0]).trim();
      if (flag === 'Y' && name !== '') set.add(name);
    });
    return any ? set : null;
  }

  // ----- 相近品名建議 -----
  var CONFUSABLE = { O: '0', I: '1', L: '1', S: '5', B: '8', Z: '2' };
  // 骨架鍵：去掉非英數字元、易混字對應（O↔0、I/L↔1、S↔5、B↔8、Z↔2）
  function skeletonKey(s) {
    var t = normalizeText(typeof s === 'string' ? s : '').replace(/[^A-Z0-9]/g, '');
    return t.replace(/[OILSBZ]/g, function (c) { return CONFUSABLE[c]; });
  }

  function editDistance(a, b) {
    var m = a.length;
    var n = b.length;
    var prev = [];
    var j;
    for (j = 0; j <= n; j++) prev.push(j);
    for (var i = 1; i <= m; i++) {
      var cur = [i];
      for (j = 1; j <= n; j++) {
        var cost = a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1;
        cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost));
      }
      prev = cur;
    }
    return prev[n];
  }

  var SIMILAR_MAX_DISTANCE = 2;
  var SIMILAR_LIMIT = 5;
  /**
   * 和 name 相近的既有品名（names：品名字串陣列）。先找骨架鍵相同的，再找（正規化後）編輯距離 ≤ 2 的；
   * 完全相同（正規化後）的不算。每組內依編輯距離、再依自然排序。回傳品名字串陣列，最多 limit 筆（預設 5）。
   */
  function similarProducts(name, names, limit) {
    var key = normalizeText(typeof name === 'string' ? name : '');
    var sk = skeletonKey(name);
    var max = typeof limit === 'number' && limit >= 0 ? Math.floor(limit) : SIMILAR_LIMIT;
    var cands = [];
    var seen = {};
    if (key === '') return [];
    (Array.isArray(names) ? names : []).forEach(function (n) {
      if (typeof n !== 'string') return;
      var k = normalizeText(n);
      if (k === '' || k === key || hasOwn(seen, k)) return;
      seen[k] = true;
      var d = editDistance(key, k);
      if (sk !== '' && skeletonKey(n) === sk) cands.push({ name: n, rank: 0, d: d });
      else if (d <= SIMILAR_MAX_DISTANCE) cands.push({ name: n, rank: 1, d: d });
    });
    cands.sort(function (a, b) {
      if (a.rank !== b.rank) return a.rank - b.rank;
      if (a.d !== b.d) return a.d - b.d;
      return naturalCompare(a.name, b.name);
    });
    return cands.slice(0, max).map(function (c) { return c.name; });
  }

  function normChar(c) { return toHalfWidth(c).toUpperCase(); }

  /**
   * other 相對 base 哪些字不同（最長共同子序列以外的字；大小寫、全形半形視為相同）。
   * 回傳 [{ text, diff }]（相鄰同類合併），把 text 串起來就是 other。
   */
  function diffSegments(base, other) {
    var a = (typeof base === 'string' ? base : '').split('').map(normChar);
    var rawB = typeof other === 'string' ? other : '';
    var b = rawB.split('').map(normChar);
    var m = a.length;
    var n = b.length;
    var dp = [];
    var i;
    var j;
    for (i = 0; i <= m; i++) { dp.push([]); for (j = 0; j <= n; j++) dp[i].push(0); }
    for (i = m - 1; i >= 0; i--) {
      for (j = n - 1; j >= 0; j--) {
        dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
      }
    }
    var inLcs = [];
    for (j = 0; j < n; j++) inLcs.push(false);
    i = 0; j = 0;
    while (i < m && j < n) {
      if (a[i] === b[j]) { inLcs[j] = true; i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
      else j++;
    }
    var out = [];
    for (j = 0; j < n; j++) {
      var diff = !inLcs[j];
      var ch = rawB.charAt(j);
      if (out.length > 0 && out[out.length - 1].diff === diff) out[out.length - 1].text += ch;
      else out.push({ text: ch, diff: diff });
    }
    return out;
  }

  // ----- 更正的驗證 -----
  function describeSpec(sp) {
    var o = {
      product: sp.product, lower: sp.lower, upper: sp.upper, timestamp: sp.timestamp,
      disabled: sp.disabled === true, registrant: sp.registrant || '', invalid: sp.invalid === true,
      membrane: sp.membrane || null
    };
    if (sp.membraneInvalid === true) o.membraneInvalid = true;
    return o;
  }

  // 兩邊規格（上下限或防爆膜）是否不同
  function specsDiffer(a, b) {
    return a.lower !== b.lower || a.upper !== b.upper || !membraneEqual(a.membrane, b.membrane);
  }

  // 錯誤品名與正確品名的共同檢查（預覽與正式更正共用）。ctx：{ specs, aliases }
  // 回傳 { product, target, wrong, targetSpec, mode }（mode：改名／合併；不能更正時為 null）
  function checkCorrectionTargets(productRaw, targetRaw, ctx, err) {
    var specs = ctx.specs || {};
    var aliases = ctx.aliases || null;
    var product = normalizeText(typeof productRaw === 'string' ? productRaw : '');
    var target = normalizeText(typeof targetRaw === 'string' ? targetRaw : '');
    var out = { product: product, target: target, wrong: null, targetSpec: null, mode: null };
    var wa = aliasOf(aliases, product);
    if (product === '' || !hasOwn(specs, product)) {
      err('product', '品名不存在');
    } else if (wa.state === 'alias') {
      err('product', '此品名已更正為 ' + wa.entry.target);
    } else if (wa.state === 'broken') {
      err('product', '品名更正紀錄異常，請通知管理者');
    } else if (specs[product].merged === true) {
      err('product', '此品名已併入其他品名');
    } else {
      out.wrong = describeSpec(specs[product]);
    }
    var exists = target !== '' && hasOwn(specs, target);
    if (target === '') {
      err('target', '請輸入正確品名');
    } else if (target === product) {
      err('target', '正確品名不能和錯誤品名相同');
    } else if (aliasOf(aliases, target).state !== 'none' || (exists && specs[target].merged === true)) {
      err('target', '這個品名已併入其他品名，不能當作正確品名');
    } else if (exists) {
      if (specs[target].disabled === true) {
        err('target', '這個品名已停用，請先重新啟用再合併');
      } else {
        out.targetSpec = describeSpec(specs[target]);
        out.mode = MODE_MERGE;
      }
    } else if (PRODUCT_RE.test(target)) {
      out.mode = MODE_RENAME;
    } else {
      err('target', '品名只能用英數字與 - _ . / ( )，最多 40 字');
    }
    return out;
  }

  // 人員要在啟用名單，且有更正權（ctx.correctors 為 null＝所有人）。通過回空字串，否則回錯誤訊息
  function registrantError(name, ctx) {
    if (typeof name !== 'string' || !ctx || !ctx.inspectors || !ctx.inspectors.has(name)) return '登錄人員不在啟用名單';
    if (ctx.correctors && !ctx.correctors.has(name)) return '你沒有更正品名的權限';
    return '';
  }

  // 樂觀鎖：時間戳記必須帶時區，且與目前最新一列的時間（毫秒）嚴格相等
  function checkLock(raw, current, missingField, missingMsg, staleMsg, err) {
    var ms = typeof raw === 'string' && ISO_WITH_TZ.test(raw) ? Date.parse(raw) : NaN;
    if (!isFinite(ms)) { err(missingField, missingMsg); return false; }
    if (ms !== Date.parse(current)) { err('stale', staleMsg); return false; }
    return true;
  }

  /**
   * 更正品名（specAction op:'correct'）的驗證。
   * ctx：{ inspectors: Set（啟用人員）, correctors: Set|null（null＝所有人）, specs, aliases }
   * 回傳 { ok, errors, value, current, targetSpec, warnings }；value：{ op, requestId, product, target, mode, registrant, wrong, targetSpec }
   */
  function validateCorrection(input, ctx) {
    var errors = [];
    var value = { op: 'correct' };
    function err(field, message) { errors.push({ field: field, message: message }); }
    ctx = ctx || {};
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, errors: [{ field: '', message: '資料格式錯誤' }], value: null, current: null, targetSpec: null, warnings: [] };
    }
    var rid = requestIdOf(input.requestId);
    if (rid !== null) value.requestId = rid; else err('requestId', '要求ID 格式錯誤');

    var regErr = registrantError(input.registrant, ctx);
    if (regErr === '') value.registrant = input.registrant; else err('registrant', regErr);

    var t = checkCorrectionTargets(input.product, input.target, ctx, err);
    value.product = t.product;
    value.target = t.target;
    value.mode = t.mode;
    value.wrong = t.wrong;
    value.targetSpec = t.targetSpec;

    if (input.confirmChecked !== true) err('confirmChecked', '請先勾選「我已對照工單確認正確品名」');

    var warnings = [];
    if (t.wrong !== null) {
      checkLock(input.baseTimestamp, t.wrong.timestamp, 'baseTimestamp', '缺少規格時間戳記，請重新讀取', '規格已被更新，請重新確認', err);
      if (t.mode === MODE_MERGE && t.targetSpec !== null) {
        checkLock(input.targetBaseTimestamp, t.targetSpec.timestamp, 'stale', '正確品名的規格已被更新或剛被建立，請重新檢查', '正確品名的規格已被更新或剛被建立，請重新檢查', err);
        if (specsDiffer(t.wrong, t.targetSpec)) {
          warnings.push('兩邊規格不同，以正確品名的規格為準');
        }
      }
    }
    return {
      ok: errors.length === 0,
      errors: errors,
      value: errors.length === 0 ? value : null,
      current: t.wrong,
      targetSpec: t.targetSpec,
      warnings: warnings
    };
  }

  // 受影響紀錄依機台彙總：[{ machine, count, from, to }]（from／to：該機台受影響紀錄的最早與最晚伺服器時間，ISO）。pick(row, index) 為真才算
  function summarizeByMachine(rows, pick) {
    var groups = {};
    (Array.isArray(rows) ? rows : []).forEach(function (r, i) {
      if (!Array.isArray(r) || !pick(r, i)) return;
      var m = normalizeMachine(cellText(r[COL.machine]));
      var key = m !== null ? m : cellText(r[COL.machine]);
      if (!hasOwn(groups, key)) groups[key] = { machine: key, count: 0, min: null, max: null };
      var g = groups[key];
      g.count++;
      var t = isDate(r[COL.serverTime]) ? r[COL.serverTime].getTime() : NaN;
      if (isFinite(t)) {
        if (g.min === null || t < g.min) g.min = t;
        if (g.max === null || t > g.max) g.max = t;
      }
    });
    return Object.keys(groups).sort(naturalCompare).map(function (k) {
      var g = groups[k];
      return {
        machine: g.machine, count: g.count,
        from: g.min === null ? '' : new Date(g.min).toISOString(),
        to: g.max === null ? '' : new Date(g.max).toISOString()
      };
    });
  }

  // 更正預覽（不寫入）。input：{ product, target }；ctx：{ specs, aliases }；rows：「檢查紀錄」資料列
  function buildCorrectPreview(input, ctx, rows) {
    var errors = [];
    function err(field, message) { errors.push({ field: field, message: message }); }
    input = input && typeof input === 'object' ? input : {};
    var t = checkCorrectionTargets(input.product, input.target, ctx || {}, err);
    if (errors.length > 0 || t.mode === null) return { ok: false, errors: errors };
    var by = summarizeByMachine(rows, function (r) { return normalizeText(cellText(r[COL.product])) === t.product; });
    var count = by.reduce(function (n, g) { return n + g.count; }, 0);
    return {
      ok: true,
      mode: t.mode === MODE_RENAME ? 'rename' : 'merge',
      product: t.product,
      target: t.target,
      wrong: t.wrong,
      targetSpec: t.targetSpec,
      specDiffers: t.targetSpec !== null && specsDiffer(t.wrong, t.targetSpec),
      count: count,
      byMachine: by
    };
  }

  // ----- 更正的寫入計畫 -----
  // 「品名更正紀錄」新增一列（狀態「進行中」）
  function buildCorrectionRow(v, serverTime) {
    var ts = v.targetSpec;
    var wm = v.wrong.membrane || null;
    var tm = ts && ts.membrane ? ts.membrane : null;
    return [
      v.requestId, serverTime, v.product, v.target, v.mode === MODE_RENAME ? MODE_RENAME : MODE_MERGE,
      v.wrong.lower, v.wrong.upper, specTime(v.wrong.timestamp),
      ts ? ts.lower : '', ts ? ts.upper : '', ts ? specTime(ts.timestamp) : '',
      v.registrant, '', CORR_RUNNING,
      wm ? wm.lower : '', wm ? wm.upper : '', tm ? tm.lower : '', tm ? tm.upper : ''
    ].map(escapeCell);
  }

  /**
   * 這次更正還需要追加的「品名規格」列（c 為 parseCorrectionRow 的結果；specRows 為品名規格資料列）。
   * 改名：正確品名一列（帶錯誤品名更正當時的上下限）＋錯誤品名「已併入」一列；合併：只有「已併入」一列。
   * 已經追加過的（同一時間、同品名）不再回傳，所以續跑不會重複。
   */
  function planCorrectionSpecRows(c, specRows) {
    if (c.ms === null || c.wrongSpec === null) throw new Error('更正紀錄缺少時間或錯誤品名規格');
    var haveWrong = false;
    var haveTarget = false;
    var wrongDisabled = false; // 改名只更正名字、不改狀態：錯誤品名更正當時是停用，新品名也是停用
    var latest = null;
    (Array.isArray(specRows) ? specRows : []).forEach(function (r, idx) {
      var p = parseSpecRow(r, idx);
      if (!p.skip && p.key === c.wrongKey && !p.merged && p.ms <= c.ms + SAME_MS_TOLERANCE &&
          (latest === null || p.ms > latest.ms || (p.ms === latest.ms && p.idx > latest.idx))) latest = p;
      if (p.skip || Math.abs(p.ms - c.ms) > SAME_MS_TOLERANCE) return;
      if (p.key === c.wrongKey && p.merged) haveWrong = true;
      if (p.key === c.targetKey && !p.merged && p.registrant === c.registrant) haveTarget = true;
    });
    if (latest !== null) wrongDisabled = latest.disabled === true;
    var when = new Date(c.ms);
    var w = c.wrongSpec;
    var out = [];
    if (c.mode === MODE_RENAME && !haveTarget) {
      out.push(buildSpecRow({ product: c.targetKey, lower: w.lower, upper: w.upper, membrane: w.membrane, registrant: c.registrant }, when, wrongDisabled ? STATUS_DISABLED : ''));
    }
    if (!haveWrong) {
      out.push(buildSpecRow({ product: c.wrongKey, lower: w.lower, upper: w.upper, membrane: w.membrane, registrant: c.registrant }, when, STATUS_MERGED));
    }
    return out;
  }

  // 復原順序防護：還有「未復原」的更正，其錯誤品名就是這次更正的正確品名（之後有人把目標又更正掉）→ 回那筆的更正ID，否則空字串
  function blockingCorrection(c, correctionRows) {
    var found = '';
    (Array.isArray(correctionRows) ? correctionRows : []).forEach(function (r, i) {
      var o = parseCorrectionRow(r, i);
      if (found !== '' || o.skip || o.id === c.id || o.status === CORR_REVERTED) return;
      if (o.wrongKey === c.targetKey) found = o.id;
    });
    return found;
  }

  // 復原時，錯誤品名追加的一列（狀態空白＝使用中，帶原上下限）
  // 狀態、上下限與防爆膜沿用「更正前錯誤品名最新一列（非已併入）」：停用的品名復原後仍是停用。specRows 沒給或找不到時用更正紀錄存的規格、使用中
  function buildRevertSpecRow(c, serverTime, who, specRows) {
    var latest = null;
    (Array.isArray(specRows) ? specRows : []).forEach(function (r, idx) {
      var p = parseSpecRow(r, idx);
      if (p.skip || p.key !== c.wrongKey || p.merged || p.ms > c.ms + SAME_MS_TOLERANCE) return;
      if (latest === null || p.ms > latest.ms || (p.ms === latest.ms && p.idx > latest.idx)) latest = p;
    });
    var w = c.wrongSpec;
    var lower = latest !== null ? latest.lower : w.lower;
    var upper = latest !== null ? latest.upper : w.upper;
    var membrane = latest !== null ? latest.membrane : (w.membrane || null);
    return buildSpecRow({ product: c.wrongKey, lower: lower, upper: upper, membrane: membrane, registrant: who }, serverTime, latest !== null && latest.disabled === true ? STATUS_DISABLED : '');
  }

  /**
   * 要改寫的紀錄：rows 為「檢查紀錄」資料列（第 1 列資料＝試算表第 2 列），品名（正規化後）等於 fromKey 的列。
   * onlyIds（選填，{ 小寫紀錄ID: true }）有給時，只取其中的紀錄（復原用）。回傳 [{ row（試算表列號）, id }]
   */
  function planRewrite(rows, fromKey, onlyIds) {
    var plan = [];
    (Array.isArray(rows) ? rows : []).forEach(function (r, i) {
      if (!Array.isArray(r)) return;
      if (normalizeText(cellText(r[COL.product])) !== fromKey) return;
      var id = cellText(r[COL.recordId]);
      if (onlyIds && !hasOwn(onlyIds, id.toLowerCase())) return;
      plan.push({ row: i + 2, id: id });
    });
    return plan;
  }

  // 寫入前核對：這一批每一列的紀錄ID 仍是原來那筆（沒有因為排序等位移）。回傳 { ok, bad: [列號] }
  function verifyRowIds(current, batch) {
    var bad = [];
    batch.forEach(function (p) {
      var r = Array.isArray(current) ? current[p.row - 2] : null;
      if (!Array.isArray(r) || cellText(r[COL.recordId]) !== p.id) bad.push(p.row);
    });
    return { ok: bad.length === 0, bad: bad };
  }

  // 寫入後核對：每一列的紀錄ID 仍是原來那筆（沒有因為排序等位移），且品名已是 toKey。回傳 { ok, bad: [列號] }
  function verifyRewrite(after, plan, toKey) {
    var bad = [];
    plan.forEach(function (p) {
      var r = Array.isArray(after) ? after[p.row - 2] : null;
      if (!Array.isArray(r) || cellText(r[COL.recordId]) !== p.id || normalizeText(cellText(r[COL.product])) !== toKey) bad.push(p.row);
    });
    return { ok: bad.length === 0, bad: bad };
  }

  // 4.0 期：records、machines 含標題，corrections 只有資料列。
  function copySignatureInput(records, machines, corrections) {
    var lastId = records.length > 1 ? records[records.length - 1][COL.recordId] : '';
    var statuses = corrections.map(function (row) { return cellStr(row[CORR.status]).trim(); });
    return JSON.stringify([records.length - 1, lastId, machines, statuses]);
  }

  function hasRunningCorrection(corrections) {
    return corrections.some(function (row) {
      return cellStr(row[CORR.status]).trim() === CORR_RUNNING;
    });
  }

  // 用空字串補足舊資料的範圍，並保留公式樣式的文字。數值與日期保留原型別。
  function copyWriteRows(rows, height, width) {
    return Array.from({ length: height }, function (_, i) {
      var row = rows[i] || [];
      return Array.from({ length: width }, function (_, j) { return escapeCell(blank(row[j])); });
    });
  }

  return {
    recentProducts: recentProducts,
    naturalCompare: naturalCompare,
    CATEGORIES: CATEGORIES,
    JUDGMENTS: JUDGMENTS,
    DEFECTS: DEFECTS,
    RECORD_HEADERS: RECORD_HEADERS,
    LEGACY_RECORD_HEADERS_32: LEGACY_RECORD_HEADERS_32,
    LEGACY_RECORD_HEADERS_37: LEGACY_RECORD_HEADERS_37,
    LEGACY_CORRECTION_HEADERS_37: LEGACY_CORRECTION_HEADERS_37,
    SPEC_NEW_HEADERS: SPEC_NEW_HEADERS,
    SPEC_LEGACY_COLUMNS: SPEC_LEGACY_COLUMNS,
    NEW_MEASURE_KEYS: NEW_MEASURE_KEYS,
    membraneEqual: membraneEqual,
    parseMembraneCells: parseMembraneCells,
    COL: COL,
    TEXT_COLUMN_NAMES: TEXT_COLUMN_NAMES,
    textColumns: textColumns,
    escapeCell: escapeCell,
    sameHeaders: sameHeaders,
    MIN_GT_MAX_MESSAGE: MIN_GT_MAX_MESSAGE,
    SPEC_MAX_UPPER: SPEC_MAX_UPPER,
    SPEC_MAX_DECIMALS: SPEC_MAX_DECIMALS,
    decimalsOk: decimalsOk,
    MAX_TEXT: MAX_TEXT,
    RECENT_MINUTES: RECENT_MINUTES,
    findRecent: findRecent,
    normalizeText: normalizeText,
    normalizeMachine: normalizeMachine,
    parseNumber: parseNumber,
    latestSpecs: latestSpecs,
    specCatalog: specCatalog,
    validateSpecAction: validateSpecAction,
    STATUS_DISABLED: STATUS_DISABLED,
    SPEC_HISTORY_MAX: SPEC_HISTORY_MAX,
    SPEC_OPS: SPEC_OPS,
    validateSubmission: validateSubmission,
    buildRecordRow: buildRecordRow,
    clientTimeText: clientTimeText,
    validateSpecAdd: validateSpecAdd,
    buildSpecRow: buildSpecRow,
    specChangeExceeds: specChangeExceeds,
    PRODUCT_RE: PRODUCT_RE,
    SPEC_CHANGE_WARN_RATIO: SPEC_CHANGE_WARN_RATIO,
    // 3.6 期：更正品名
    parseSpecRow: parseSpecRow,
    STATUS_MERGED: STATUS_MERGED,
    MODE_RENAME: MODE_RENAME,
    MODE_MERGE: MODE_MERGE,
    CORR_RUNNING: CORR_RUNNING,
    CORR_DONE: CORR_DONE,
    CORR_REVERTED: CORR_REVERTED,
    ALIAS_MAX_DEPTH: ALIAS_MAX_DEPTH,
    CORRECTION_HEADERS: CORRECTION_HEADERS,
    CORRECTION_DETAIL_HEADERS: CORRECTION_DETAIL_HEADERS,
    CORR: CORR,
    CORRECTION_TEXT_COLUMNS: CORRECTION_TEXT_COLUMNS,
    requestIdOf: requestIdOf,
    parseCorrectionRow: parseCorrectionRow,
    buildAliasTable: buildAliasTable,
    aliasOf: aliasOf,
    aliasMapForInit: aliasMapForInit,
    incompleteCorrections: incompleteCorrections,
    listableSpecs: listableSpecs,
    filterRecentProducts: filterRecentProducts,
    correctorSet: correctorSet,
    skeletonKey: skeletonKey,
    editDistance: editDistance,
    similarProducts: similarProducts,
    diffSegments: diffSegments,
    registrantError: registrantError,
    validateCorrection: validateCorrection,
    summarizeByMachine: summarizeByMachine,
    buildCorrectPreview: buildCorrectPreview,
    buildCorrectionRow: buildCorrectionRow,
    planCorrectionSpecRows: planCorrectionSpecRows,
    buildRevertSpecRow: buildRevertSpecRow,
    blockingCorrection: blockingCorrection,
    planRewrite: planRewrite,
    verifyRewrite: verifyRewrite,
    verifyRowIds: verifyRowIds,
    copySignatureInput: copySignatureInput,
    hasRunningCorrection: hasRunningCorrection,
    copyWriteRows: copyWriteRows
  };
});
