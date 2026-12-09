/*
 * 前端核心邏輯：不碰 DOM，可在 Node 測試。
 * 瀏覽器：全域 InspectionCore（需先載入 logic.js）；Node：module.exports。
 */
(function (root, factory) {
  if (typeof module === 'object' && module && module.exports) {
    module.exports = factory(require('./logic.js'));
  } else {
    root.InspectionCore = factory(root.InspectionLogic);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Logic) {
  'use strict';

  var PREFIX = 'rmi:';
  var QUEUE_KEY = PREFIX + 'queue';
  var INSPECTOR_KEY = PREFIX + 'inspector';
  var MAX_SUGGESTIONS = 50;
  // 只用於缺項檢查（recordId 由程式產生，不算使用者缺項）
  var DUMMY_ID = ['00000000', '0000', '4000', '8000', '000000000000'].join('-');
  var MACHINE_ERROR = '機台號碼無效';

  // 畫面順序（規格 §4）
  var FIELD_ORDER = [
    'machine', 'inspector', 'category', 'product', 'mold',
    'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax', 'membraneMin', 'membraneMax', 'defects', 'judgment', 'abnormal', 'measure'
  ];
  var IGNORED_FIELDS = { recordId: true, clientTime: true };

  // ---------- 小工具 ----------
  function isObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
  }

  function newUuid() {
    var c = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    throw new Error('此瀏覽器不支援 crypto.randomUUID');
  }

  function readJson(storage, key) {
    try {
      var raw = storage.getItem(key);
      if (raw === null || raw === undefined) return null;
      return JSON.parse(raw);
    } catch (e) {
      return null;
    }
  }

  function writeJson(storage, key, value) {
    try {
      storage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      return false;
    }
  }

  function removeKey(storage, key) {
    try { storage.removeItem(key); } catch (e) { /* ignore */ }
  }

  // ---------- 機台參數、ctx、payload ----------
  function parseMachineParam(search) {
    if (typeof search !== 'string') return null;
    var m;
    try {
      m = new URLSearchParams(search).get('m');
    } catch (e) {
      return null;
    }
    if (m === null) return null;
    return Logic.normalizeMachine(m);
  }

  function buildCtx(init) {
    var machines = new Set();
    var inspectors = new Set();
    var specs = {};
    var aliases = aliasesOf(init);
    if (isObject(init)) {
      var mm = Logic.normalizeMachine(typeof init.machine === 'string' ? init.machine : '');
      if (mm !== null) machines.add(mm);
      (Array.isArray(init.inspectors) ? init.inspectors : []).forEach(function (n) {
        if (typeof n === 'string' && n !== '') inspectors.add(n);
      });
      (Array.isArray(init.specs) ? init.specs : []).forEach(function (s) {
        if (isObject(s) && typeof s.product === 'string') {
          var k = Logic.normalizeText(s.product);
          if (k !== '') specs[k] = cleanMembrane(s);
        }
      });
    }
    return { machines: machines, inspectors: inspectors, specs: specs, aliases: aliases };
  }

  // ---------- 3.7 期：防爆膜厚度（選填規格）----------
  // 規格的防爆膜：{ lower, upper }（數字、0 < 下限 < 上限，不設上限）或 null。沒有 membrane 欄位（舊快取、舊後端）＝沒有
  function membraneOf(spec) {
    if (!isObject(spec) || !isObject(spec.membrane)) return null;
    return Logic.parseMembraneCells(spec.membrane.lower, spec.membrane.upper).membrane;
  }

  // 規格物件的 membrane 欄位整理成有效值或 null（其他欄位照舊）
  function cleanMembrane(spec) {
    var m = membraneOf(spec);
    if (spec.membrane === m || (m === null && (spec.membrane === undefined || spec.membrane === null))) return spec;
    return Object.assign({}, spec, { membrane: m });
  }

  // 這個規格要不要顯示防爆膜厚度欄位（有有效的防爆膜規格才顯示）
  function membraneVisible(spec) {
    return membraneOf(spec) !== null;
  }

  function specOfProduct(specs, product) {
    var map = specsMap(specs);
    var k = Logic.normalizeText(typeof product === 'string' ? product : '');
    return k !== '' && Object.prototype.hasOwnProperty.call(map, k) ? map[k] : null;
  }

  // 換品名：換到沒有防爆膜規格的品名 → 清空兩格並隱藏（D4）；有換有 → 保留數值；
  // 因換品名才從無變有 → hint（呼叫端提示一次）。回 { form（新物件）, visible, cleared, hint }
  function membraneOnProductChange(form, prevSpec, nextSpec) {
    var f = Object.assign({}, form);
    var prev = membraneVisible(prevSpec);
    var next = membraneVisible(nextSpec);
    var cleared = false;
    if (!next) {
      cleared = textField(f.membraneMin) !== '' || textField(f.membraneMax) !== '';
      f.membraneMin = '';
      f.membraneMax = '';
    }
    return { form: f, visible: next, cleared: cleared, hint: next && !prev };
  }

  var MEMBRANE_HINT = '這個品名要填防爆膜厚度';
  var MEMBRANE_REQUIRED_NOTICE = '這個品名已加上防爆膜厚度規格，請補填後再送出';

  // 後端回 membraneRequired（品名剛被加上防爆膜規格）：用回應的 currentSpec 在本機更新規格（不依賴重新讀取成功）。
  // 回 { init, showNow, notice, reload }：showNow＝立即顯示欄位並提示（有 currentSpec 就一定 showNow，與重新讀取成不成功無關）；
  // reload＝沒有可用的 currentSpec，要背景重新讀取規格（失敗也不影響已顯示的欄位）
  function membraneRequiredApply(init, info, product) {
    var inf = isObject(info) ? info : {};
    var spec = isObject(inf.currentSpec) ? inf.currentSpec : null;
    if (spec === null || !membraneVisible(spec)) return { init: init, showNow: false, notice: '', reload: true };
    var base = isObject(init) ? init : {};
    var next = mergeSpec(base, Object.assign({}, spec, { product: typeof spec.product === 'string' && spec.product !== '' ? spec.product : product }));
    return { init: next, showNow: true, notice: MEMBRANE_REQUIRED_NOTICE, reload: false };
  }

  // 防爆膜範圍文字：「0.25–0.40」
  function membraneRangeText(m) {
    return isObject(m) && finiteOrNull(m.lower) !== null && finiteOrNull(m.upper) !== null ? fmtMm(m.lower) + '–' + fmtMm(m.upper) : '';
  }

  function numOrRaw(v) {
    var n = Logic.parseNumber(v);
    return n === null ? v : n;
  }

  function buildPayload(form, now, uuidFn) {
    form = form || {};
    var d = now instanceof Date ? now : new Date();
    return {
      action: 'submit',
      recordId: typeof form.recordId === 'string' && form.recordId !== '' ? form.recordId : (uuidFn || newUuid)(),
      machine: form.machine,
      inspector: form.inspector,
      category: form.category,
      product: form.product,
      mold: Logic.normalizeText(form.mold),
      tempUpper: numOrRaw(form.tempUpper),
      tempLower1: numOrRaw(form.tempLower1),
      tempLower2: numOrRaw(form.tempLower2),
      tempLower3: numOrRaw(form.tempLower3),
      thicknessMin: numOrRaw(form.thicknessMin),
      thicknessMax: numOrRaw(form.thicknessMax),
      membraneMin: form.membraneMin === undefined || form.membraneMin === null ? '' : numOrRaw(form.membraneMin), // 3.7 期：新版一律帶（隱藏時為空字串）
      membraneMax: form.membraneMax === undefined || form.membraneMax === null ? '' : numOrRaw(form.membraneMax),
      defects: Array.isArray(form.defects) ? form.defects.slice() : [],
      judgment: form.judgment,
      abnormal: typeof form.abnormal === 'string' ? form.abnormal : '',
      measure: typeof form.measure === 'string' ? form.measure : '',
      clientTime: d.toISOString()
    };
  }

  // 回傳 validateSubmission 的錯誤（不含 recordId、clientTime，那兩項由程式產生）
  function formErrors(form, ctx, now) {
    var payload = buildPayload(form, now || new Date(), function () { return DUMMY_ID; });
    var r = Logic.validateSubmission(payload, ctx);
    return r.errors.filter(function (e) { return !IGNORED_FIELDS[e.field]; });
  }

  // 「最小值不能大於最大值」後端錯誤鍵固定為 thicknessMax；畫面上改標在使用者最後編輯的那一格
  function remapThicknessErrors(errors, lastEdited) {
    var target = lastEdited === 'thicknessMin' ? 'thicknessMin' : 'thicknessMax';
    var mtarget = lastEdited === 'membraneMin' ? 'membraneMin' : 'membraneMax'; // 3.7 期：防爆膜同樣處理
    return (Array.isArray(errors) ? errors : []).map(function (e) {
      if (isObject(e) && e.field === 'thicknessMax' && e.message === Logic.MIN_GT_MAX_MESSAGE) {
        return { field: target, message: e.message };
      }
      if (isObject(e) && e.field === 'membraneMax' && e.message === Logic.MIN_GT_MAX_MESSAGE) {
        return { field: mtarget, message: e.message };
      }
      return e;
    });
  }

  function missingFields(form, ctx) {
    var seen = {};
    formErrors(form, ctx).forEach(function (e) { seen[e.field] = true; });
    var out = FIELD_ORDER.filter(function (f) { return seen[f]; });
    Object.keys(seen).forEach(function (f) { if (out.indexOf(f) < 0) out.push(f); });
    return out;
  }

  function newForm(machine, uuidFn) {
    return {
      recordId: (uuidFn || newUuid)(),
      machine: machine,
      inspector: '',
      category: '',
      product: '',
      mold: '',
      tempUpper: '',
      tempLower1: '',
      tempLower2: '',
      tempLower3: '',
      thicknessMin: '',
      thicknessMax: '',
      membraneMin: '',
      membraneMax: '',
      defects: [],
      judgment: '',
      abnormal: '',
      measure: ''
    };
  }

  // 送出成功後的新表單：保留機台、人員、類別、模號；其餘清空；recordId 換新
  function resetForNext(form, uuidFn) {
    var f = newForm(form.machine, uuidFn);
    f.inspector = form.inspector;
    f.category = form.category;
    f.mold = form.mold;
    return f;
  }

  // ---------- 回應分類 ----------
  function classifyResponse(res) {
    if (!isObject(res)) return 'retry';
    if (res.ok === true) return 'ok';
    if (res.ok === false && Array.isArray(res.errors) && res.errors.length > 0) return 'rejected';
    return 'retry';
  }

  function rejectReason(res) {
    if (isObject(res)) {
      if (Array.isArray(res.errors) && res.errors.length > 0) {
        var msgs = res.errors.map(function (e) {
          return isObject(e) && typeof e.message === 'string' ? e.message : '';
        }).filter(Boolean);
        if (msgs.length > 0) return msgs.join('；');
      }
      if (typeof res.error === 'string' && res.error !== '') return res.error;
    }
    return '後端拒絕此紀錄';
  }

  // init 回應：'ok' | 'machine-error' | 'failed'
  function classifyInit(res) {
    if (!isObject(res)) return 'failed';
    if (res.ok === true && Array.isArray(res.inspectors) && Array.isArray(res.specs)) return 'ok';
    if (res.ok === false && typeof res.error === 'string' && res.error.indexOf(MACHINE_ERROR) >= 0) return 'machine-error';
    return 'failed';
  }

  // ---------- 網路 ----------
  // 回傳解析後的 JSON；網路錯誤、逾時、非 JSON 一律回 null
  async function requestJson(fetchFn, url, options, timeoutMs) {
    var timer = null;
    var opts = Object.assign({}, options);
    try {
      if (typeof AbortController === 'function') {
        var ctrl = new AbortController();
        opts.signal = ctrl.signal;
        timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 15000);
      }
      var resp = await fetchFn(url, opts);
      var text = await resp.text();
      return JSON.parse(text);
    } catch (e) {
      return null;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  function fetchInit(fetchFn, apiUrl, machine, timeoutMs) {
    var url = apiUrl + '?action=init&m=' + encodeURIComponent(machine);
    return requestJson(fetchFn, url, { method: 'GET' }, timeoutMs);
  }

  function postSubmit(fetchFn, apiUrl, payload, timeoutMs) {
    return requestJson(fetchFn, apiUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    }, timeoutMs);
  }

  // ---------- 快取 ----------
  function cacheKey(machine) { return PREFIX + 'cache:' + machine; }

  function loadCache(storage, machine) {
    var c = readJson(storage, cacheKey(machine));
    if (!isObject(c) || typeof c.savedAt !== 'number' || !isObject(c.init)) return null;
    if (classifyInit(c.init) !== 'ok') return null;
    return { savedAt: c.savedAt, init: c.init };
  }

  function saveCache(storage, machine, init, nowMs) {
    return writeJson(storage, cacheKey(machine), {
      savedAt: typeof nowMs === 'number' ? nowMs : Date.now(),
      init: init
    });
  }

  function dropCache(storage, machine) {
    removeKey(storage, cacheKey(machine));
  }

  // ---------- 上一筆溫度、上次人員 ----------
  function tempsKey(machine) { return PREFIX + 'temps:' + machine; }

  // 讀上一筆溫度。新格式 { tempUpper, tempLower1, tempLower2, tempLower3 }；
  // 舊格式 { tempUpper, tempLower }：3 點都以舊 tempLower 當「上一筆」提示。
  function lastTemps(storage, machine) {
    var empty = { tempUpper: null, tempLower1: null, tempLower2: null, tempLower3: null };
    var t = readJson(storage, tempsKey(machine));
    if (!isObject(t)) return empty;
    var out = { tempUpper: Logic.parseNumber(t.tempUpper), tempLower1: null, tempLower2: null, tempLower3: null };
    var legacy = ['tempLower1', 'tempLower2', 'tempLower3'].every(function (k) { return !(k in t); });
    if (legacy) {
      var old = Logic.parseNumber(t.tempLower);
      out.tempLower1 = old;
      out.tempLower2 = old;
      out.tempLower3 = old;
    } else {
      out.tempLower1 = Logic.parseNumber(t.tempLower1);
      out.tempLower2 = Logic.parseNumber(t.tempLower2);
      out.tempLower3 = Logic.parseNumber(t.tempLower3);
    }
    return out;
  }

  function saveLastTemps(storage, machine, form) {
    form = form || {};
    var u = Logic.parseNumber(form.tempUpper);
    var l1 = Logic.parseNumber(form.tempLower1);
    var l2 = Logic.parseNumber(form.tempLower2);
    var l3 = Logic.parseNumber(form.tempLower3);
    if (u === null || l1 === null || l2 === null || l3 === null) return false;
    return writeJson(storage, tempsKey(machine), { tempUpper: u, tempLower1: l1, tempLower2: l2, tempLower3: l3 });
  }

  // 上次登入的人員。3.3 期起存 { name, atMs }；仍讀得懂舊格式（純字串，沒有時間）。壞資料回 { name: '', atMs: null }
  function parseInspectorRecord(v) {
    if (typeof v === 'string') return { name: v, atMs: null };
    if (isObject(v) && typeof v.name === 'string') {
      return { name: v.name, atMs: typeof v.atMs === 'number' && isFinite(v.atMs) ? v.atMs : null };
    }
    return { name: '', atMs: null };
  }

  function loadInspectorRecord(storage) {
    return parseInspectorRecord(readJson(storage, INSPECTOR_KEY));
  }

  function loadInspector(storage) {
    return loadInspectorRecord(storage).name;
  }

  function saveInspector(storage, name, atMs) {
    return writeJson(storage, INSPECTOR_KEY, {
      name: name,
      atMs: typeof atMs === 'number' && isFinite(atMs) ? atMs : Date.now()
    });
  }

  // ---------- 3.3 期：選人員登入 ----------
  // 登入頁下拉選單的預設值：上次的人員在名單內才用，否則空字串（請選擇）
  function loginDefault(lastName, names) {
    return typeof lastName === 'string' && lastName !== '' && Array.isArray(names) && names.indexOf(lastName) >= 0 ? lastName : '';
  }

  // 「上次使用」的時間文字：今天 → 今天 HH:mm；其他 → M/D HH:mm；沒有時間 → 空字串（不顯示）
  function lastUsedText(atMs, nowMs) {
    if (typeof atMs !== 'number' || !isFinite(atMs)) return '';
    var d = new Date(atMs);
    var n = new Date(typeof nowMs === 'number' ? nowMs : Date.now());
    function p2(x) { return (x < 10 ? '0' : '') + x; }
    var hm = p2(d.getHours()) + ':' + p2(d.getMinutes());
    var same = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    return same ? '今天 ' + hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
  }

  // 使用者已填的項目數（機台、人員、recordId 等系統欄位不算）；空白字串不算
  var FILLED_TEXT_FIELDS = ['category', 'product', 'mold', 'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3',
    'thicknessMin', 'thicknessMax', 'membraneMin', 'membraneMax', 'judgment', 'abnormal', 'measure'];
  function filledCount(form) {
    if (!isObject(form)) return 0;
    var n = 0;
    FILLED_TEXT_FIELDS.forEach(function (k) {
      var v = form[k];
      if (typeof v === 'number' ? isFinite(v) : (typeof v === 'string' && v.trim() !== '')) n++;
    });
    if (Array.isArray(form.defects) && form.defects.length > 0) n++;
    return n;
  }

  // 草稿歸屬：草稿沒有 inspector 或與登入人員相同 → 'same'（照常還原）；不同 → 'other'（要先問）
  function draftOwnership(draftInspector, loginInspector) {
    if (typeof draftInspector !== 'string' || draftInspector === '') return 'same';
    return draftInspector === loginInspector ? 'same' : 'other';
  }

  // 草稿存檔時間（毫秒）；沒有或壞資料回 null。不刪除任何東西。
  function draftSavedAt(storage, machine) {
    var d = readJson(storage, draftKey(machine));
    return isObject(d) && typeof d.savedAtMs === 'number' && isFinite(d.savedAtMs) ? d.savedAtMs : null;
  }

  // 讀草稿原樣的 inspector（不套名單，人員被停用也看得到）；沒有回 ''
  function draftInspector(storage, machine) {
    var d = readJson(storage, draftKey(machine));
    return isObject(d) && isObject(d.form) && typeof d.form.inspector === 'string' ? d.form.inspector : '';
  }

  // 送出被退回時怎麼處理：錯誤含 inspector 欄位 → 'relogin'（回登入頁、保留內容）；其他 → 'inline'（照常在表單標錯）
  // 3.7 期：info.membraneRequired（後端回 membraneRequired:true）→ 'membraneRequired'（品名剛被加上防爆膜規格，補填後再送）
  function classifySubmitRejection(errors, info) {
    var list = Array.isArray(errors) ? errors : [];
    if (list.some(function (e) { return isObject(e) && e.field === 'inspector'; })) return 'relogin';
    if (correctedToOf(list) !== '') return 'corrected';
    if (isObject(info) && info.membraneRequired === true) return 'membraneRequired';
    return 'inline';
  }

  // 登入：把表單的檢查人員設為登入人員（回傳新物件，不改原表單）
  function applyLogin(form, inspector) {
    var f = {};
    Object.keys(form).forEach(function (k) { f[k] = form[k]; });
    f.inspector = inspector;
    return f;
  }

  // 佇列補送的 payload：複製後加 fromQueue:true（不改佇列內存的紀錄）
  function withFromQueue(payload) {
    var p = {};
    Object.keys(payload).forEach(function (k) { p[k] = payload[k]; });
    p.fromQueue = true;
    return p;
  }

  // 按「切換」：沒有任何已填內容 → 直接回登入頁；有 → 先問
  function switchPlan(form) {
    var n = filledCount(form);
    return { ask: n > 0, count: n };
  }

  // ± 計算。current 空白時以 last 為起點；都空白回 null
  function stepValue(current, last, delta) {
    var base = Logic.parseNumber(current);
    if (base === null) base = Logic.parseNumber(last);
    if (base === null) return null;
    return Math.round((base + delta) * 1e6) / 1e6;
  }

  // ---------- 待送佇列 ----------
  function createQueue(storage) {
    function load() {
      var arr = readJson(storage, QUEUE_KEY);
      if (!Array.isArray(arr)) return [];
      return arr.filter(function (e) {
        return isObject(e) && typeof e.id === 'string' && isObject(e.payload) &&
          (e.status === 'pending' || e.status === 'rejected');
      });
    }
    function save(arr) { return writeJson(storage, QUEUE_KEY, arr); }
    function count(status) {
      return load().filter(function (e) { return e.status === status; }).length;
    }
    return {
      list: function () { return load(); },
      // 回傳 true 表示已確實寫入（或已存在）；false 表示儲存失敗
      add: function (payload) {
        var arr = load();
        var id = payload.recordId;
        if (arr.some(function (e) { return e.id === id; })) return true;
        arr.push({ id: id, payload: payload, status: 'pending', reason: '' });
        return save(arr);
      },
      markRejected: function (id, reason) {
        var arr = load();
        arr.forEach(function (e) {
          if (e.id === id) { e.status = 'rejected'; e.reason = String(reason || ''); }
        });
        return save(arr);
      },
      remove: function (id) {
        return save(load().filter(function (e) { return e.id !== id; }));
      },
      pendingCount: function () { return count('pending'); },
      rejectedCount: function () { return count('rejected'); }
    };
  }

  var flushing = new WeakSet();

  // 依加入順序逐筆補送。同一 queue 同時只跑一個；某筆可重試失敗就停止本輪。
  async function flushQueue(queue, sendFn) {
    if (flushing.has(queue)) {
      return { sent: 0, rejected: 0, remaining: queue.pendingCount(), skipped: true };
    }
    flushing.add(queue);
    var sent = 0;
    var rejected = 0;
    try {
      var entries = queue.list().filter(function (e) { return e.status === 'pending'; });
      for (var i = 0; i < entries.length; i++) {
        var entry = entries[i];
        var res;
        try {
          res = await sendFn(withFromQueue(entry.payload));
        } catch (e) {
          res = null;
        }
        var kind = classifyResponse(res);
        if (kind === 'ok') {
          queue.remove(entry.id);
          sent++;
        } else if (kind === 'rejected') {
          queue.markRejected(entry.id, rejectReason(res));
          rejected++;
        } else {
          break;
        }
      }
    } finally {
      flushing.delete(queue);
    }
    return { sent: sent, rejected: rejected, remaining: queue.pendingCount() };
  }

  // ---------- 送出流程 ----------
  // 把後端拒絕的內容整理成 [{field, message}]；項目沒有訊息時，至少給一則通用訊息
  function rejectionErrors(res) {
    var out = [];
    if (isObject(res) && Array.isArray(res.errors)) {
      res.errors.forEach(function (e) {
        if (isObject(e) && typeof e.message === 'string' && e.message !== '') {
          var item = { field: typeof e.field === 'string' ? e.field : '', message: e.message };
          if (typeof e.correctedTo === 'string' && e.correctedTo !== '') item.correctedTo = e.correctedTo;
          out.push(item);
        }
      });
    }
    if (out.length === 0) {
      var why = isObject(res) && typeof res.error === 'string' && res.error !== '' ? res.error : '未提供原因';
      out.push({ field: '', message: '後端拒絕此紀錄：' + why });
    }
    return out;
  }

  // 送出一筆。sendFn(payload) 回傳解析後的回應（或 null）。
  // 'ok'：已寫入；'rejected'：驗證錯誤，不進佇列；'queued'：可重試錯誤，已進佇列；
  // 'queue-failed'：需要重試但本機也存不下（呼叫端不得重置表單）
  async function submitOrQueue(payload, sendFn, queue) {
    var res;
    try {
      res = await sendFn(payload);
    } catch (e) {
      res = null;
    }
    var kind = classifyResponse(res);
    if (kind === 'ok') return { kind: 'ok', errors: [] };
    if (kind === 'rejected') {
      var rej = { kind: 'rejected', errors: rejectionErrors(res) };
      if (isObject(res.correctedSpec) || isObject(res.productAliases) || res.membraneRequired === true) {
        rej.info = {};
        if (isObject(res.correctedSpec)) rej.info.correctedSpec = res.correctedSpec;
        if (isObject(res.productAliases)) rej.info.productAliases = res.productAliases;
        if (res.membraneRequired === true) {
          rej.info.membraneRequired = true;
          if (isObject(res.currentSpec)) rej.info.currentSpec = res.currentSpec;
        }
      }
      return rej;
    }
    if (!queue.add(payload)) return { kind: 'queue-failed', errors: [] };
    return { kind: 'queued', errors: [] };
  }

  // 成功（或已進佇列）後：記住上一筆溫度與人員、記下本機最近紀錄、刪草稿，回傳送出後的新表單
  function afterSuccess(form, storage, machine, uuidFn, nowMs) {
    saveLastTemps(storage, machine, form);
    saveInspector(storage, form.inspector, nowMs);
    saveLocalRecent(storage, machine, {
      recordId: form.recordId,
      atMs: typeof nowMs === 'number' ? nowMs : Date.now(),
      category: form.category,
      inspector: form.inspector,
      mold: Logic.normalizeText(form.mold),
      product: form.product,
      judgment: form.judgment
    });
    dropDraft(storage, machine);
    return resetForNext(form, uuidFn);
  }

  // ---------- 5 分鐘內的最近紀錄（提醒） ----------
  var RECENT_LOCAL_MAX = 5;
  var RECENT_MS = Logic.RECENT_MINUTES * 60000;
  var FUTURE_TOLERANCE_MS = 60000;

  function recentKey(machine) { return PREFIX + 'recent:' + machine; }

  function str(v) { return typeof v === 'string' ? v : ''; }

  function validLocalRecent(e) {
    return isObject(e) && typeof e.recordId === 'string' && e.recordId !== '' &&
      typeof e.atMs === 'number' && isFinite(e.atMs);
  }

  function loadLocalRecent(storage, machine) {
    var arr = readJson(storage, recentKey(machine));
    if (!Array.isArray(arr)) return [];
    return arr.filter(validLocalRecent).slice(0, RECENT_LOCAL_MAX);
  }

  // 新到舊，最多 5 筆；同一 recordId 只留一筆
  function saveLocalRecent(storage, machine, entry) {
    if (!validLocalRecent(entry)) return false;
    var clean = {
      recordId: entry.recordId, atMs: entry.atMs, category: str(entry.category), inspector: str(entry.inspector),
      mold: str(entry.mold), product: str(entry.product), judgment: str(entry.judgment)
    };
    var arr = loadLocalRecent(storage, machine).filter(function (e) { return e.recordId !== clean.recordId; });
    arr.unshift(clean);
    return writeJson(storage, recentKey(machine), arr.slice(0, RECENT_LOCAL_MAX));
  }

  function recentItem(ageMs, e) {
    return {
      ageMs: ageMs,
      minutesAgo: Math.max(0, Math.floor(ageMs / 60000)),
      category: str(e.category), inspector: str(e.inspector), mold: str(e.mold),
      product: str(e.product), judgment: str(e.judgment)
    };
  }

  // 合併伺服器與本機最近紀錄。
  // 線上：伺服器的紀錄 ＋ 本機還在待送佇列的紀錄；離線：只用本機紀錄（手機時間），忽略伺服器與 pendingIds。
  // 每個模號只留最新一筆，最多 2 筆。回傳 { title, items }；沒有就回 null。machine 只用於標題。
  function mergeRecent(serverRecent, localRecent, pendingIds, nowMs, online, machine) {
    var pending = {};
    var ids = pendingIds instanceof Set ? Array.from(pendingIds) : (Array.isArray(pendingIds) ? pendingIds : []);
    ids.forEach(function (id) { if (typeof id === 'string') pending[id] = true; });
    var cands = [];
    if (online) {
      (Array.isArray(serverRecent) ? serverRecent : []).forEach(function (e) {
        if (!isObject(e) || typeof e.minutesAgo !== 'number' || !isFinite(e.minutesAgo)) return;
        if (e.minutesAgo < 0 || e.minutesAgo > Logic.RECENT_MINUTES) return;
        if (str(e.mold).trim() === '' && str(e.inspector).trim() === '') return;
        cands.push(recentItem(e.minutesAgo * 60000, e));
      });
    }
    var seenId = {};
    (Array.isArray(localRecent) ? localRecent : []).forEach(function (e) {
      if (!validLocalRecent(e) || seenId[e.recordId] === true) return;
      seenId[e.recordId] = true;
      if (online && pending[e.recordId] !== true) return;
      var age = nowMs - e.atMs;
      if (age < -FUTURE_TOLERANCE_MS || age > RECENT_MS) return;
      cands.push(recentItem(age, e));
    });
    cands.sort(function (a, b) { return a.ageMs - b.ageMs; });
    var seenMold = {};
    var items = [];
    for (var i = 0; i < cands.length && items.length < 2; i++) {
      var key = Logic.normalizeText(cands[i].mold);
      if (seenMold[key] === true) continue;
      seenMold[key] = true;
      items.push({
        minutesAgo: cands[i].minutesAgo, category: cands[i].category, inspector: cands[i].inspector,
        mold: cands[i].mold, product: cands[i].product, judgment: cands[i].judgment
      });
    }
    if (items.length === 0) return null;
    var title = online
      ? (machine ? machine + ' ' : '') + '在 ' + Logic.RECENT_MINUTES + ' 分鐘內已有紀錄'
      : '這支手機 ' + Logic.RECENT_MINUTES + ' 分鐘內已送出';
    return { title: title, items: items };
  }

  // 提醒的一行文字：「3 分鐘前 ・ 測試員A ・ 巡檢 ・ 模號 X ・ OK」
  function recentLine(item) {
    var when = item.minutesAgo < 1 ? '不到 1 分鐘前' : item.minutesAgo + ' 分鐘前';
    return [when, item.inspector, item.category, '模號 ' + item.mold, item.judgment].join(' ・ ');
  }

  // ---------- 完成畫面 ----------
  function hasVal(v) { return v !== undefined && v !== null && v !== ''; }

  // 完成畫面的厚度：「最小 – 最大 mm」；兩者相等只顯示一個值。
  // 舊格式佇列內容（只有 thickness）顯示單一值；都沒有則空白。
  function thicknessText(p) {
    var lo = hasVal(p.thicknessMin) ? p.thicknessMin : (hasVal(p.thicknessMax) ? null : p.thickness);
    var hi = p.thicknessMax;
    if (hasVal(lo) && hasVal(hi)) {
      return (String(lo) === String(hi) ? String(lo) : String(lo) + ' – ' + String(hi)) + ' mm';
    }
    if (hasVal(lo)) return String(lo) + ' mm';
    if (hasVal(hi)) return String(hi) + ' mm';
    return '';
  }

  // 3.7 期：防爆膜「最小 – 最大 mm」（相等只顯示一個）；沒有值回空字串
  function membraneText(p) {
    var lo = p.membraneMin;
    var hi = p.membraneMax;
    if (hasVal(lo) && hasVal(hi)) return (String(lo) === String(hi) ? String(lo) : String(lo) + ' – ' + String(hi)) + ' mm';
    if (hasVal(lo)) return String(lo) + ' mm';
    if (hasVal(hi)) return String(hi) + ' mm';
    return '';
  }

  // 摘要表：依畫面順序；判定為 NG 的那格 ng = true。有防爆膜值時在厚度後多一列
  function buildSummary(payload) {
    var p = isObject(payload) ? payload : {};
    var thick = thicknessText(p);
    var mem = membraneText(p);
    var rows = [
      { label: '檢查人員', value: str(p.inspector), ng: false },
      { label: '類別', value: str(p.category), ng: false },
      { label: '品名', value: str(p.product), ng: false },
      { label: '模號', value: str(p.mold), ng: false },
      { label: '厚度', value: thick, ng: false }
    ];
    if (mem !== '') rows.push({ label: '防爆膜', value: mem, ng: false });
    rows.push({ label: '判定', value: str(p.judgment), ng: p.judgment === 'NG' });
    return rows;
  }

  function doneHeadline(machine, category, queued) {
    return machine + ' 本次' + (category === '首模' ? '首模' : '巡檢') + (queued ? '已存好' : '已記錄');
  }

  // ---------- 草稿 ----------
  var DRAFT_MAX_MS = 60 * 60000;

  function draftKey(machine) { return PREFIX + 'draft:' + machine; }

  function saveDraft(storage, machine, form, nowMs) {
    if (!isObject(form)) return false;
    return writeJson(storage, draftKey(machine), {
      savedAtMs: typeof nowMs === 'number' ? nowMs : Date.now(),
      form: form
    });
  }

  function dropDraft(storage, machine) {
    removeKey(storage, draftKey(machine));
  }

  function textField(v) {
    if (typeof v === 'string') return v;
    return typeof v === 'number' && isFinite(v) ? String(v) : '';
  }

  // 讀草稿。沒有、壞資料、超過 60 分鐘（含機台不符）回 null 並刪除。
  // ctx 有給時：品名不在清單、人員已停用就清空。回傳整理過的表單物件（recordId 沿用草稿的）。
  function loadDraft(storage, machine, nowMs, ctx, uuidFn) {
    var d = readJson(storage, draftKey(machine));
    if (d === null) {
      removeKey(storage, draftKey(machine));
      return null;
    }
    var age = nowMs - (isObject(d) ? d.savedAtMs : NaN);
    if (!isObject(d) || typeof d.savedAtMs !== 'number' || !isObject(d.form) ||
        !(age <= DRAFT_MAX_MS) || age < -FUTURE_TOLERANCE_MS ||
        (d.form.machine !== undefined && d.form.machine !== machine)) {
      dropDraft(storage, machine);
      return null;
    }
    var src = d.form;
    var f = newForm(machine, function () {
      return typeof src.recordId === 'string' && src.recordId !== '' ? src.recordId : (uuidFn || newUuid)();
    });
    f.inspector = textField(src.inspector);
    f.category = Logic.CATEGORIES.indexOf(src.category) >= 0 ? src.category : '';
    f.product = textField(src.product);
    if (ctx && ctx.aliases) f.product = resolveProductAlias(f.product, ctx.aliases).product;
    f.mold = textField(src.mold);
    f.tempUpper = textField(src.tempUpper);
    // 舊草稿（3.2 期以前）：tempLower → tempLower1、thickness → thicknessMin；其他新欄位空白
    var legacyDraft = ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']
      .every(function (k) { return !(k in src); });
    if (legacyDraft) {
      f.tempLower1 = textField(src.tempLower);
      f.thicknessMin = textField(src.thickness);
    } else {
      f.tempLower1 = textField(src.tempLower1);
      f.tempLower2 = textField(src.tempLower2);
      f.tempLower3 = textField(src.tempLower3);
      f.thicknessMin = textField(src.thicknessMin);
      f.thicknessMax = textField(src.thicknessMax);
    }
    f.membraneMin = textField(src.membraneMin); // 3.7 期；舊草稿沒有這兩格＝空白
    f.membraneMax = textField(src.membraneMax);
    f.judgment = Logic.JUDGMENTS.indexOf(src.judgment) >= 0 ? src.judgment : '';
    f.abnormal = textField(src.abnormal);
    f.measure = textField(src.measure);
    var seen = {};
    (Array.isArray(src.defects) ? src.defects : []).forEach(function (x) {
      if (typeof x === 'string' && Logic.DEFECTS.indexOf(x) >= 0) seen[x] = true;
    });
    f.defects = Logic.DEFECTS.filter(function (x) { return seen[x] === true; });
    if (ctx) {
      if (f.product !== '' && !(ctx.specs && Object.prototype.hasOwnProperty.call(ctx.specs, Logic.normalizeText(f.product)))) {
        f.product = '';
      }
      if (f.inspector !== '' && !(ctx.inspectors && ctx.inspectors.has(f.inspector))) f.inspector = '';
      // 以目前規格為準：品名沒有防爆膜規格就丟掉草稿的防爆膜值
      var ds = f.product !== '' && ctx.specs ? ctx.specs[Logic.normalizeText(f.product)] : null;
      if (!membraneVisible(ds)) { f.membraneMin = ''; f.membraneMax = ''; }
    }
    return f;
  }

  // 草稿是否有使用者新填的內容。人員、類別、模號是送出後保留下來的，不算（只剩這些時靜默還原）
  function draftHasContent(form) {
    if (!isObject(form)) return false;
    return ['product', 'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax', 'membraneMin', 'membraneMax', 'judgment', 'abnormal', 'measure']
      .some(function (k) { return typeof form[k] === 'string' && form[k] !== ''; }) ||
      (Array.isArray(form.defects) && form.defects.length > 0);
  }

  // ---------- 2.2 期：新增／更新品名規格 ----------
  var SPEC_FIELD_ORDER = ['product', 'lower', 'upper', 'membraneLower', 'membraneUpper', 'registrant', 'confirmUpdate'];

  // 新增畫面的初始狀態。keyword：搜尋框目前的關鍵字；inspector：檢查表單目前選的人員
  function newSpecDraft(keyword, inspector, uuidFn) {
    return {
      requestId: (uuidFn || newUuid)(),
      product: typeof keyword === 'string' ? keyword.trim() : '',
      lower: '',
      upper: '',
      membraneLower: '', // 3.7 期：選填；兩格都空＝沒有防爆膜
      membraneUpper: '',
      membraneTouched: false, // 使用者動過這兩格（沒動過才會帶入既有品名的現值）
      registrant: typeof inspector === 'string' ? inspector : '',
      confirmUpdate: false
    };
  }

  // 輸入到已存在的品名時，防爆膜兩格使用者沒動過 → 帶入現有防爆膜規格（沒有則空白）；動過的不覆蓋。回新草稿（沒變動回原物件）
  function specMembraneFill(draft, existing) {
    if (!isObject(draft) || draft.membraneTouched === true) return draft;
    var m = isObject(existing) ? membraneOf(existing) : null;
    var lo = m ? fmtMm(m.lower) : '';
    var up = m ? fmtMm(m.upper) : '';
    if (draft.membraneLower === lo && draft.membraneUpper === up) return draft;
    return Object.assign({}, draft, { membraneLower: lo, membraneUpper: up });
  }

  // 使用者改了防爆膜其中一格（field：membraneLower｜membraneUpper）：記為動過
  function onMembraneEdit(draft, field, value) {
    var next = Object.assign({}, draft, { membraneTouched: true });
    next[field] = typeof value === 'string' ? value : '';
    return next;
  }

  // 品名欄改變：回新狀態，內容一變就取消「確認更新」
  function onProductEdit(draft, value) {
    var v = typeof value === 'string' ? value : '';
    var next = Object.assign({}, draft, { product: v });
    if (v !== (draft ? draft.product : '')) next.confirmUpdate = false;
    return next;
  }

  // specs：init.specs 陣列，或 { 正規化品名: spec } 物件。inspectors（Set，選填）：沒給時只要求登錄人員非空
  function specsMap(specs) {
    var out = {};
    var list = Array.isArray(specs) ? specs : (isObject(specs) ? Object.keys(specs).map(function (k) { return specs[k]; }) : []);
    list.forEach(function (s) {
      if (isObject(s) && typeof s.product === 'string') {
        var k = Logic.normalizeText(s.product);
        if (k !== '') out[k] = s;
      }
    });
    return out;
  }

  function specDraftPayload(draft) {
    return {
      action: 'addSpec',
      requestId: draft.requestId,
      product: Logic.normalizeText(draft.product),
      lower: numOrRaw(draft.lower),
      upper: numOrRaw(draft.upper),
      membraneLower: numOrRaw(str(draft.membraneLower)), // 3.7 期：新版一律帶（空字串＝沒有）
      membraneUpper: numOrRaw(str(draft.membraneUpper)),
      registrant: draft.registrant,
      confirmUpdate: draft.confirmUpdate === true
    };
  }

  // 前端檢查。回 { errors:[{field,message}]（依畫面順序、每欄一則）, existing, changeWarn, normalized }
  // serverExisting（選填）：後端回報的既有規格；本機快取沒有該品名時也當作已存在
  function specAddCheck(draft, specs, inspectors, serverExisting) {
    draft = isObject(draft) ? draft : {};
    var map = specsMap(specs);
    if (isObject(serverExisting) && typeof serverExisting.product === 'string') {
      var sk = Logic.normalizeText(serverExisting.product);
      if (sk !== '' && sk === Logic.normalizeText(draft.product) && !Object.prototype.hasOwnProperty.call(map, sk)) {
        map[sk] = serverExisting;
      }
    }
    var inspectorSet = inspectors instanceof Set ? inspectors
      : new Set(typeof draft.registrant === 'string' && draft.registrant !== '' ? [draft.registrant] : []);
    var r = Logic.validateSpecAdd(specDraftPayload(Object.assign({}, draft, { requestId: DUMMY_ID })), { inspectors: inspectorSet, specs: map });
    var seen = {};
    var errors = [];
    r.errors.forEach(function (e) {
      if (e.field === 'requestId' || seen[e.field] === true) return;
      seen[e.field] = true;
      errors.push(e);
    });
    errors.sort(function (a, b) { return SPEC_FIELD_ORDER.indexOf(a.field) - SPEC_FIELD_ORDER.indexOf(b.field); });
    return {
      errors: errors,
      existing: r.existing,
      changeWarn: draft.confirmUpdate === true && r.warnings.length > 0,
      normalized: Logic.normalizeText(draft.product)
    };
  }

  function buildSpecPayload(draft) {
    return specDraftPayload(isObject(draft) ? draft : {});
  }

  // 'ok' | 'rejected' | 'needConfirm' | 'retry'。ok:false 且沒有 errors（伺服器錯誤、忙碌）一律 retry
  function classifySpecResponse(res) {
    if (!isObject(res)) return 'retry';
    if (res.ok === true) return 'ok';
    if (res.ok === false && Array.isArray(res.errors) && res.errors.length > 0) {
      var need = res.errors.some(function (e) { return isObject(e) && e.field === 'confirmUpdate'; });
      return need ? 'needConfirm' : 'rejected';
    }
    return 'retry';
  }

  function postSpec(fetchFn, apiUrl, payload, timeoutMs) {
    return postSubmit(fetchFn, apiUrl, payload, timeoutMs);
  }

  // 把新品名（或更新後的規格）併入 init，回新的 init（不改原物件）。品名用正規化鍵取代或加入。
  function mergeSpec(init, spec) {
    if (!isObject(init) || !isObject(spec) || typeof spec.product !== 'string') return init;
    var key = Logic.normalizeText(spec.product);
    var lower = Logic.parseNumber(spec.lower);
    var upper = Logic.parseNumber(spec.upper);
    if (key === '' || lower === null || upper === null) return init;
    var entry = {
      product: key,
      lower: lower,
      upper: upper,
      timestamp: typeof spec.timestamp === 'string' ? spec.timestamp : new Date().toISOString(),
      invalid: lower >= upper
    };
    var previous = null;
    var specs = (Array.isArray(init.specs) ? init.specs : []).filter(function (s) {
      var same = isObject(s) && typeof s.product === 'string' && Logic.normalizeText(s.product) === key;
      if (same) previous = s;
      return !same;
    });
    // 3.7 期：回應有 membrane 欄位就用它（null＝沒有）；沒有這個欄位（舊後端）保留原本的
    entry.membrane = Object.prototype.hasOwnProperty.call(spec, 'membrane') ? membraneOf(spec) : membraneOf(previous);
    specs.push(entry);
    return Object.assign({}, init, { specs: specs });
  }

  function fmtMm(n) {
    var t = String(n);
    var dot = t.indexOf('.');
    var dec = dot < 0 ? 0 : t.length - dot - 1;
    return Number(n).toFixed(Math.max(2, dec));
  }

  // 浮動提示：「已新增 XXX（1.10 – 1.30 mm）」；原本選了別的品名時加「，已改選」
  function specToast(spec, updated, switched, reenabled) {
    var s = isObject(spec) ? spec : {};
    var mem = membraneRangeText(membraneOf(s));
    return (reenabled === true ? '已重新啟用 ' : (updated ? '已更新 ' : '已新增 ')) + str(s.product) + '（' + fmtMm(s.lower) + ' – ' + fmtMm(s.upper) + ' mm' +
      (mem !== '' ? '・防爆膜 ' + mem : '') + '）' + (switched ? '，已改選' : '');
  }

  // 新增畫面是否有使用者輸入的內容（品名只要和進入時帶入的關鍵字不同、或填了上下限就算）
  function specDraftHasContent(draft, initialProduct) {
    if (!isObject(draft)) return false;
    var init = typeof initialProduct === 'string' ? initialProduct.trim() : '';
    return str(draft.product).trim() !== init || str(draft.lower).trim() !== '' || str(draft.upper).trim() !== '' ||
      (draft.membraneTouched === true && (str(draft.membraneLower).trim() !== '' || str(draft.membraneUpper).trim() !== ''));
  }

  // 新增畫面的歷史與返回鍵狀態轉換（純函式，app.js 只負責執行）。
  // state：{ leavingByCode: 程式自己要離開（已設旗標）, hasContent: 欄位有輸入 }
  // 程式自己要離開（儲存成功、〔放棄〕、離線畫面〔返回填寫〕、空白時〔取消〕）：設旗標並 history.back()
  // 已在離開中（旗標已設）就不再 history.back()，避免連續兩次跳出整頁
  function specNavLeave(state) {
    if (isObject(state) && state.leavingByCode === true) return { back: false, leavingByCode: true };
    return { back: true, leavingByCode: true };
  }

  // 儲存成功（含 duplicate）後的結果。select：使用者仍在新增畫面才改選該品名；已放棄則只併入清單、不改選。
  // 回傳 { init, product, toast }；回應內容不合理時回 null
  function applySpecResult(init, currentProduct, res, payload, select) {
    var key = Logic.normalizeText(payload.product);
    var hadBefore = Object.prototype.hasOwnProperty.call(buildCtx(init).specs, key);
    var spec = isObject(res.spec) ? res.spec : {
      product: key, lower: payload.lower, upper: payload.upper, timestamp: new Date().toISOString(),
      membrane: Logic.parseMembraneCells(payload.membraneLower, payload.membraneUpper).membrane
    };
    var merged = mergeSpec(init, spec);
    if (merged === init) return null;
    var updated = res.updated === true || (res.duplicate === true && hadBefore);
    var name = Logic.normalizeText(spec.product);
    var cur = typeof currentProduct === 'string' ? currentProduct : '';
    var switched = select === true && cur !== '' && Logic.normalizeText(cur) !== name;
    var entry = buildCtx(merged).specs[name] || spec;
    return {
      init: merged,
      product: select === true ? name : cur,
      toast: specToast(entry, updated, switched, res.reenabled === true)
    };
  }

  // popstate：旗標為真 → 只回表單並清旗標，不確認；返回鍵＋有內容 → 顯示確認並立刻補 pushState；返回鍵＋空白 → 回表單
  function specNavOnPop(state) {
    var st = isObject(state) ? state : {};
    if (st.leavingByCode === true) return { show: 'form', leavingByCode: false };
    if (st.hasContent === true) return { confirm: true, push: true, leavingByCode: false };
    return { show: 'form', leavingByCode: false };
  }

  // ---------- 2.3 期：品名全螢幕選單 ----------
  var RECENT_PRODUCTS_LIMIT = 3;
  var PICK_SCREEN = 'productPick';
  var FORM_SCREEN = 'formMain'; // 3.3 期：進入填寫頁時推一層歷史，返回鍵＝切換人員
  var PICK_RECENT_TITLE = '這台機台最近用過';

  function specText(s) {
    if (s.invalid === true) return '規格有誤';
    var lo = Logic.parseNumber(s.lower);
    var up = Logic.parseNumber(s.upper);
    if (lo === null || up === null || lo >= up) return '規格有誤';
    return fmtMm(lo) + '–' + fmtMm(up);
  }

  function pickerItem(s) {
    var text = specText(s);
    return { product: s.product, specText: text, invalid: text === '規格有誤' };
  }

  function specList(specs) {
    return (Array.isArray(specs) ? specs : []).filter(function (s) { return isObject(s) && typeof s.product === 'string' && s.product !== ''; });
  }

  // 選單內容。recent：品名字串或 { product } 的陣列（已合併，見 mergeRecentProducts）。
  // 無搜尋字 → 最近用過組（可無）＋全部組；有搜尋字 → 單一結果組。清單一律用 naturalCompare 排序。
  // 回 { groups:[{ key, title, items:[{ product, specText, invalid }] }], count, empty }
  function pickerItems(specs, query, recent) {
    var list = specList(specs);
    var q = typeof query === 'string' ? query : '';
    if (Logic.normalizeText(q) !== '') {
      var found = searchProducts(list, q, Infinity).sort(function (a, b) { return Logic.naturalCompare(a.product, b.product); });
      return {
        groups: [{ key: 'found', title: '找到 ' + found.length + ' 筆', items: found.map(pickerItem) }],
        count: found.length,
        empty: found.length === 0
      };
    }
    var all = list.slice().sort(function (a, b) { return Logic.naturalCompare(a.product, b.product); });
    var groups = [];
    var map = specsMap(list);
    var seen = {};
    var recentItems = [];
    (Array.isArray(recent) ? recent : []).forEach(function (r) {
      var name = typeof r === 'string' ? r : (isObject(r) && typeof r.product === 'string' ? r.product : '');
      var k = Logic.normalizeText(name);
      if (k === '' || seen[k] === true || !Object.prototype.hasOwnProperty.call(map, k)) return;
      seen[k] = true;
      recentItems.push(pickerItem(map[k]));
    });
    if (recentItems.length > 0) groups.push({ key: 'recent', title: PICK_RECENT_TITLE, items: recentItems });
    groups.push({ key: 'all', title: '全部品名（共 ' + all.length + ' 筆）', items: all.map(pickerItem) });
    return { groups: groups, count: all.length, empty: all.length === 0 };
  }

  // 合併後端 init.recentProducts（[{ product, timestamp }]）與本機紀錄（[{ product, atMs }]）。
  // 依時間新到舊；無時間者排後；去重（normalizeText）；排除不在目前規格清單的品名；最多 limit 筆。
  // 回傳規格清單中的品名字串陣列。
  function mergeRecentProducts(server, local, specs, limit, aliases) {
    var max = typeof limit === 'number' && limit >= 0 ? Math.floor(limit) : RECENT_PRODUCTS_LIMIT;
    var map = specsMap(specs);
    var cands = [];
    function add(name, t, order) {
      if (typeof name !== 'string') return;
      if (aliases) name = resolveProductAlias(name, aliases).product;
      var k = Logic.normalizeText(name);
      if (k === '' || !Object.prototype.hasOwnProperty.call(map, k)) return;
      cands.push({ key: k, t: t, order: order });
    }
    (Array.isArray(local) ? local : []).forEach(function (e, i) {
      if (!isObject(e)) return;
      var t = typeof e.atMs === 'number' && isFinite(e.atMs) ? e.atMs : NaN;
      add(e.product, t, i);
    });
    (Array.isArray(server) ? server : []).forEach(function (e, i) {
      if (!isObject(e)) return;
      add(e.product, Date.parse(e.timestamp), 1000 + i);
    });
    cands.sort(function (a, b) {
      var an = isFinite(a.t);
      var bn = isFinite(b.t);
      if (an !== bn) return an ? -1 : 1;
      if (an && a.t !== b.t) return b.t - a.t;
      return a.order - b.order;
    });
    var seen = {};
    var out = [];
    for (var i = 0; i < cands.length && out.length < max; i++) {
      if (seen[cands[i].key] === true) continue;
      seen[cands[i].key] = true;
      out.push(map[cands[i].key].product);
    }
    return out;
  }

  // 品名按鈕的文字。空 → 提示；不在清單 → 「（已不在清單）」且算缺漏
  function productButtonText(product, specs) {
    var p = typeof product === 'string' ? product : '';
    if (Logic.normalizeText(p) === '') return { text: '點此選擇品名', placeholder: true, missing: false };
    var map = specsMap(specs);
    if (!Object.prototype.hasOwnProperty.call(map, Logic.normalizeText(p))) {
      return { text: p + '（已不在清單）', placeholder: false, missing: true };
    }
    return { text: p, placeholder: false, missing: false };
  }

  // 清單更新後對帳目前品名：已選的品名不在清單 → 移到 stale；stale 的品名又出現在清單 → 還原成清單中的寫法。
  // 回 { product, stale, changed }
  function reconcileProduct(product, stale, specs) {
    var map = specsMap(specs);
    var p = typeof product === 'string' ? product : '';
    var st = typeof stale === 'string' ? stale : '';
    if (p !== '') {
      if (Object.prototype.hasOwnProperty.call(map, Logic.normalizeText(p))) return { product: p, stale: '', changed: false };
      return { product: '', stale: p, changed: true };
    }
    var k = Logic.normalizeText(st);
    if (k !== '' && Object.prototype.hasOwnProperty.call(map, k)) return { product: map[k].product, stale: '', changed: true };
    return { product: '', stale: st, changed: false };
  }

  // 選單的歷史與返回鍵（比照新增畫面）。state：{ leavingByCode, open, target }
  // 程式自己要關閉（選了一列、按 ✕、Esc）：設旗標並 history.back()；已在關閉中就不再 back（重入防護）
  function pickNavLeave(state) {
    if (isObject(state) && state.leavingByCode === true) return { back: false, leavingByCode: true };
    return { back: true, leavingByCode: true };
  }

  // popstate：選單開著 → 直接關閉（無內容需確認）並清旗標；
  // 選單沒開卻回到 productPick 的歷史（前進鍵）→ 不重新開啟，清掉那一層（replaceState(null)）
  function pickNavOnPop(state) {
    var st = isObject(state) ? state : {};
    if (st.open === true) return { close: true, leavingByCode: false };
    if (st.target === PICK_SCREEN) return { close: false, reopen: false, clean: true, leavingByCode: false };
    return { close: false, reopen: false, clean: false, leavingByCode: false };
  }

  // 重新整理後 history.state 可能殘留 productPick／specAdd，啟動時要清掉
  function isStaleNavState(state) {
    return isObject(state) && (state.screen === PICK_SCREEN || state.screen === 'specAdd' || state.screen === FORM_SCREEN || isMgrNavScreen(state.screen));
  }

  // ---------- 3.4 期：品名規格管理 ----------
  var MGR_SCREEN = 'specMgr';
  var MGR_DETAIL_SCREEN = 'specMgrDetail';
  var MGR_PANEL_SCREEN = 'specMgrPanel';

  var MGR_CORRECT_SCREEN = 'specMgrCorrect'; // 3.6 期：歷史層級 3（詳細頁之上）
  var MGR_CONFIRM_SCREEN = 'specMgrConfirm'; // 3.6 期：歷史層級 4

  function isMgrNavScreen(name) {
    return name === MGR_SCREEN || name === MGR_DETAIL_SCREEN || name === MGR_PANEL_SCREEN ||
      name === MGR_CORRECT_SCREEN || name === MGR_CONFIRM_SCREEN;
  }

  function fetchSpecList(fetchFn, apiUrl, timeoutMs) {
    return requestJson(fetchFn, apiUrl + '?action=specList', { method: 'GET' }, timeoutMs);
  }

  // 'ok' | 'failed'
  function classifySpecList(res) {
    return isObject(res) && res.ok === true && Array.isArray(res.specs) ? 'ok' : 'failed';
  }

  function finiteOrNull(v) {
    return typeof v === 'number' && isFinite(v) ? v : null;
  }

  // 整理後端回傳的完整清單：丟掉格式不對的項目，補齊欄位，品名自然排序
  function normalizeCatalog(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (s) {
      if (!isObject(s) || typeof s.product !== 'string' || s.product === '') return;
      var lower = finiteOrNull(s.lower);
      var upper = finiteOrNull(s.upper);
      if (lower === null || upper === null) return;
      var history = [];
      (Array.isArray(s.history) ? s.history : []).forEach(function (h) {
        if (!isObject(h)) return;
        var hl = {
          timestamp: str(h.timestamp), lower: finiteOrNull(h.lower), upper: finiteOrNull(h.upper),
          membrane: membraneOf(h), registrant: str(h.registrant), status: str(h.status)
        };
        if (typeof h.origin === 'string' && h.origin !== '') hl.origin = h.origin; // 3.6 期：併入的舊品名歷史
        if (typeof h.mode === 'string') hl.mode = h.mode;
        if (typeof h.count === 'number' && isFinite(h.count)) hl.count = h.count;
        history.push(hl);
      });
      var entry = {
        product: s.product, lower: lower, upper: upper, timestamp: str(s.timestamp), registrant: str(s.registrant),
        disabled: s.disabled === true, invalid: s.invalid === true || lower >= upper, history: history,
        membrane: membraneOf(s)
      };
      if (s.membraneInvalid === true) entry.membraneInvalid = true;
      var alerts = (Array.isArray(s.alerts) ? s.alerts : []).filter(function (a) { return typeof a === 'string' && a !== ''; });
      if (alerts.length > 0) entry.alerts = alerts; // 3.6 期：舊品名後來又出現新列的警示
      out.push(entry);
    });
    out.sort(function (a, b) { return Logic.naturalCompare(a.product, b.product); });
    return out;
  }

  // 台灣時間（UTC+8）的月、日、時、分；無法解析回 null
  function taipeiParts(ts) {
    var ms = typeof ts === 'string' ? Date.parse(ts) : NaN;
    if (!isFinite(ms)) return null;
    var d = new Date(ms + 8 * 3600 * 1000);
    return { m: d.getUTCMonth() + 1, d: d.getUTCDate(), hh: d.getUTCHours(), mm: d.getUTCMinutes() };
  }
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function mdText(ts) {
    var t = taipeiParts(ts);
    return t ? t.m + '/' + t.d : '';
  }
  function mdHmText(ts) {
    var t = taipeiParts(ts);
    return t ? t.m + '/' + t.d + ' ' + p2(t.hh) + ':' + p2(t.mm) : '';
  }

  function rangeText(item) {
    return specText(item);
  }

  // 管理清單分組。query：搜尋字（沿用品名選單的正規化與包含比對）。
  // 回 { active:[{product, rangeText, dateText, invalid, disabled}], disabled:[…], activeTotal, disabledTotal, expandDisabled, empty }
  // 搜尋時命中停用品名 → expandDisabled（停用區要展開）
  function mgrGroups(catalog, query) {
    var list = normalizeCatalog(catalog);
    var q = Logic.normalizeText(typeof query === 'string' ? query : '');
    var hit = list.filter(function (s) { return q === '' || Logic.normalizeText(s.product).indexOf(q) >= 0; });
    function view(s) {
      var t = rangeText(s);
      return { product: s.product, rangeText: t, dateText: mdText(s.timestamp), invalid: t === '規格有誤', disabled: s.disabled };
    }
    var active = hit.filter(function (s) { return !s.disabled; }).map(view);
    var disabled = hit.filter(function (s) { return s.disabled; }).map(view);
    return {
      active: active,
      disabled: disabled,
      activeTotal: list.filter(function (s) { return !s.disabled; }).length,
      disabledTotal: list.filter(function (s) { return s.disabled; }).length,
      expandDisabled: q !== '' && disabled.length > 0,
      empty: hit.length === 0
    };
  }

  // 成功後先用回應的 spec 立刻更新清單中那一列（含停用、重新啟用移到對應分組）。這份資料只是暫時的：
  // 變更紀錄不補，時間戳記取自回應，所以重新讀取完成前不得拿來當 baseTimestamp（呼叫端要擋）。回新陣列，不改原物件
  function patchCatalog(catalog, op, spec) {
    var list = normalizeCatalog(catalog);
    if (!isObject(spec) || typeof spec.product !== 'string') return list;
    var lower = finiteOrNull(Logic.parseNumber(spec.lower));
    var upper = finiteOrNull(Logic.parseNumber(spec.upper));
    if (lower === null || upper === null) return list;
    var key = Logic.normalizeText(spec.product);
    var found = false;
    var out = list.map(function (s) {
      if (Logic.normalizeText(s.product) !== key) return s;
      found = true;
      var upd = Object.assign({}, s, {
        lower: lower, upper: upper, timestamp: str(spec.timestamp), registrant: str(spec.registrant),
        disabled: op === 'disable', invalid: lower >= upper
      });
      if (Object.prototype.hasOwnProperty.call(spec, 'membrane')) { upd.membrane = membraneOf(spec); delete upd.membraneInvalid; }
      return upd;
    });
    if (!found) {
      out.push({ product: key, lower: lower, upper: upper, timestamp: str(spec.timestamp), registrant: str(spec.registrant),
        disabled: op === 'disable', invalid: lower >= upper, history: [], membrane: membraneOf(spec) });
    }
    out.sort(function (a, b) { return Logic.naturalCompare(a.product, b.product); });
    return out;
  }

  // 清單「已停用」區的展開狀態（每次重繪都套用）：有關鍵字且停用區有命中 → 展開；
  // 使用者手動收合後，在關鍵字改變前維持收合。s：{ query, lastQuery, expand, manual, open }
  function disabledAreaState(s) {
    var st = isObject(s) ? s : {};
    var manual = st.query !== st.lastQuery ? false : st.manual === true;
    var open = st.open === true;
    if (st.expand === true && !manual) open = true;
    return { open: open, manual: manual };
  }

  function findCatalogItem(catalog, product) {
    var k = Logic.normalizeText(typeof product === 'string' ? product : '');
    if (k === '') return null;
    var list = normalizeCatalog(catalog);
    for (var i = 0; i < list.length; i++) if (Logic.normalizeText(list[i].product) === k) return list[i];
    return null;
  }

  // 詳細頁的修改草稿：兩格預填目前值；requestId 每次開頁、或內容一變就換新
  function newActionDraft(item, uuidFn) {
    var m = membraneOf(item);
    return {
      requestId: (uuidFn || newUuid)(), lower: fmtMm(item.lower), upper: fmtMm(item.upper),
      membraneLower: m ? fmtMm(m.lower) : '', membraneUpper: m ? fmtMm(m.upper) : '',
      membraneClear: false // 防爆膜規格有誤時，使用者按「清除」→ 明確清空
    };
  }

  // 防爆膜某一格是否和目前規格不同（沒有防爆膜：有填就算改；有：無法解析也算改）
  function membraneCellChanged(cur, raw) {
    var blank = str(raw).trim() === '';
    if (cur === null) return !blank;
    var n = Logic.parseNumber(raw);
    return n === null || n !== cur;
  }

  // 哪些格子和目前規格不同（輸入無法解析也算改過）。回 { lower, upper, any }
  function specFieldChanges(item, draft) {
    var d = isObject(draft) ? draft : {};
    var lo = Logic.parseNumber(d.lower);
    var up = Logic.parseNumber(d.upper);
    var cl = lo === null || lo !== item.lower;
    var cu = up === null || up !== item.upper;
    var m = membraneOf(item);
    var ml = membraneCellChanged(m ? m.lower : null, d.membraneLower);
    var mu = membraneCellChanged(m ? m.upper : null, d.membraneUpper);
    if (item.membraneInvalid === true && d.membraneClear === true) { ml = true; mu = true; }
    return { lower: cl, upper: cu, membraneLower: ml, membraneUpper: mu, any: cl || cu || ml || mu };
  }

  // 防爆膜的差異列（一行）：「防爆膜 沒有 → 0.25 – 0.40」「防爆膜 0.25 – 0.40 → 沒有」「防爆膜 0.25 – 0.40（不變）」。
  // 目前沒有、也沒打算加（沒有改）→ null（不列）
  function membraneRangeSpaced(m) {
    return m ? fmtMm(m.lower) + ' – ' + fmtMm(m.upper) : '沒有';
  }
  function membraneDiffLine(item, d, changed) {
    var cur = membraneOf(item);
    if (!changed && cur === null) return null;
    var lo = Logic.parseNumber(d.membraneLower);
    var up = Logic.parseNumber(d.membraneUpper);
    var blank = str(d.membraneLower).trim() === '' && str(d.membraneUpper).trim() === '';
    var shown;
    if (blank) shown = '沒有';
    else if (lo !== null && up !== null) shown = fmtMm(lo) + ' – ' + fmtMm(up);
    else shown = (str(d.membraneLower).trim() || '？') + ' – ' + (str(d.membraneUpper).trim() || '？');
    var label = '防爆膜';
    return {
      field: 'membrane', label: label, changed: changed === true,
      text: changed ? label + ' ' + membraneRangeSpaced(cur) + ' → ' + shown : label + ' ' + membraneRangeSpaced(cur) + '（不變）'
    };
  }

  // 詳細頁確認面板的警告（簡報 §2.2）：防爆膜 有 → 沒有 → 「移除後，填這個品名不再要求防爆膜」；其他情況沒有
  // （產品厚度與防爆膜的 20% 比例警告在詳細頁確認面板本來就沒有）
  function specConfirmWarnings(item, draft) {
    var d = isObject(draft) ? draft : {};
    var removing = membraneOf(item) !== null && str(d.membraneLower).trim() === '' && str(d.membraneUpper).trim() === '';
    return removing ? ['移除後，填這個品名不再要求防爆膜'] : [];
  }

  // 範圍文字不從中間斷行：數字之間的「 – 」與數字後的「 mm」、「–」前後換成不斷行的空白／接合符
  function noBreakRanges(text) {
    return String(text === undefined || text === null ? '' : text)
      .replace(/(\d) – (?=\d)/g, '$1\u00a0–\u00a0')
      .replace(/(\d)–(?=\d)/g, '$1\u2060–\u2060')
      .replace(/(\d) mm/g, '$1\u00a0mm');
  }

  // 確認面板的差異列表：改過的在前。[{ field, label, changed, text }]
  function specDiffLines(item, draft) {
    var ch = specFieldChanges(item, draft);
    var d = isObject(draft) ? draft : {};
    function line(field, label, oldV, raw, changed) {
      var nv = Logic.parseNumber(raw);
      var shown = nv === null ? String(raw == null ? '' : raw).trim() : fmtMm(nv);
      return {
        field: field, label: label, changed: changed,
        text: changed ? label + ' ' + fmtMm(oldV) + ' → ' + shown : label + ' ' + fmtMm(oldV) + '（不變）'
      };
    }
    var lines = [
      line('lower', '下限', item.lower, d.lower, ch.lower),
      line('upper', '上限', item.upper, d.upper, ch.upper)
    ];
    var mline = membraneDiffLine(item, d, ch.membraneLower || ch.membraneUpper);
    if (mline !== null) lines.push(mline);
    return lines.filter(function (l) { return l.changed; }).concat(lines.filter(function (l) { return !l.changed; }));
  }

  // 「M/D HH:mm 由 ○○ 更新」；沒有登錄人員 → 「M/D HH:mm　人員未記錄」
  function updatedByText(item) {
    var when = mdHmText(item.timestamp);
    return item.registrant !== '' ? when + ' 由 ' + item.registrant + ' 更新' : when + '　人員未記錄';
  }

  // 已停用橫幅：「已停用・M/D 由 ○○ 停用」
  function disabledBannerText(item) {
    var who = item.registrant !== '' ? ' 由 ' + item.registrant + ' 停用' : '（人員未記錄）';
    return '已停用・' + mdText(item.timestamp) + who;
  }

  // 變更紀錄的一行：{ when, range, who, tag }；tag：停用列為「停用」，其他非空白的狀態原樣顯示，使用中為空字串
  function historyLine(h) {
    var lo = finiteOrNull(h.lower);
    var up = finiteOrNull(h.upper);
    var line = {
      when: mdHmText(h.timestamp),
      range: lo !== null && up !== null ? fmtMm(lo) + '–' + fmtMm(up) : '',
      who: str(h.registrant) !== '' ? str(h.registrant) : '人員未記錄',
      tag: str(h.status),
      membrane: membraneOf(h) ? '防爆膜 ' + membraneRangeText(membraneOf(h)) : '防爆膜：沒有' // 3.7 期
    };
    var note = historyNote(h);
    if (note !== '') line.note = note;
    return line;
  }

  // 前端驗證（與後端同一套規則）。op：update｜enable（disable 不看上下限）。
  // 回 [{ field, message }]（每欄一則，lower、upper 的順序）。item 為目前規格（含 disabled）
  function specActionCheck(op, draft, item, inspectors, registrant) {
    var d = isObject(draft) ? draft : {};
    var sp = {};
    sp[Logic.normalizeText(item.product)] = {
      product: item.product, lower: item.lower, upper: item.upper, timestamp: item.timestamp,
      disabled: item.disabled === true, registrant: item.registrant, invalid: item.invalid === true,
      membrane: membraneOf(item)
    };
    if (item.membraneInvalid === true) sp[Logic.normalizeText(item.product)].membraneInvalid = true;
    var r = Logic.validateSpecAction({
      requestId: DUMMY_ID, op: op, product: item.product, registrant: registrant, baseTimestamp: item.timestamp,
      lower: d.lower, upper: d.upper, membraneLower: str(d.membraneLower), membraneUpper: str(d.membraneUpper)
    }, { inspectors: inspectors instanceof Set ? inspectors : new Set([registrant]), specs: sp });
    var seen = {};
    var out = [];
    r.errors.forEach(function (e) {
      if (e.field === 'requestId' || seen[e.field] === true) return;
      seen[e.field] = true;
      out.push(e);
    });
    return out;
  }

  function buildSpecActionPayload(op, item, draft, registrant) {
    var p = {
      action: 'specAction',
      requestId: draft.requestId,
      op: op,
      product: item.product,
      registrant: registrant,
      baseTimestamp: item.timestamp
    };
    if (op !== 'disable') {
      p.lower = numOrRaw(draft.lower);
      p.upper = numOrRaw(draft.upper);
      p.membraneLower = numOrRaw(str(draft.membraneLower)); // 3.7 期：新版一律帶（空字串＝沒有）
      p.membraneUpper = numOrRaw(str(draft.membraneUpper));
    }
    return p;
  }

  // specAction 回應分類：'ok' | 'stale'（規格已被別人更新）| 'rejected'（驗證錯誤等，有 errors）| 'retry'（網路錯誤、逾時、伺服器錯誤）
  function classifySpecActionResponse(res) {
    if (!isObject(res)) return 'retry';
    if (res.ok === true) return 'ok';
    if (res.ok === false && Array.isArray(res.errors) && res.errors.length > 0) {
      return res.errors.some(function (e) { return isObject(e) && e.field === 'stale'; }) ? 'stale' : 'rejected';
    }
    return 'retry';
  }

  // 把驗證錯誤分成可標在欄位上的（lower、upper）和一般訊息
  function partitionActionErrors(errors) {
    var fields = {};
    var general = [];
    (Array.isArray(errors) ? errors : []).forEach(function (e) {
      if (!isObject(e) || typeof e.message !== 'string' || e.message === '') return;
      if (e.field === 'lower' || e.field === 'upper' || e.field === 'membraneLower' || e.field === 'membraneUpper') { if (!fields[e.field]) fields[e.field] = e.message; }
      else if (general.indexOf(e.message) < 0) general.push(e.message);
    });
    return { fields: fields, general: general };
  }

  var ACTION_TOAST = { update: '已更新 ', disable: '已停用 ', enable: '已重新啟用 ' };

  // 修改、停用、重新啟用成功後：更新填表用的規格（init）與目前選的品名。
  // 回 { init, product, clearedProduct, toast }；product 是填表目前該選的品名（被停用的就清成空字串）
  function applySpecActionResult(init, formProduct, op, res, payload) {
    var key = Logic.normalizeText(payload.product);
    var cur = typeof formProduct === 'string' ? formProduct : '';
    var name = str(payload.product);
    var nextInit = init;
    var cleared = false;
    var toast;
    if (op === 'disable') {
      var specs = (isObject(init) && Array.isArray(init.specs) ? init.specs : []).filter(function (s) {
        return !(isObject(s) && typeof s.product === 'string' && Logic.normalizeText(s.product) === key);
      });
      nextInit = isObject(init) ? Object.assign({}, init, { specs: specs }) : init;
      cleared = cur !== '' && Logic.normalizeText(cur) === key;
      toast = cleared ? name + ' 已停用，請重新選擇品名' : '已停用 ' + name;
    } else {
      var spec = isObject(res) && isObject(res.spec) ? res.spec : {
        product: key, lower: payload.lower, upper: payload.upper, timestamp: new Date().toISOString(),
        membrane: Logic.parseMembraneCells(payload.membraneLower, payload.membraneUpper).membrane
      };
      var merged = mergeSpec(init, spec);
      if (merged !== init) nextInit = merged;
      var entry = buildCtx(nextInit).specs[key] || spec;
      var memTxt = membraneRangeText(membraneOf(entry));
      toast = ACTION_TOAST[op] + name + '（' + fmtMm(entry.lower) + ' – ' + fmtMm(entry.upper) + ' mm' + (memTxt !== '' ? '・防爆膜 ' + memTxt : '') + '）';
    }
    return { init: nextInit, product: cleared ? '' : cur, clearedProduct: cleared, toast: toast };
  }

  // 管理畫面的歷史與返回鍵（純函式，app.js 只負責執行）。
  // state：{ view: 'list'|'detail', panel: bool（確認面板開著）, dirty: bool（詳細頁有未儲存修改）}
  // 使用者按返回鍵（歷史已退一層）：
  //   面板開著 → 關面板（等同取消）；詳細頁有未儲存修改 → 補回歷史並問「放棄修改？」；詳細頁 → 回清單；清單 → 離開管理畫面回填寫頁
  function mgrNavOnPop(state) {
    var st = isObject(state) ? state : {};
    if (st.view === 'confirm' && st.sending === true) return { action: 'stay', push: true }; // 送出中：補回剛退掉的那一層，不離開
    if (st.view === 'confirm') return { action: 'toCorrect' };
    if (st.view === 'correct') return { action: 'toDetail' };
    if (st.panel === true) return { action: 'closePanel' };
    if (st.view === 'detail') {
      if (st.dirty === true) return { action: 'confirmDiscard', push: true };
      return { action: 'toList' };
    }
    return { action: 'exit' };
  }

  // 歷史層級：填寫頁 0、清單 1、詳細頁 2、面板 3；其他（含沒有狀態）-1
  function mgrLayerDepth(screenName) {
    if (screenName === MGR_CORRECT_SCREEN) return 3;
    if (screenName === MGR_CONFIRM_SCREEN) return 4;
    return screenName === FORM_SCREEN ? 0 : screenName === MGR_SCREEN ? 1 : screenName === MGR_DETAIL_SCREEN ? 2 : screenName === MGR_PANEL_SCREEN ? 3 : -1;
  }

  // popstate 是「退一層」還是「前進鍵」：落點層級大於等於目前畫面的層級 → 前進（呼叫端要立刻退回去，不顯示任何東西）
  // state：{ view, panel }；landed：popstate 落點的 history.state.screen
  function mgrPopKind(state, landed) {
    var st = isObject(state) ? state : {};
    var cur = st.panel === true ? 3 : (st.view === 'confirm' ? 4 : (st.view === 'correct' ? 3 : (st.view === 'detail' ? 2 : 1)));
    var d = mgrLayerDepth(landed);
    return d >= cur ? 'forward' : 'back';
  }

  // 程式自己要退一層歷史（儲存成功、〔取消〕等）：已有退一層在進行就不再 back（重入防護）
  function mgrNavLeave(state) {
    if (isObject(state) && state.pending === true) return { back: false, pending: true };
    return { back: true, pending: true };
  }

  // 進入管理畫面的入口狀態：離線 → 顯示「需要連線」
  function mgrEntryState(online) {
    return online === false ? 'offline' : 'loading';
  }

  // ---------- 3.5 期：管理與新增畫面的導覽列 ----------
  // 導覽表（純資料）：每個檢視的返回鈕文字、返回目標、是否需要確認。返回鈕一律呼叫 history.back()，
  // 結果由 mgrNavOnPop／specNavOnPop 決定；pop 欄位記錄兩者對該檢視應有的結果，測試會交叉比對。
  var NAV_TABLE = {
    'mgr-list': { backText: '\u2039 回填寫', title: '品名規格管理', backTo: 'form', confirm: false, pop: 'exit', discardText: '' },
    'mgr-offline': { backText: '\u2039 回填寫', title: '品名規格管理', backTo: 'form', confirm: false, pop: 'exit', discardText: '' },
    'mgr-detail': { backText: '\u2039 清單', title: '', backTo: 'mgr-list', confirm: 'dirty', pop: 'toList', discardText: '放棄，回清單' },
    /* 3.6-correct:begin */
    'mgr-correct': { backText: '‹ 返回', title: '更正品名', backTo: 'mgr-detail', confirm: false, pop: 'toDetail', discardText: '' },
    'mgr-confirm': { backText: '‹ 返回', title: '確認更正', backTo: 'mgr-correct', confirm: false, pop: 'toCorrect', discardText: '' },
    /* 3.6-correct:end */
    'spec-form': { backText: '\u2039 回填寫', title: '', backTo: 'form', confirm: 'content', pop: 'leave', discardText: '放棄，回填寫' },
    'spec-mgr': { backText: '\u2039 清單', title: '', backTo: 'mgr-list', confirm: 'content', pop: 'leave', discardText: '放棄，回清單' }
  };

  // s：{ screen: 'mgr'|'spec', mode: 'offline'|'ready', view: 'list'|'detail', origin: 'form'|'mgr' }
  function navKey(s) {
    var st = isObject(s) ? s : {};
    if (st.screen === 'spec') return st.origin === 'mgr' ? 'spec-mgr' : 'spec-form';
    if (st.screen === 'mgr') {
      if (st.mode === 'offline') return 'mgr-offline';
      if (st.view === 'correct') return 'mgr-correct'; // 3.6 期
      if (st.view === 'confirm') return 'mgr-confirm';
      return st.view === 'detail' ? 'mgr-detail' : 'mgr-list';
    }
    return null;
  }

  function navInfo(key) {
    return Object.prototype.hasOwnProperty.call(NAV_TABLE, key) ? Object.assign({}, NAV_TABLE[key]) : null;
  }

  // 新增畫面的返回文字依來源：'mgr' → 清單；其他 → 填寫
  function specBackText(origin) {
    return NAV_TABLE[origin === 'mgr' ? 'spec-mgr' : 'spec-form'].backText;
  }

  // 剛從管理／新增畫面退回填寫頁後的短時間內，再來一次返回不當成「切換人員」（避免連按一路退到登入頁）
  var BACK_GUARD_MS = 700; // 以事件時間（高解析時間戳記）比較，不用處理當下的時間
  function navBackGuarded(nowMs, untilMs) {
    return typeof nowMs === 'number' && typeof untilMs === 'number' && nowMs < untilMs;
  }

  var NO_CHANGE_HINT = '尚未修改任何值';
  // 按「儲存修改」時沒有任何修改 → 回提示字（按鈕不變灰）；其他情況回空字串
  function saveBlockHint(op, item, draft) {
    if (op !== 'update' || !isObject(item)) return '';
    return specFieldChanges(item, draft).any ? '' : NO_CHANGE_HINT;
  }

  // 放棄修改面板的說明：列出未存的變更，例如「上限 2.00 → 2.05 還沒儲存」
  function discardSummaryText(item, draft) {
    var lines = specDiffLines(item, draft).filter(function (l) { return l.changed; });
    if (lines.length === 0) return '';
    return lines.map(function (l) { return l.text; }).join('、') + ' 還沒儲存';
  }

  // 成功後留在詳細頁的浮動提示
  function mgrSuccessToast(op, name, lower, upper, membrane) {
    if (op === 'disable') return '已停用 ' + name;
    var mem = membraneRangeText(membrane);
    var tail = mem !== '' ? '・防爆膜 ' + mem : '';
    if (op === 'enable') return '已重新啟用 ' + name + '：' + fmtMm(lower) + '–' + fmtMm(upper) + ' mm' + tail;
    return '已儲存 ' + name + '：' + fmtMm(lower) + '–' + fmtMm(upper) + ' mm' + tail;
  }

  // 儲存、停用、重新啟用成功後，詳細頁的新狀態（留在原頁）：
  // item 換成新值並在變更紀錄最前面加一筆；draft 重設（沒有未存修改）；layout 依是否已停用。
  // provisional：回應沒帶時間戳記（還不能當 baseTimestamp，要等重新讀取）
  function mgrDetailAfterSuccess(item, op, res, payload, uuidFn) {
    var rs = isObject(res) && isObject(res.spec) ? res.spec : {};
    var disable = op === 'disable';
    var lower = disable ? item.lower : finiteOrNull(Logic.parseNumber(rs.lower !== undefined ? rs.lower : payload.lower));
    var upper = disable ? item.upper : finiteOrNull(Logic.parseNumber(rs.upper !== undefined ? rs.upper : payload.upper));
    if (lower === null) lower = item.lower;
    if (upper === null) upper = item.upper;
    var ts = str(rs.timestamp);
    var who = str(rs.registrant) !== '' ? str(rs.registrant) : str(payload.registrant);
    var mem = disable ? membraneOf(item)
      : (Object.prototype.hasOwnProperty.call(rs, 'membrane') ? membraneOf(rs) : Logic.parseMembraneCells(payload.membraneLower, payload.membraneUpper).membrane);
    var next = Object.assign({}, item, {
      lower: lower, upper: upper, timestamp: ts, registrant: who, disabled: disable, invalid: lower >= upper,
      membrane: mem,
      history: [{ timestamp: ts, lower: lower, upper: upper, membrane: mem, registrant: who, status: disable ? '停用' : '' }].concat(item.history || [])
    });
    if (!disable) delete next.membraneInvalid;
    var draft = newActionDraft(next, uuidFn);
    return {
      item: next,
      draft: draft,
      layout: next.disabled ? 'disabled' : 'active',
      dirty: specFieldChanges(next, draft).any,
      provisional: ts === '',
      toast: mgrSuccessToast(op, item.product, lower, upper, mem)
    };
  }

  // 回到填寫頁時：表單目前選的品名在管理畫面裡被改了規格 → 提示「○○ 規格已更新為 下限–上限」；沒變或看不出來回空字串
  // before／after：{ lower, upper } 或 null
  function specChangeNotice(product, before, after) {
    if (typeof product !== 'string' || product === '' || !isObject(before) || !isObject(after)) return '';
    var bl = Logic.parseNumber(before.lower), bu = Logic.parseNumber(before.upper);
    var al = Logic.parseNumber(after.lower), au = Logic.parseNumber(after.upper);
    if (al === null || au === null || al >= au) return '';
    var bm = membraneOf(before);
    var am = membraneOf(after);
    if (bl === al && bu === au && Logic.membraneEqual(bm, am)) return '';
    var tail = am ? '・防爆膜 ' + membraneRangeText(am) : (bm ? '・已無防爆膜' : '');
    return product + ' 規格已更新為 ' + fmtMm(al) + '–' + fmtMm(au) + tail;
  }

  // ---------- 3.5 期（L2 修正）：導覽列狀態與成功後的狀態，抽成純函式讓測試直接驗 ----------
  // 返回鈕能不能按：已有一層歷史在退（busy、pending）或儲存中（sending）就不處理，避免連點多退一層
  function navBackBlocked(s) {
    var st = isObject(s) ? s : {};
    return st.busy === true || st.pending === true || st.sending === true;
  }
  // 返回鈕 disabled：儲存中
  function navBackDisabled(s) {
    return isObject(s) && s.sending === true;
  }
  // 導覽列要不要 inert（變暗不可點）：新增畫面的放棄確認開著、管理畫面任一面板開著
  // s：{ screen: 'spec'|'mgr', confirming: bool, panel: null|string }
  function navPanelInert(s) {
    var st = isObject(s) ? s : {};
    if (st.screen === 'spec') return st.confirming === true;
    if (st.screen === 'mgr') return st.panel !== null && st.panel !== undefined && st.panel !== false;
    return false;
  }
  // 導覽列下方的離線狀態列：'mgr'｜'spec'｜''。s：{ screen, mode（管理）, offline（新增）}
  function navOfflineStrip(s) {
    var st = isObject(s) ? s : {};
    if (st.screen === 'mgr' && st.mode === 'offline') return 'mgr';
    if (st.screen === 'spec' && st.offline === true) return 'spec';
    return '';
  }
  // 時間戳記是空的（成功後還沒重讀到正式資料）不能儲存，否則會拿暫時資料當 baseTimestamp
  function canSaveNow(item) {
    return isObject(item) && typeof item.timestamp === 'string' && item.timestamp !== '';
  }
  var REFRESH_NOTICE = '正在更新資料，請稍後再按一次';
  var REFRESH_FAIL_NOTICE = '更新失敗，請按儲存重試';
  // 重讀結束後的提示：成功 → 清掉「更新中」；失敗 → 換成可重試的提示（按儲存會再重讀）；其他提示不動
  function refreshNotice(notice, ok) {
    if (notice !== REFRESH_NOTICE && notice !== REFRESH_FAIL_NOTICE) return notice;
    return ok ? '' : REFRESH_FAIL_NOTICE;
  }
  // 重讀完成後要不要把詳細頁換成正式內容：確認面板開著或儲存中 → 延後（面板關閉後再套用）；其他 → 套用
  function refreshApplyAction(s) {
    var st = isObject(s) ? s : {};
    if (st.ok !== true || st.view !== 'detail' || st.hasItem !== true) return 'skip';
    if (st.sending === true || (st.panel !== null && st.panel !== undefined && st.panel !== false)) return 'defer';
    return 'apply';
  }
  // 成功後詳細頁要套用的狀態（app 直接 Object.assign 到管理狀態）：新 item 與 draft、未存修改歸零、
  // 錯誤與提示清掉、目前規格強調；reload：成功後一定要重讀正式資料
  function detailStateAfterSuccess(r) {
    return {
      item: r.item, draft: r.draft, serverErrors: {}, notice: '', showAll: false, uncertain: false,
      hint: false, fresh: true, reload: true, pendingSync: false
    };
  }
  // 從管理清單「＋新增」存檔後，回清單要強調的品名（正規化）；從填寫頁進來不用
  function highlightAfterSpecSave(origin, product) {
    return origin === 'mgr' && typeof product === 'string' ? Logic.normalizeText(product) : '';
  }

  // ---------- 3.5 期（L2 第二輪）：重讀、開詳細頁、離線列、時基，決策都在這裡，app 只套用回傳值 ----------
  // 事件時間：popstate 的 ev.timeStamp 若和 performance.now 同基準（小於 1e11 ms）才採用，否則用 nowPerf
  function eventTime(evTs, nowPerf) {
    return typeof evTs === 'number' && evTs > 0 && evTs < 1e11 ? evTs : nowPerf;
  }

  // 把詳細頁換成後端的正式內容。m：{ item, draft, notice }；fresh：重讀後的項目（找不到為 null）。
  // 使用者已輸入的內容（draft 與 item 不同）保留；回傳要套到管理狀態的欄位
  function applyFreshItemState(m, fresh, uuidFn) {
    if (!isObject(m) || !isObject(fresh) || !isObject(m.item)) return { pendingSync: false, applied: false };
    var keep = specFieldChanges(m.item, m.draft).any;
    return {
      item: fresh,
      draft: keep ? m.draft : newActionDraft(fresh, uuidFn),
      notice: refreshNotice(typeof m.notice === 'string' ? m.notice : '', true),
      pendingSync: false,
      applied: true
    };
  }

  // 重讀完成後的下一步。m：{ view, item, draft, panel, sending, notice, pendingSync }。
  // 回傳要套到管理狀態的欄位 { notice, pendingSync, item?, draft?, applied }
  function refreshDetailStep(m, ok, fresh, uuidFn) {
    var st = isObject(m) ? m : {};
    var notice = refreshNotice(typeof st.notice === 'string' ? st.notice : '', ok);
    var act = refreshApplyAction({ ok: ok, view: st.view, hasItem: isObject(st.item), panel: st.panel, sending: st.sending });
    if (act === 'apply') {
      var r = applyFreshItemState(Object.assign({}, st, { notice: notice }), fresh, uuidFn);
      return Object.assign({ notice: notice }, r);
    }
    return { notice: notice, pendingSync: act === 'defer' ? true : st.pendingSync === true, applied: false };
  }

  // 延後的套用到期了嗎：旗標已設、沒有面板開著、沒有儲存中
  function pendingSyncDue(m) {
    var st = isObject(m) ? m : {};
    return st.pendingSync === true && st.sending !== true && (st.panel === null || st.panel === undefined || st.panel === false);
  }

  // 開詳細頁（點清單一列、stale 重新讀取）時的狀態：全部重設，包含延後套用的旗標
  function openDetailState(item, uuidFn) {
    return {
      view: 'detail', item: item, draft: newActionDraft(item, uuidFn), serverErrors: {}, notice: '', showAll: false,
      uncertain: false, sending: false, panel: null, hint: false, fresh: false, pendingSync: false
    };
  }

  // 回清單時的狀態重設
  function listViewState() {
    return { view: 'list', item: null, draft: null, panel: null, sending: false, uncertain: false, hint: false, fresh: false, pendingSync: false };
  }

  // 導覽列下方兩條離線狀態列的 hidden 值
  function offlineStripState(s) {
    var strip = navOfflineStrip(s);
    return { mgrHidden: strip !== 'mgr', specHidden: strip !== 'spec' };
  }

  // 新增畫面離開、回到管理清單時要套上的狀態
  function specExitMgrState(saved) {
    return { highlight: typeof saved === 'string' ? saved : '' };
  }

  // 從別處修改（停用）後，新增畫面也要知道品名是否已停用：合併 init.specs 與完整清單（清單優先）
  function specsWithCatalog(initSpecs, catalog) {
    var map = specsMap(initSpecs);
    normalizeCatalog(catalog).forEach(function (s) { map[Logic.normalizeText(s.product)] = s; });
    return map;
  }

  // ---------- 品名搜尋 ----------
  function searchProducts(specs, query, limit) {
    var q = Logic.normalizeText(query);
    var max = typeof limit === 'number' ? limit : MAX_SUGGESTIONS;
    var out = [];
    (Array.isArray(specs) ? specs : []).forEach(function (s) {
      if (!isObject(s) || typeof s.product !== 'string') return;
      if (q === '' || Logic.normalizeText(s.product).indexOf(q) >= 0) out.push(s);
    });
    out.sort(function (a, b) { return a.product < b.product ? -1 : a.product > b.product ? 1 : 0; });
    return out.slice(0, max);
  }

  /* 3.6-correct:begin */
  // ---------- 3.6 期：更正品名（別名、被擋下後自動換名）----------
  // aliases：init.productAliases，{ 正規化的舊品名: 正確品名 }（後端已壓縮路徑；這裡仍最多追 ALIAS_HOPS 層、遇到循環就不換）
  var ALIAS_HOPS = 10;

  function aliasesOf(init) {
    return isObject(init) && isObject(init.productAliases) ? init.productAliases : {};
  }

  // 回 { product, changed }：product 是換成正確品名後的文字；沒有別名或別名異常（循環、超過層數）→ 原樣、changed:false
  function resolveProductAlias(name, aliases) {
    var cur = typeof name === 'string' ? name : '';
    var map = isObject(aliases) ? aliases : {};
    var hops = 0;
    var seen = {};
    for (;;) {
      var k = Logic.normalizeText(cur);
      if (k === '' || !Object.prototype.hasOwnProperty.call(map, k) || typeof map[k] !== 'string' || map[k] === '') break;
      if (seen[k] === true || hops >= ALIAS_HOPS) return { product: typeof name === 'string' ? name : '', changed: false };
      seen[k] = true;
      cur = map[k];
      hops++;
    }
    return { product: cur, changed: hops > 0 };
  }

  function correctedNotice(target) {
    return '品名已更正為 ' + target;
  }

  // init 套用別名：清單裡殘留的舊品名拿掉，最近用過的舊名換成正確品名（去重）。沒有變動時回原物件
  function applyAliasesToInit(init) {
    if (!isObject(init)) return init;
    var aliases = aliasesOf(init);
    if (Object.keys(aliases).length === 0) return init;
    var specs = Array.isArray(init.specs) ? init.specs : [];
    var kept = specs.filter(function (s) {
      return !(isObject(s) && typeof s.product === 'string' && resolveProductAlias(s.product, aliases).changed);
    });
    var recent = Array.isArray(init.recentProducts) ? init.recentProducts : [];
    var seen = {};
    var mapped = [];
    recent.forEach(function (r) {
      if (!isObject(r) || typeof r.product !== 'string') { mapped.push(r); return; }
      var name = resolveProductAlias(r.product, aliases).product;
      var k = Logic.normalizeText(name);
      if (seen[k] === true) return;
      seen[k] = true;
      mapped.push(name === r.product ? r : Object.assign({}, r, { product: name }));
    });
    var same = kept.length === specs.length && mapped.length === recent.length && mapped.every(function (r, i) { return r === recent[i]; });
    if (same) return init;
    return Object.assign({}, init, { specs: kept, recentProducts: mapped });
  }

  // 填寫中的品名（與「已不在清單」的舊品名）套用別名。回 { product, stale, changed, notice }；changed 才需要動表單
  function aliasDraftState(product, stale, aliases) {
    var p = resolveProductAlias(product, aliases);
    var st = resolveProductAlias(stale, aliases);
    var changed = p.changed || st.changed;
    var target = p.changed ? p.product : st.product;
    return {
      product: p.product, stale: st.product, changed: changed,
      notice: changed ? correctedNotice(target) : ''
    };
  }

  // 草稿（localStorage）裡的品名是舊名嗎：是 → 提示文字，否則空字串（loadDraft 已把品名換成正確品名）
  function draftAliasNotice(storage, machine, aliases) {
    var d = readJson(storage, draftKey(machine));
    if (!isObject(d) || !isObject(d.form)) return '';
    var r = resolveProductAlias(textField(d.form.product), aliases);
    return r.changed ? correctedNotice(r.product) : '';
  }

  function correctedToOf(errors) {
    var list = Array.isArray(errors) ? errors : [];
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      if (isObject(e) && e.field === 'product' && typeof e.correctedTo === 'string' && e.correctedTo !== '') return e.correctedTo;
    }
    return '';
  }

  // 即時送出被擋（後端回 correctedTo）：品名換成正確品名，請人員重新確認後再送。回 { product, notice }
  function correctedSubmitState(errors) {
    var to = correctedToOf(errors);
    return { product: to, notice: correctedNotice(to) + '，請重新確認後再送出' };
  }

  // 被擋後立刻在本機合併（不等 init 重新讀取，讀取逾時也能再送）：別名表、正確品名的規格、最近用過、品名換成正確品名。
  // wrong：被擋的品名；info：{ correctedSpec, productAliases }（後端帶的，可能沒有）。回 { init, product, notice }
  function correctedSubmitApply(errors, wrong, init, info) {
    var st = correctedSubmitState(errors);
    var inf = isObject(info) ? info : {};
    var base = isObject(init) ? init : {};
    var next = base;
    if (isObject(inf.productAliases)) {
      next = Object.assign({}, next, { productAliases: Object.assign({}, aliasesOf(next), inf.productAliases) });
    }
    var w = Logic.normalizeText(typeof wrong === 'string' ? wrong : '');
    if (w !== '' && w !== Logic.normalizeText(st.product)) {
      var al = Object.assign({}, aliasesOf(next));
      al[w] = st.product;
      next = Object.assign({}, next, { productAliases: al });
    }
    if (isObject(inf.correctedSpec)) next = mergeSpec(next, inf.correctedSpec);
    next = applyAliasesToInit(next);
    return { init: next, product: st.product, notice: st.notice };
  }
  /* 3.6-correct:end */

  /* 3.6-correct:begin */
  // ---------- 3.6 期：更正品名畫面（輸入 → 確認 → 送出）----------
  var CORRECT_BIG_COUNT = 100; // 超過這個筆數，確認畫面用醒目樣式提示
  var CORRECT_SUGGEST_LIMIT = 5;
  var CORRECT_FORMAT_ERROR = '品名格式不正確（英文、數字與 - _ . / ( )，最多 40 字）';

  // 變更紀錄的補充文字：更正那一筆「更正：A 併入（N 筆紀錄）」；併入的舊品名歷史「（原 A）」；其他空字串
  function historyNote(h) {
    if (!isObject(h) || typeof h.origin !== 'string' || h.origin === '') return '';
    if (h.status === '更正') {
      var n = typeof h.count === 'number' && isFinite(h.count) ? '（' + h.count + ' 筆紀錄）' : '';
      return '更正：' + h.origin + (h.mode === '合併' ? ' 併入' : ' 改名') + n;
    }
    return '（原 ' + h.origin + '）';
  }

  function correctNavTitle(view, mode) {
    if (view === 'correct') return NAV_TABLE['mgr-correct'].title;
    if (view === 'confirm') return mode === 'merge' ? '確認合併' : NAV_TABLE['mgr-confirm'].title;
    return '';
  }

  function newCorrectDraft(uuidFn) {
    return {
      requestId: (uuidFn || newUuid)(), target: '', checked: false, preview: null, loading: false,
      error: '', uncertain: false, mode: '', notice: ''
    };
  }

  // 從詳細頁進入更正畫面：套到管理狀態（Object.assign）
  function openCorrectState(uuidFn) {
    return { view: 'correct', corr: newCorrectDraft(uuidFn), sending: false };
  }

  // 正確品名輸入框改變：內容一變就換新 requestId、取消勾選與預覽
  function correctEditState(corr, text, uuidFn) {
    var c = isObject(corr) ? corr : newCorrectDraft(uuidFn);
    var v = typeof text === 'string' ? text : '';
    if (v === c.target) return { corr: c };
    return { corr: Object.assign({}, c, newCorrectDraft(uuidFn), { target: v }) };
  }

  // 輸入畫面的判斷（前端先擋明顯錯誤；最終以後端為準）。catalog：完整清單（含停用）
  function correctInputState(corr, item, catalog) {
    var target = Logic.normalizeText(isObject(corr) && typeof corr.target === 'string' ? corr.target : '');
    var out = { target: target, mode: '', error: '', canNext: false, saveAs: '', targetItem: null };
    if (target === '' || !isObject(item)) return out;
    out.saveAs = '將存為：' + target + '（自動轉大寫、半形）';
    if (target === Logic.normalizeText(item.product)) {
      out.error = '不能更正成自己';
      return out;
    }
    var hit = findCatalogItem(catalog, target);
    if (hit) {
      out.mode = 'merge';
      out.targetItem = hit;
      if (hit.disabled) out.error = hit.product + ' 已停用，請先重新啟用再併入';
    } else {
      out.mode = 'rename';
      if (!Logic.PRODUCT_RE.test(target)) out.error = CORRECT_FORMAT_ERROR;
    }
    out.canNext = out.error === '';
    return out;
  }

  // 相近的既有品名（最多 5 筆）：以輸入的正確品名為準，還沒輸入就以錯誤品名為準；不同的字元標黃
  function correctSuggestions(item, catalog, typed) {
    if (!isObject(item)) return [];
    var list = normalizeCatalog(catalog);
    var self = Logic.normalizeText(item.product);
    var q = Logic.normalizeText(typeof typed === 'string' ? typed : '');
    var names = list.filter(function (s) { return Logic.normalizeText(s.product) !== self; }).map(function (s) { return s.product; });
    return Logic.similarProducts(q !== '' ? q : item.product, names, CORRECT_SUGGEST_LIMIT).map(function (n) {
      var s = findCatalogItem(list, n);
      return {
        product: n,
        rangeText: s ? rangeText(s) : '',
        disabled: !!s && s.disabled === true,
        segments: Logic.diffSegments(item.product, n)
      };
    });
  }

  // 錯誤品名與正確品名相比，錯誤品名哪些字不同（輸入畫面與確認畫面的黃底）
  function correctWrongSegments(wrong, target) {
    var w = typeof wrong === 'string' ? wrong : '';
    var t = Logic.normalizeText(typeof target === 'string' ? target : '');
    if (t === '') return [{ text: w, diff: false }];
    return Logic.diffSegments(t, w);
  }

  function fetchCorrectPreview(fetchFn, apiUrl, product, target, timeoutMs) {
    var url = apiUrl + '?action=correctPreview&product=' + encodeURIComponent(product) + '&target=' + encodeURIComponent(target);
    return requestJson(fetchFn, url, { method: 'GET' }, timeoutMs);
  }

  // 預覽回應：'ok' | 'rejected'（有 errors）| 'failed'（網路錯誤、格式不對）
  function classifyCorrectPreview(res) {
    if (!isObject(res)) return 'failed';
    if (res.ok === true && (res.mode === 'rename' || res.mode === 'merge') && typeof res.count === 'number' && isObject(res.wrong) && typeof res.target === 'string') return 'ok';
    if (res.ok === false && Array.isArray(res.errors) && res.errors.length > 0) return 'rejected';
    return 'failed';
  }

  function previewErrorText(res) {
    var part = partitionActionErrors(rejectionErrors(res));
    return (part.general.length > 0 ? part.general : Object.keys(part.fields).map(function (k) { return part.fields[k]; })).join('；');
  }

  // 預覽讀到了：進入確認畫面（Object.assign 到管理狀態）
  function correctPreviewLoadedState(corr, res) {
    return {
      view: 'confirm',
      corr: Object.assign({}, corr, {
        preview: res, loading: false, error: '', checked: false, uncertain: false, mode: res.mode
      })
    };
  }

  // 預覽失敗或被拒：留在輸入畫面並顯示原因
  function correctPreviewFailedState(corr, kind, res) {
    var msg = kind === 'rejected' ? previewErrorText(res) : '連不上伺服器，請稍後再試';
    return { corr: Object.assign({}, corr, { loading: false, error: msg !== '' ? msg : '無法檢查影響範圍' }) };
  }

  function rangeDays(from, to) {
    var a = mdText(from);
    var b = mdText(to);
    if (a === '' && b === '') return '';
    return a === b || b === '' ? a : a + '～' + b;
  }

  // 確認畫面要顯示的所有文字與按鈕狀態（純資料）。corr：{ preview, checked, uncertain }；sending：送出中
  function correctConfirmState(corr, sending, wrongName) {
    var c = isObject(corr) ? corr : {};
    var pv = isObject(c.preview) ? c.preview : null;
    if (pv === null) return { ready: false, enabled: false, buttonText: '', lines: [], warnLines: [], groups: [] };
    var merge = pv.mode === 'merge';
    var count = typeof pv.count === 'number' ? pv.count : 0;
    var groups = (Array.isArray(pv.byMachine) ? pv.byMachine : []).map(function (g) {
      var d = rangeDays(g.from, g.to);
      return '・' + g.machine + '：' + g.count + ' 筆' + (d !== '' ? '（' + d + '）' : '');
    });
    var lines = [];
    var warn = [];
    var w = isObject(pv.wrong) ? pv.wrong : {};
    var t = isObject(pv.targetSpec) ? pv.targetSpec : null;
    if (w.disabled === true) lines.push('此品名已停用，更正後仍為停用');
    if (count === 0) lines.push('目前沒有檢查紀錄用到這個品名，只會更新品名規格。');
    var wm = membraneOf(w);
    var tm = t ? membraneOf(t) : null;
    var anyMem = wm !== null || tm !== null;
    function fullSpec(sp, m) {
      return fmtMm(sp.lower) + '–' + fmtMm(sp.upper) + (anyMem ? '・防爆膜 ' + (m ? membraneRangeText(m) : '沒有') : '');
    }
    if (merge) {
      if (pv.specDiffers === true && t) {
        warn.push('兩邊規格不同：');
        warn.push('錯誤品名 ' + fullSpec(w, wm) + '　正確品名 ' + fullSpec(t, tm));
        warn.push('合併後一律用 ' + fullSpec(t, tm) + '。過去紀錄的判定與當時上下限不會改。');
      }
      lines.push(w.product + ' 之後不再出現在品名清單，也不能再新增或重新啟用。');
    } else {
      lines.push('規格不變：' + fmtMm(w.lower) + '–' + fmtMm(w.upper) + ' mm' + (wm ? '・防爆膜 ' + membraneRangeText(wm) : '') + '，變更紀錄一起帶到新品名下。');
      lines.push('檢查紀錄裡當時的上下限照舊保留。');
    }
    var verb = merge ? '合併' : '更正';
    var label = count > 0 ? verb + '並套用到 ' + count + ' 筆紀錄' : verb;
    var buttonText = sending === true ? verb + '中…' : (c.uncertain === true ? '重試' : label);
    return {
      ready: true, merge: merge, count: count, big: count > CORRECT_BIG_COUNT, groups: groups, lines: lines, warnLines: warn,
      headline: '將會改正檢查紀錄 ' + count + ' 筆' + (groups.length > 0 ? '：' : ''),
      arrowText: merge ? '併入既有品名' : '改名為',
      wrongSegments: correctWrongSegments(typeof wrongName === 'string' && wrongName !== '' ? wrongName : w.product, pv.target),
      targetSegments: Logic.diffSegments(typeof wrongName === 'string' && wrongName !== '' ? wrongName : w.product, pv.target),
      buttonText: buttonText,
      enabled: c.checked === true && sending !== true
    };
  }

  // 勾選確認：換勾選狀態（Object.assign 到管理狀態）
  function correctCheckedState(corr, on) {
    return { corr: Object.assign({}, corr, { checked: on === true, error: '' }) };
  }

  // 更正送出前的請求內容。resume：前端重新整理後接著做完（依錯誤＋正確品名找進行中那筆）
  function buildCorrectPayload(corr, item, registrant) {
    var pv = corr.preview;
    var p = {
      action: 'specAction', op: 'correct', requestId: corr.requestId, product: item.product, target: pv.target,
      registrant: registrant, baseTimestamp: item.timestamp, confirmChecked: true
    };
    if (pv.mode === 'merge' && isObject(pv.targetSpec)) p.targetBaseTimestamp = pv.targetSpec.timestamp;
    return p;
  }

  function buildResumePayload(entry, registrant, uuidFn) {
    return {
      action: 'specAction', op: 'correct', resume: true, requestId: (uuidFn || newUuid)(),
      product: entry.product, target: entry.target, registrant: registrant
    };
  }

  // 送出前的檢查：能不能送。回 '' 或原因
  function correctSendBlock(corr, item) {
    if (!isObject(corr) || !isObject(corr.preview)) return '尚未檢查影響範圍';
    if (corr.checked !== true) return '請先勾選「我已對照工單確認正確品名」';
    if (!canSaveNow(item)) return REFRESH_NOTICE;
    return '';
  }

  // 送出結果：'ok' | 'stale' | 'rejected' | 'retry'（沿用 specAction 的分類）
  function classifyCorrectResponse(res) {
    return classifySpecActionResponse(res);
  }

  // 送出失敗（rejected／retry）後確認畫面的狀態
  function correctFailState(corr, kind, res) {
    if (kind === 'rejected') {
      var part = partitionActionErrors(rejectionErrors(res));
      var msg = part.general.concat(Object.keys(part.fields).map(function (k) { return part.fields[k]; })).join('；');
      return { sending: false, corr: Object.assign({}, corr, { error: msg, uncertain: false }) };
    }
    return { sending: false, corr: Object.assign({}, corr, { error: '', uncertain: true }) };
  }

  function correctDoneToast(res, payload) {
    var n = isObject(res) && typeof res.count === 'number' ? res.count : 0;
    var to = correctedTargetName(res, payload);
    return '已更正：' + n + ' 筆檢查紀錄改為 ' + to;
  }

  // 更正成功後，填表用的資料（init）跟著換：別名、清單、最近用過；表單選的是舊名就換成正確品名
  // 回 { init, product, productChanged, toast }
  function applyCorrectionResult(init, formProduct, payload, res) {
    var wrongKey = Logic.normalizeText(str(payload.product));
    var target = correctedTargetName(res, payload);
    var targetKey = Logic.normalizeText(target);
    var base = isObject(init) ? init : {};
    var aliases = {};
    var old = aliasesOf(base);
    Object.keys(old).forEach(function (k) {
      aliases[k] = Logic.normalizeText(old[k]) === wrongKey ? target : old[k];
    });
    aliases[wrongKey] = target;
    var next = Object.assign({}, base, { productAliases: aliases });
    if (isObject(res) && isObject(res.spec)) next = mergeSpec(next, res.spec);
    next = applyAliasesToInit(next);
    var cur = typeof formProduct === 'string' ? formProduct : '';
    var changed = cur !== '' && Logic.normalizeText(cur) === wrongKey && wrongKey !== targetKey;
    return {
      init: next, product: changed ? target : cur, productChanged: changed,
      toast: correctDoneToast(res, payload)
    };
  }


  // 更正成功後，清單在本機先更新（不等 specList 重新讀取，讀取逾時也不影響）：錯誤品名拿掉、正確品名更新或加入。
  // 回 { data, item }；item 是正確品名在新清單中的項目。變更紀錄放一筆「更正」（時間用本機時間，重新讀取後換成後端的正式內容）
  function correctPatchCatalog(catalog, wrongName, payload, res, nowIso) {
    var list = normalizeCatalog(catalog);
    var wk = Logic.normalizeText(str(wrongName));
    var wrong = findCatalogItem(list, wrongName);
    var name = correctedTargetName(res, payload);
    var rs = isObject(res) && isObject(res.spec) ? res.spec : {};
    var rest = list.filter(function (s) { return Logic.normalizeText(s.product) !== wk; });
    var cur = findCatalogItem(rest, name);
    var lower = finiteOrNull(Logic.parseNumber(rs.lower));
    var upper = finiteOrNull(Logic.parseNumber(rs.upper));
    if (lower === null) lower = cur ? cur.lower : (wrong ? wrong.lower : 0);
    if (upper === null) upper = cur ? cur.upper : (wrong ? wrong.upper : 0);
    var mode = isObject(res) && res.mode === 'merge' ? '合併' : '改名';
    var entry = {
      timestamp: typeof nowIso === 'string' ? nowIso : '', lower: wrong ? wrong.lower : lower, upper: wrong ? wrong.upper : upper,
      membrane: wrong ? wrong.membrane : null,
      registrant: str(payload.registrant), status: '更正', origin: wrong ? wrong.product : str(wrongName), mode: mode,
      count: isObject(res) && typeof res.count === 'number' ? res.count : 0
    };
    var oldWrong = (wrong ? wrong.history : []).map(function (h) { return Object.assign({}, h, { origin: h.origin || wrong.product }); });
    var item = {
      product: name, lower: lower, upper: upper,
      timestamp: str(rs.timestamp) !== '' ? str(rs.timestamp) : (cur ? cur.timestamp : ''),
      registrant: str(rs.registrant) !== '' ? str(rs.registrant) : (cur ? cur.registrant : str(payload.registrant)),
      disabled: cur ? cur.disabled : (wrong ? wrong.disabled : false), invalid: lower >= upper,
      membrane: Object.prototype.hasOwnProperty.call(rs, 'membrane') ? membraneOf(rs) : (cur ? cur.membrane : (wrong ? wrong.membrane : null)),
      history: [entry].concat(cur ? cur.history : [], oldWrong)
    };
    if (cur && cur.alerts) item.alerts = cur.alerts;
    var data = rest.filter(function (s) { return Logic.normalizeText(s.product) !== Logic.normalizeText(name); }).concat([item]);
    data.sort(function (a, b) { return Logic.naturalCompare(a.product, b.product); });
    return { data: data, item: item };
  }

  // 「繼續完成」成功後清單的狀態（暫時資料，重新讀取成功才換成正式內容）
  function correctPatchState(catalog, payload, res) {
    return { data: correctPatchCatalog(catalog, str(payload.product), payload, res, new Date().toISOString()).data, provisional: true, resumeError: '' };
  }

  // 更正成功後詳細頁的狀態（套到管理狀態）：直接進正確品名的詳細頁，清單已在本機更新；重新讀取在背景
  function correctResultState(catalog, payload, res, nowIso, uuidFn) {
    var r = correctPatchCatalog(catalog, str(payload.product), payload, res, nowIso);
    return {
      view: 'detail', data: r.data, provisional: true, item: r.item, draft: newActionDraft(r.item, uuidFn), corr: null, sending: false,
      panel: null, serverErrors: {}, notice: '', showAll: false, uncertain: false, hint: false, fresh: true, pendingSync: false, resumeError: ''
    };
  }

  // 成功後目前規格的強調（fresh）到時間要清掉
  var FRESH_MS = 2500;
  function freshClearedState() {
    return { fresh: false };
  }

  // 清單上「有更正未完成」：整理後端的 incomplete（格式不對的丟掉）
  function normalizeIncomplete(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (e) {
      if (!isObject(e) || typeof e.product !== 'string' || typeof e.target !== 'string' || e.product === '' || e.target === '') return;
      out.push({ id: str(e.id), product: e.product, target: e.target, mode: e.mode === '合併' ? '合併' : '改名' });
    });
    return out;
  }

  function incompleteText(list) {
    var l = Array.isArray(list) ? list : [];
    if (l.length === 0) return '';
    return '有更正未完成：' + l[0].product + ' → ' + l[0].target + (l.length > 1 ? '（共 ' + l.length + ' 件）' : '');
  }

  // 底部列種類：'save'（詳細頁儲存）｜'correct'（更正輸入）｜'confirm'（更正確認）｜''（沒有）。s：{ mode, view, panel }
  function mgrBarKind(s) {
    var st = isObject(s) ? s : {};
    if (st.mode !== 'ready') return '';
    if (st.view === 'correct') return 'correct';
    if (st.view === 'confirm') return 'confirm';
    return st.view === 'detail' && (st.panel === null || st.panel === undefined) ? 'save' : '';
  }

  // 預覽回來時，輸入框的內容已經改了（舊的預覽不能用）
  function correctPreviewOutdated(corr, res) {
    return !isObject(corr) || !isObject(res) || Logic.normalizeText(str(corr.target)) !== str(res.target);
  }

  function correctLoadingState(corr) {
    return { corr: Object.assign({}, corr, { loading: true, error: '' }) };
  }

  function correctErrorState(corr, message) {
    return { corr: Object.assign({}, corr, { loading: false, error: typeof message === 'string' ? message : '' }) };
  }

  // 從確認畫面退回輸入畫面：輸入保留、勾選取消；requestId 不變（同一個要求重送不會重複）
  function correctBackState(corr) {
    return { view: 'correct', sending: false, corr: Object.assign({}, corr, { checked: false, error: '', loading: false }) };
  }

  // 退回詳細頁（不離開品名）
  function detailViewState() {
    return { view: 'detail', corr: null, sending: false };
  }

  // 更正完成、退回清單時的狀態（接著重新讀取清單並進入正確品名的詳細頁）
  function correctDoneState() {
    return Object.assign(listViewState(), { corr: null, resumeError: '' });
  }

  function correctedTargetName(res, payload) {
    return isObject(res) && isObject(res.spec) && typeof res.spec.product === 'string' && res.spec.product !== '' ? res.spec.product : Logic.normalizeText(str(payload.target));
  }

  // 繼續完成後（成功或失敗）清單的狀態
  function resumeDoneState(kind, res, entry) {
    if (kind === 'ok') return { sending: false, resumeError: '', incomplete: [] };
    if (kind === 'rejected' || kind === 'stale') {
      var part = partitionActionErrors(rejectionErrors(res));
      return { sending: false, resumeError: part.general.concat(Object.keys(part.fields).map(function (k) { return part.fields[k]; })).join('；') };
    }
    return { sending: false, resumeError: '連不上伺服器，請稍後再按「繼續完成」（' + entry.product + '）' };
  }
  /* 3.6-correct:end */

  return {
    FIELD_ORDER: FIELD_ORDER,
    MAX_SUGGESTIONS: MAX_SUGGESTIONS,
    parseMachineParam: parseMachineParam,
    buildCtx: buildCtx,
    buildPayload: buildPayload,
    formErrors: formErrors,
    missingFields: missingFields,
    newForm: newForm,
    resetForNext: resetForNext,
    classifyResponse: classifyResponse,
    rejectionErrors: rejectionErrors,
    submitOrQueue: submitOrQueue,
    afterSuccess: afterSuccess,
    classifyInit: classifyInit,
    rejectReason: rejectReason,
    fetchInit: fetchInit,
    postSubmit: postSubmit,
    loadCache: loadCache,
    saveCache: saveCache,
    dropCache: dropCache,
    lastTemps: lastTemps,
    remapThicknessErrors: remapThicknessErrors,
    membraneOf: membraneOf,
    specConfirmWarnings: specConfirmWarnings,
    noBreakRanges: noBreakRanges,
    membraneVisible: membraneVisible,
    specOfProduct: specOfProduct,
    membraneOnProductChange: membraneOnProductChange,
    membraneRequiredApply: membraneRequiredApply,
    membraneRangeText: membraneRangeText,
    membraneText: membraneText,
    MEMBRANE_HINT: MEMBRANE_HINT,
    MEMBRANE_REQUIRED_NOTICE: MEMBRANE_REQUIRED_NOTICE,
    specMembraneFill: specMembraneFill,
    onMembraneEdit: onMembraneEdit,
    saveLastTemps: saveLastTemps,
    loadInspector: loadInspector,
    saveInspector: saveInspector,
    parseInspectorRecord: parseInspectorRecord,
    loadInspectorRecord: loadInspectorRecord,
    loginDefault: loginDefault,
    lastUsedText: lastUsedText,
    filledCount: filledCount,
    draftOwnership: draftOwnership,
    draftSavedAt: draftSavedAt,
    draftInspector: draftInspector,
    classifySubmitRejection: classifySubmitRejection,
    applyLogin: applyLogin,
    withFromQueue: withFromQueue,
    switchPlan: switchPlan,
    FORM_SCREEN: FORM_SCREEN,
    stepValue: stepValue,
    createQueue: createQueue,
    flushQueue: flushQueue,
    searchProducts: searchProducts,
    RECENT_PRODUCTS_LIMIT: RECENT_PRODUCTS_LIMIT,
    PICK_SCREEN: PICK_SCREEN,
    pickerItems: pickerItems,
    mergeRecentProducts: mergeRecentProducts,
    productButtonText: productButtonText,
    reconcileProduct: reconcileProduct,
    pickNavLeave: pickNavLeave,
    pickNavOnPop: pickNavOnPop,
    isStaleNavState: isStaleNavState,
    SPEC_FIELD_ORDER: SPEC_FIELD_ORDER,
    newSpecDraft: newSpecDraft,
    specAddCheck: specAddCheck,
    onProductEdit: onProductEdit,
    buildSpecPayload: buildSpecPayload,
    classifySpecResponse: classifySpecResponse,
    postSpec: postSpec,
    mergeSpec: mergeSpec,
    specToast: specToast,
    fmtMm: fmtMm,
    specDraftHasContent: specDraftHasContent,
    specNavOnPop: specNavOnPop,
    specNavLeave: specNavLeave,
    applySpecResult: applySpecResult,
    recentKey: recentKey,
    loadLocalRecent: loadLocalRecent,
    saveLocalRecent: saveLocalRecent,
    mergeRecent: mergeRecent,
    recentLine: recentLine,
    buildSummary: buildSummary,
    doneHeadline: doneHeadline,
    draftKey: draftKey,
    saveDraft: saveDraft,
    loadDraft: loadDraft,
    dropDraft: dropDraft,
    draftHasContent: draftHasContent,
    MGR_SCREEN: MGR_SCREEN,
    MGR_DETAIL_SCREEN: MGR_DETAIL_SCREEN,
    MGR_PANEL_SCREEN: MGR_PANEL_SCREEN,
    MGR_CORRECT_SCREEN: MGR_CORRECT_SCREEN,
    MGR_CONFIRM_SCREEN: MGR_CONFIRM_SCREEN,
    isMgrNavScreen: isMgrNavScreen,
    fetchSpecList: fetchSpecList,
    classifySpecList: classifySpecList,
    normalizeCatalog: normalizeCatalog,
    findCatalogItem: findCatalogItem,
    patchCatalog: patchCatalog,
    disabledAreaState: disabledAreaState,
    mdText: mdText,
    mdHmText: mdHmText,
    mgrGroups: mgrGroups,
    newActionDraft: newActionDraft,
    specFieldChanges: specFieldChanges,
    specDiffLines: specDiffLines,
    updatedByText: updatedByText,
    disabledBannerText: disabledBannerText,
    historyLine: historyLine,
    specActionCheck: specActionCheck,
    buildSpecActionPayload: buildSpecActionPayload,
    classifySpecActionResponse: classifySpecActionResponse,
    partitionActionErrors: partitionActionErrors,
    applySpecActionResult: applySpecActionResult,
    mgrNavOnPop: mgrNavOnPop,
    mgrNavLeave: mgrNavLeave,
    mgrLayerDepth: mgrLayerDepth,
    mgrPopKind: mgrPopKind,
    mgrEntryState: mgrEntryState,
    specsWithCatalog: specsWithCatalog,
    /* 3.6-correct:begin */
    aliasesOf: aliasesOf,
    resolveProductAlias: resolveProductAlias,
    applyAliasesToInit: applyAliasesToInit,
    aliasDraftState: aliasDraftState,
    draftAliasNotice: draftAliasNotice,
    correctedToOf: correctedToOf,
    correctedSubmitState: correctedSubmitState,
    correctedSubmitApply: correctedSubmitApply,
    correctNavTitle: correctNavTitle,
    mgrBarKind: mgrBarKind,
    correctPreviewOutdated: correctPreviewOutdated,
    correctLoadingState: correctLoadingState,
    correctErrorState: correctErrorState,
    correctBackState: correctBackState,
    detailViewState: detailViewState,
    correctDoneState: correctDoneState,
    correctedTargetName: correctedTargetName,
    newCorrectDraft: newCorrectDraft,
    openCorrectState: openCorrectState,
    correctEditState: correctEditState,
    correctInputState: correctInputState,
    correctSuggestions: correctSuggestions,
    correctWrongSegments: correctWrongSegments,
    fetchCorrectPreview: fetchCorrectPreview,
    classifyCorrectPreview: classifyCorrectPreview,
    correctPreviewLoadedState: correctPreviewLoadedState,
    correctPreviewFailedState: correctPreviewFailedState,
    correctConfirmState: correctConfirmState,
    correctCheckedState: correctCheckedState,
    buildCorrectPayload: buildCorrectPayload,
    buildResumePayload: buildResumePayload,
    correctSendBlock: correctSendBlock,
    classifyCorrectResponse: classifyCorrectResponse,
    correctFailState: correctFailState,
    correctDoneToast: correctDoneToast,
    correctPatchCatalog: correctPatchCatalog,
    correctPatchState: correctPatchState,
    correctResultState: correctResultState,
    freshClearedState: freshClearedState,
    FRESH_MS: FRESH_MS,
    applyCorrectionResult: applyCorrectionResult,
    normalizeIncomplete: normalizeIncomplete,
    incompleteText: incompleteText,
    resumeDoneState: resumeDoneState,
    CORRECT_BIG_COUNT: CORRECT_BIG_COUNT,
    /* 3.6-correct:end */
    NAV_TABLE: NAV_TABLE,
    navKey: navKey,
    navInfo: navInfo,
    specBackText: specBackText,
    BACK_GUARD_MS: BACK_GUARD_MS,
    navBackGuarded: navBackGuarded,
    NO_CHANGE_HINT: NO_CHANGE_HINT,
    saveBlockHint: saveBlockHint,
    discardSummaryText: discardSummaryText,
    mgrSuccessToast: mgrSuccessToast,
    mgrDetailAfterSuccess: mgrDetailAfterSuccess,
    specChangeNotice: specChangeNotice,
    navBackBlocked: navBackBlocked,
    navBackDisabled: navBackDisabled,
    navPanelInert: navPanelInert,
    navOfflineStrip: navOfflineStrip,
    canSaveNow: canSaveNow,
    REFRESH_NOTICE: REFRESH_NOTICE,
    REFRESH_FAIL_NOTICE: REFRESH_FAIL_NOTICE,
    refreshNotice: refreshNotice,
    refreshApplyAction: refreshApplyAction,
    detailStateAfterSuccess: detailStateAfterSuccess,
    highlightAfterSpecSave: highlightAfterSpecSave,
    eventTime: eventTime,
    applyFreshItemState: applyFreshItemState,
    refreshDetailStep: refreshDetailStep,
    pendingSyncDue: pendingSyncDue,
    openDetailState: openDetailState,
    listViewState: listViewState,
    offlineStripState: offlineStripState,
    specExitMgrState: specExitMgrState
  };
});
