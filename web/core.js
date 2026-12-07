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
    'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax', 'defects', 'judgment', 'abnormal', 'measure'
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
    if (isObject(init)) {
      var mm = Logic.normalizeMachine(typeof init.machine === 'string' ? init.machine : '');
      if (mm !== null) machines.add(mm);
      (Array.isArray(init.inspectors) ? init.inspectors : []).forEach(function (n) {
        if (typeof n === 'string' && n !== '') inspectors.add(n);
      });
      (Array.isArray(init.specs) ? init.specs : []).forEach(function (s) {
        if (isObject(s) && typeof s.product === 'string') {
          var k = Logic.normalizeText(s.product);
          if (k !== '') specs[k] = s;
        }
      });
    }
    return { machines: machines, inspectors: inspectors, specs: specs };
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
    return (Array.isArray(errors) ? errors : []).map(function (e) {
      if (isObject(e) && e.field === 'thicknessMax' && e.message === Logic.MIN_GT_MAX_MESSAGE) {
        return { field: target, message: e.message };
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
    'thicknessMin', 'thicknessMax', 'judgment', 'abnormal', 'measure'];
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
  function classifySubmitRejection(errors) {
    var list = Array.isArray(errors) ? errors : [];
    return list.some(function (e) { return isObject(e) && e.field === 'inspector'; }) ? 'relogin' : 'inline';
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
          out.push({ field: typeof e.field === 'string' ? e.field : '', message: e.message });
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
    if (kind === 'rejected') return { kind: 'rejected', errors: rejectionErrors(res) };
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

  // 摘要表：依畫面順序；判定為 NG 的那格 ng = true
  function buildSummary(payload) {
    var p = isObject(payload) ? payload : {};
    var thick = thicknessText(p);
    return [
      { label: '檢查人員', value: str(p.inspector), ng: false },
      { label: '類別', value: str(p.category), ng: false },
      { label: '品名', value: str(p.product), ng: false },
      { label: '模號', value: str(p.mold), ng: false },
      { label: '厚度', value: thick, ng: false },
      { label: '判定', value: str(p.judgment), ng: p.judgment === 'NG' }
    ];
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
    }
    return f;
  }

  // 草稿是否有使用者新填的內容。人員、類別、模號是送出後保留下來的，不算（只剩這些時靜默還原）
  function draftHasContent(form) {
    if (!isObject(form)) return false;
    return ['product', 'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax', 'judgment', 'abnormal', 'measure']
      .some(function (k) { return typeof form[k] === 'string' && form[k] !== ''; }) ||
      (Array.isArray(form.defects) && form.defects.length > 0);
  }

  // ---------- 2.2 期：新增／更新品名規格 ----------
  var SPEC_FIELD_ORDER = ['product', 'lower', 'upper', 'registrant', 'confirmUpdate'];

  // 新增畫面的初始狀態。keyword：搜尋框目前的關鍵字；inspector：檢查表單目前選的人員
  function newSpecDraft(keyword, inspector, uuidFn) {
    return {
      requestId: (uuidFn || newUuid)(),
      product: typeof keyword === 'string' ? keyword.trim() : '',
      lower: '',
      upper: '',
      registrant: typeof inspector === 'string' ? inspector : '',
      confirmUpdate: false
    };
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
    var specs = (Array.isArray(init.specs) ? init.specs : []).filter(function (s) {
      return !(isObject(s) && typeof s.product === 'string' && Logic.normalizeText(s.product) === key);
    });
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
  function specToast(spec, updated, switched) {
    var s = isObject(spec) ? spec : {};
    return (updated ? '已更新 ' : '已新增 ') + str(s.product) + '（' + fmtMm(s.lower) + ' – ' + fmtMm(s.upper) + ' mm）' +
      (switched ? '，已改選' : '');
  }

  // 新增畫面是否有使用者輸入的內容（品名只要和進入時帶入的關鍵字不同、或填了上下限就算）
  function specDraftHasContent(draft, initialProduct) {
    if (!isObject(draft)) return false;
    var init = typeof initialProduct === 'string' ? initialProduct.trim() : '';
    return str(draft.product).trim() !== init || str(draft.lower).trim() !== '' || str(draft.upper).trim() !== '';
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
      product: key, lower: payload.lower, upper: payload.upper, timestamp: new Date().toISOString()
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
      toast: specToast(entry, updated, switched)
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
  function mergeRecentProducts(server, local, specs, limit) {
    var max = typeof limit === 'number' && limit >= 0 ? Math.floor(limit) : RECENT_PRODUCTS_LIMIT;
    var map = specsMap(specs);
    var cands = [];
    function add(name, t, order) {
      if (typeof name !== 'string') return;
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
    return isObject(state) && (state.screen === PICK_SCREEN || state.screen === 'specAdd' || state.screen === FORM_SCREEN);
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
    draftHasContent: draftHasContent
  };
});
