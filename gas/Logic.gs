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
    '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間'
  ];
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
  var SPEC_HISTORY_MAX = 20;
  // 樂觀鎖的 baseTimestamp 必須帶時區（Z 或 ±HH:MM），且與目前最新一列的時間（毫秒）嚴格相等
  var ISO_WITH_TZ = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

  function cellStr(v) {
    return typeof v === 'string' ? v : (v == null ? '' : String(v));
  }

  // 解析規格分頁的一列；不合格回 { skip: 原因 }。status 為第 6 欄去頭尾空白後的原文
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
    return {
      key: key, lower: lower, upper: upper, ms: ms, idx: idx,
      registrant: cellStr(r[4]).trim(),
      status: status,
      disabled: status === STATUS_DISABLED
    };
  }

  function specFromParsed(p) {
    return {
      product: p.key,
      lower: p.lower,
      upper: p.upper,
      timestamp: new Date(p.ms).toISOString(),
      invalid: p.lower >= p.upper,
      disabled: p.disabled,
      registrant: p.registrant
    };
  }

  /**
   * rows: 規格 Sheet 資料列（不含標題列）[時間戳記, 品名, 下限, 上限, 登錄人員, 狀態]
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
   */
  function specCatalog(rows) {
    var groups = {};
    (rows || []).forEach(function (r, idx) {
      var p = parseSpecRow(r, idx);
      if (p.skip) return;
      if (!hasOwn(groups, p.key)) groups[p.key] = [];
      groups[p.key].push(p);
    });
    return Object.keys(groups).sort(naturalCompare).map(function (key) {
      var list = groups[key].sort(function (a, b) { return a.ms !== b.ms ? b.ms - a.ms : b.idx - a.idx; });
      var out = specFromParsed(list[0]);
      out.history = list.slice(0, SPEC_HISTORY_MAX).map(function (p) {
        return {
          timestamp: new Date(p.ms).toISOString(),
          lower: p.lower,
          upper: p.upper,
          registrant: p.registrant,
          status: p.status
        };
      });
      return out;
    });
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
    var product = normalizeText(input.product);
    if (product !== '' && ctx.specs && hasOwn(ctx.specs, product)) {
      // 3.4 期：已停用的品名，即時送出拒絕；佇列補送（fromQueue 必須是布林 true）照收，規格快照用停用列帶的上下限
      if (ctx.specs[product].disabled === true && input.fromQueue !== true) {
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

    return { ok: errors.length === 0, errors: errors, value: errors.length === 0 ? value : null };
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
    var exists = product !== '' && hasOwn(specs, product);
    var existing = null;
    if (exists) {
      var sp = specs[product];
      existing = { product: sp.product, lower: sp.lower, upper: sp.upper, timestamp: sp.timestamp, disabled: sp.disabled === true };
    }
    if (exists) {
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

  // 「品名規格」分頁的一列：[伺服器時間, 品名, 下限, 上限, 登錄人員, 狀態]。使用中的列狀態留空；停用列狀態為「停用」
  function buildSpecRow(value, serverTime, status) {
    return [serverTime, value.product, value.lower, value.upper, value.registrant, status === STATUS_DISABLED ? STATUS_DISABLED : '']
      .map(escapeCell);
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
    if (product !== '' && hasOwn(specs, product)) {
      var sp = specs[product];
      current = {
        product: sp.product, lower: sp.lower, upper: sp.upper, timestamp: sp.timestamp,
        disabled: sp.disabled === true, registrant: sp.registrant || '', invalid: sp.invalid === true
      };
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
        } else {
          var lim = checkSpecLimits(input, err);
          if (lim.ok) {
            value.lower = lim.lower;
            value.upper = lim.upper;
            if (op === 'update' && lim.lower === current.lower && lim.upper === current.upper) {
              err('unchanged', '規格沒有變更');
            }
            if (op === 'update' && specChangeExceeds(current, lim.lower, lim.upper)) {
              warnings.push('厚度規格變動超過 20%');
            }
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
    var row = [
      value.recordId, serverTime, value.machine, value.inspector, value.category,
      value.mold, value.product, value.tempUpper,
      blank(value.tempLower1), blank(value.tempLower2), blank(value.tempLower3),
      blank(value.thicknessMin), blank(value.thicknessMax),
      spec.lower, spec.upper, specTime(spec.timestamp),
      value.defects.join('、'), value.judgment, value.abnormal, value.measure, clientTimeText(value.clientTime)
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

  return {
    recentProducts: recentProducts,
    naturalCompare: naturalCompare,
    CATEGORIES: CATEGORIES,
    JUDGMENTS: JUDGMENTS,
    DEFECTS: DEFECTS,
    RECORD_HEADERS: RECORD_HEADERS,
    LEGACY_RECORD_HEADERS_32: LEGACY_RECORD_HEADERS_32,
    COL: COL,
    TEXT_COLUMN_NAMES: TEXT_COLUMN_NAMES,
    textColumns: textColumns,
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
    SPEC_CHANGE_WARN_RATIO: SPEC_CHANGE_WARN_RATIO
  };
});
