/*
 * DOM 綁定與畫面切換。邏輯在 core.js（InspectionCore）。
 * 所有來自後端或 localStorage 的文字一律用 textContent 放入畫面。
 */
(function () {
  'use strict';

  var Core = window.InspectionCore;
  var Logic = window.InspectionLogic;
  var cfg = window.APP_CONFIG || {};
  var TIMEOUT = cfg.requestTimeoutMs || 15000;
  var FLUSH_INTERVAL_MS = 60000;
  var store = window.localStorage;

  var $ = function (id) { return document.getElementById(id); };
  var SCREENS = ['screen-loading', 'screen-machine-error', 'screen-load-failed', 'screen-form', 'screen-spec', 'screen-done'];
  var FOCUS_ID = {
    inspector: 'f-inspector', product: 'f-product', mold: 'f-mold', tempUpper: 'f-tempUpper',
    tempLower: 'f-tempLower', thickness: 'f-thickness', abnormal: 'f-abnormal', measure: 'f-measure'
  };

  var S = {
    machine: null,
    init: null,
    ctx: null,
    savedAt: 0,
    fromCache: false,
    form: null,
    queue: null,
    submitting: false,
    lastTemps: { tempUpper: null, tempLower: null },
    comboIndex: -1,
    comboItems: [],
    confirmDelete: null,
    screen: '',
    shown: false,
    spec: null, // 新增品名規格畫面的狀態（null ＝ 不在該畫面）
    formScrollY: 0,
    pendingToast: '',
    draftTimer: null,
    toastTimer: null
  };
  var DRAFT_DEBOUNCE_MS = 500;
  var TOAST_MS = 6000;
  
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function hhmm(ms) {
    var d = new Date(ms);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function isOnline() { return navigator.onLine !== false; }

  function showScreen(id) {
    S.screen = id;
    $('toast').classList.toggle('no-bar', id !== 'screen-form');
    SCREENS.forEach(function (s) { $(s).hidden = s !== id; });
    $('bar').hidden = id !== 'screen-form';
    $('spec-bar').hidden = id !== 'screen-spec';
    $('hdr').hidden = !(id === 'screen-form' || id === 'screen-done' || id === 'screen-spec');
    if (id !== 'screen-form' && id !== 'screen-done') closeRejectedPanel();
    window.scrollTo(0, 0);
  }

  // ---------- 頁首 ----------
  function renderHeader() {
    if (!S.machine) return;
    $('hdr-machine').textContent = S.machine;
    var area = S.init && typeof S.init.area === 'string' ? S.init.area : '';
    $('hdr-area').textContent = area;
    $('hdr-area').hidden = area === '';

    var offline = S.fromCache || !isOnline();
    $('hdr').classList.toggle('offline', offline);
    $('hdr-status').textContent = offline
      ? '離線・使用離線資料（' + hhmm(S.savedAt || Date.now()) + '）'
      : '已連線';

    var pending = S.queue ? S.queue.pendingCount() : 0;
    $('hdr-pending').hidden = pending === 0;
    $('hdr-pending').textContent = '待送 ' + pending + ' 筆';
    var rejected = S.queue ? S.queue.rejectedCount() : 0;
    $('hdr-rejected').hidden = rejected === 0;
    $('hdr-rejected').textContent = rejected + ' 筆被退回';
    if (rejected === 0) closeRejectedPanel();
    else if (!$('rejected-panel').hidden) renderRejectedList();
  }

  function closeRejectedPanel() {
    $('rejected-panel').hidden = true;
    $('hdr-rejected').setAttribute('aria-expanded', 'false');
  }

  function renderRejectedList() {
    var ul = $('rejected-list');
    ul.textContent = '';
    S.queue.list().filter(function (e) { return e.status === 'rejected'; }).forEach(function (e) {
      var li = el('li');
      var p = e.payload || {};
      li.appendChild(el('p', 'rejected-reason', e.reason || '後端拒絕此紀錄'));
      li.appendChild(el('p', 'rejected-meta',
        '品名 ' + String(p.product || '') + '　模號 ' + String(p.mold || '') + '　人員 ' + String(p.inspector || '')));
      var del = el('button', 'rejected-del', S.confirmDelete === e.id ? '再按一次確認刪除' : '刪除本機紀錄');
      del.type = 'button';
      if (S.confirmDelete === e.id) del.classList.add('confirm');
      del.addEventListener('click', function () {
        if (S.confirmDelete === e.id) {
          S.confirmDelete = null;
          S.queue.remove(e.id);
        } else {
          S.confirmDelete = e.id;
        }
        renderHeader();
        renderRejectedList();
      });
      li.appendChild(del);
      ul.appendChild(li);
    });
  }

  // ---------- 表單建構 ----------
  function buildStaticControls() {
    var cat = $('f-category');
    Logic.CATEGORIES.forEach(function (c) {
      var b = el('button', 'tog', c);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', 'false');
      b.dataset.value = c;
      b.addEventListener('click', function () {
        S.form.category = c;
        renderToggles();
        clearError('category');
        onFormChanged();
      });
      cat.appendChild(b);
    });

    var defects = $('f-defects');
    Logic.DEFECTS.forEach(function (d) {
      var b = el('button', 'tog', d);
      b.type = 'button';
      b.setAttribute('aria-pressed', 'false');
      b.dataset.value = d;
      b.addEventListener('click', function () {
        var i = S.form.defects.indexOf(d);
        if (i >= 0) S.form.defects.splice(i, 1); else S.form.defects.push(d);
        renderToggles();
        clearError('defects');
        onFormChanged();
      });
      defects.appendChild(b);
    });

    var judge = $('f-judgment');
    Logic.JUDGMENTS.forEach(function (j) {
      var b = el('button', 'tog', j);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', 'false');
      b.dataset.value = j;
      b.addEventListener('click', function () {
        S.form.judgment = j;
        renderToggles();
        clearError('judgment');
        onFormChanged();
      });
      judge.appendChild(b);
    });
  }

  function renderToggles() {
    var f = S.form;
    Array.prototype.forEach.call($('f-category').children, function (b) {
      b.setAttribute('aria-checked', String(f.category === b.dataset.value));
    });
    Array.prototype.forEach.call($('f-judgment').children, function (b) {
      b.setAttribute('aria-checked', String(f.judgment === b.dataset.value));
    });
    Array.prototype.forEach.call($('f-defects').children, function (b) {
      b.setAttribute('aria-pressed', String(f.defects.indexOf(b.dataset.value) >= 0));
    });
  }

  function renderInspectors() {
    var sel = $('f-inspector');
    var keep = S.form ? S.form.inspector : '';
    sel.textContent = '';
    var ph = el('option', '', '請選擇');
    ph.value = '';
    sel.appendChild(ph);
    S.init.inspectors.forEach(function (n) {
      var o = el('option', '', n);
      o.value = n;
      sel.appendChild(o);
    });
    if (S.ctx.inspectors.has(keep)) sel.value = keep; else { sel.value = ''; if (S.form) S.form.inspector = ''; }
  }

  function renderTempPlaceholders() {
    var t = S.lastTemps;
    $('f-tempUpper').placeholder = t.tempUpper !== null ? '上一筆 ' + t.tempUpper : '°C';
    $('f-tempLower').placeholder = t.tempLower !== null ? '上一筆 ' + t.tempLower : '°C';
  }

  function specDate(ts) {
    var ms = Date.parse(ts);
    if (!isFinite(ms)) return '';
    return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function renderSpec() {
    var body = $('spec-body');
    var time = $('spec-time');
    body.classList.remove('warn');
    var spec = S.form.product ? S.ctx.specs[Logic.normalizeText(S.form.product)] : null;
    if (!spec) {
      body.textContent = '選擇品名後顯示';
      time.textContent = '';
      return;
    }
    if (spec.invalid) {
      body.textContent = '規格有誤（下限 ≥ 上限），請通知管理者';
      body.classList.add('warn');
    } else {
      body.textContent = '下限 ' + spec.lower + '　上限 ' + spec.upper;
    }
    var d = specDate(spec.timestamp);
    time.textContent = d ? '規格版本 ' + d : '';
  }

  function syncInputsFromForm() {
    var f = S.form;
    $('f-product').value = f.product;
    $('f-mold').value = f.mold;
    $('f-tempUpper').value = f.tempUpper;
    $('f-tempLower').value = f.tempLower;
    $('f-thickness').value = f.thickness;
    $('f-abnormal').value = f.abnormal;
    $('f-measure').value = f.measure;
    $('f-inspector').value = f.inspector;
    renderToggles();
    renderSpec();
    closeCombo();
    $('product-none').hidden = true;
  }

  // ---------- 錯誤顯示 ----------
  function fieldBox(field) {
    return document.querySelector('.field[data-field="' + field + '"]');
  }
  function clearError(field) {
    var box = fieldBox(field);
    if (!box) return;
    box.classList.remove('has-error');
    var p = box.querySelector('.err');
    p.hidden = true;
    p.textContent = '';
  }
  function clearAllErrors() {
    Core.FIELD_ORDER.forEach(clearError);
    $('form-err').hidden = true;
    $('form-err').textContent = '';
  }
  function showError(field, message) {
    var box = fieldBox(field);
    if (!box) return false;
    box.classList.add('has-error');
    var p = box.querySelector('.err');
    p.textContent = message;
    p.hidden = false;
    return true;
  }
  function focusField(field) {
    var box = fieldBox(field);
    if (!box) return;
    box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    var target = FOCUS_ID[field] ? $(FOCUS_ID[field]) : box.querySelector('button');
    if (target) target.focus({ preventScroll: true });
  }
  // 顯示一批錯誤，回傳第一個（依畫面順序）有對應欄位的欄位名
  function showErrors(errors) {
    clearAllErrors();
    var firstByField = {};
    var general = [];
    errors.forEach(function (e) {
      if (fieldBox(e.field)) { if (!firstByField[e.field]) firstByField[e.field] = e.message; }
      else if (e.message) general.push(e.message);
    });
    Object.keys(firstByField).forEach(function (f) { showError(f, firstByField[f]); });
    if (general.length > 0) {
      $('form-err').textContent = general.join('；');
      $('form-err').hidden = false;
    }
    var first = Core.FIELD_ORDER.filter(function (f) { return firstByField[f]; })[0];
    if (first) focusField(first);
    else if (general.length > 0) $('form-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return first;
  }

  function renderMissing() {
    var n = Core.missingFields(S.form, S.ctx).length;
    $('bar-missing').textContent = n === 0 ? '資料齊全' : '尚缺 ' + n + ' 項';
  }

  // ---------- 草稿（2.1 期）----------
  function saveDraftNow() {
    if (S.draftTimer !== null) { clearTimeout(S.draftTimer); S.draftTimer = null; }
    if (S.screen !== 'screen-form' || !S.form || !S.machine) return;
    Core.saveDraft(store, S.machine, S.form, Date.now());
  }
  function cancelDraftTimer() {
    if (S.draftTimer !== null) { clearTimeout(S.draftTimer); S.draftTimer = null; }
  }
  function scheduleDraft() {
    cancelDraftTimer();
    S.draftTimer = setTimeout(saveDraftNow, DRAFT_DEBOUNCE_MS);
  }
  function onFormChanged() {
    renderMissing();
    scheduleDraft();
  }

  // ---------- 浮動提示（2.1 期）----------
  function hideToast() {
    if (S.toastTimer !== null) { clearTimeout(S.toastTimer); S.toastTimer = null; }
    $('toast').hidden = true;
  }
  function showToast(text) {
    $('toast-text').textContent = text;
    $('toast').hidden = false;
    if (S.toastTimer !== null) clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(hideToast, TOAST_MS);
  }

  // ---------- 品名 combobox ----------
  function openCombo(query) {
    var list = $('product-list');
    var items = Core.searchProducts(S.init.specs, query);
    S.comboItems = items;
    S.comboIndex = -1;
    list.textContent = '';
    items.forEach(function (s, i) {
      var li = el('li', '', s.product);
      li.id = 'opt-' + i;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', 'false');
      li.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
      li.addEventListener('click', function () { chooseProduct(s.product); });
      list.appendChild(li);
    });
    list.hidden = items.length === 0;
    $('f-product').setAttribute('aria-expanded', String(items.length > 0));
    $('f-product').removeAttribute('aria-activedescendant');
    renderNoProduct(query, items.length);
  }

  function closeCombo() {
    $('product-list').hidden = true;
    $('f-product').setAttribute('aria-expanded', 'false');
    $('f-product').removeAttribute('aria-activedescendant');
    S.comboIndex = -1;
  }

  // 搜尋無結果：顯示「找不到品名？」與新增按鈕（內容在 index.html）
  function renderNoProduct(query, count) {
    $('product-none').hidden = query.trim() === '' || count > 0;
  }

  function chooseProduct(name) {
    S.form.product = name;
    $('f-product').value = name;
    closeCombo();
    $('product-none').hidden = true;
    clearError('product');
    renderSpec();
    onFormChanged();
  }

  function moveCombo(delta) {
    var n = S.comboItems.length;
    if (n === 0) return;
    S.comboIndex = (S.comboIndex + delta + n) % n;
    Array.prototype.forEach.call($('product-list').children, function (li, i) {
      li.setAttribute('aria-selected', String(i === S.comboIndex));
    });
    var cur = $('opt-' + S.comboIndex);
    $('f-product').setAttribute('aria-activedescendant', 'opt-' + S.comboIndex);
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }

  function bindCombo() {
    var input = $('f-product');
    input.addEventListener('input', function () {
      var q = input.value;
      var key = Logic.normalizeText(q);
      var exact = S.init.specs.filter(function (s) { return Logic.normalizeText(s.product) === key; })[0];
      S.form.product = exact && key !== '' ? exact.product : '';
      openCombo(q);
      renderSpec();
      clearError('product');
      onFormChanged();
    });
    input.addEventListener('focus', function () { openCombo(input.value); });
    input.addEventListener('blur', function () { closeCombo(); });
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        if ($('product-list').hidden) openCombo(input.value);
        moveCombo(1);
      } else if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        moveCombo(-1);
      } else if (ev.key === 'Enter') {
        if (S.comboIndex >= 0 && S.comboItems[S.comboIndex]) {
          ev.preventDefault();
          chooseProduct(S.comboItems[S.comboIndex].product);
        } else {
          ev.preventDefault();
        }
      } else if (ev.key === 'Escape') {
        closeCombo();
      }
    });
  }

  // ---------- 其他輸入綁定 ----------
  function bindInputs() {
    $('f-inspector').addEventListener('change', function () {
      S.form.inspector = $('f-inspector').value;
      clearError('inspector');
      onFormChanged();
    });
    [['f-mold', 'mold'], ['f-tempUpper', 'tempUpper'], ['f-tempLower', 'tempLower'],
      ['f-thickness', 'thickness'], ['f-abnormal', 'abnormal'], ['f-measure', 'measure']].forEach(function (p) {
      $(p[0]).addEventListener('input', function () {
        S.form[p[1]] = $(p[0]).value;
        clearError(p[1]);
        onFormChanged();
      });
    });
    Array.prototype.forEach.call(document.querySelectorAll('.step-btn'), function (b) {
      b.addEventListener('click', function () {
        var key = b.dataset.target;
        var v = Core.stepValue(S.form[key], S.lastTemps[key], Number(b.dataset.step));
        if (v === null) { $('f-' + key).focus(); return; }
        S.form[key] = String(v);
        $('f-' + key).value = String(v);
        clearError(key);
        onFormChanged();
      });
    });
    bindCombo();
    $('screen-form').addEventListener('submit', function (ev) { ev.preventDefault(); });
    $('btn-submit').addEventListener('click', onSubmit);
    $('btn-again').addEventListener('click', onAgain);
    $('spec-add').addEventListener('click', function () { enterSpecAdd(); });
    $('spec-add-none').addEventListener('click', function () { enterSpecAdd(); });
    bindSpecScreen();
    $('btn-retry').addEventListener('click', function () { start(); });
    $('hdr-rejected').addEventListener('click', function () {
      var open = $('rejected-panel').hidden;
      $('rejected-panel').hidden = !open;
      $('hdr-rejected').setAttribute('aria-expanded', String(open));
      if (open) renderRejectedList();
    });
  }

  // ---------- 送出 ----------
  function setSubmitting(on) {
    S.submitting = on;
    $('btn-submit').disabled = on;
    $('btn-submit').textContent = on ? '送出中…' : '送出';
  }

  function sendPayload(payload) {
    return Core.postSubmit(window.fetch.bind(window), cfg.apiUrl, payload, TIMEOUT);
  }

  async function onSubmit() {
    if (S.submitting) return;
    var errors = Core.formErrors(S.form, S.ctx, new Date());
    if (errors.length > 0) {
      showErrors(errors);
      return;
    }
    clearAllErrors();
    saveDraftNow();
    setSubmitting(true);
    var form = S.form;
    var now = new Date();
    var payload = Core.buildPayload(form, now);
    var r = await Core.submitOrQueue(payload, sendPayload, S.queue);
    setSubmitting(false);
    if (r.kind === 'rejected') {
      showErrors(r.errors);
      scheduleDraft();
      return;
    }
    if (r.kind === 'queue-failed') {
      $('form-err').textContent = '無法存到本機（儲存空間已滿或被停用），請稍後再試，內容保留在畫面上。';
      $('form-err').hidden = false;
      $('form-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
      scheduleDraft();
      return;
    }
    cancelDraftTimer();
    S.form = Core.afterSuccess(form, store, S.machine, undefined, now.getTime());
    S.lastTemps = Core.lastTemps(store, S.machine);
    showDone(payload, r.kind === 'queued', now.getTime());
    if (r.kind === 'ok') flush();
    renderHeader();
  }

  // 完成畫面：狀態章、摘要表、主訊息。之後補送成功只會更新頁首待送數字，這裡不再變動。
  function showDone(payload, queued, atMs) {
    var stamp = $('done-stamp');
    stamp.classList.toggle('queued', queued);
    $('done-mark').textContent = queued ? '…' : '✓';
    $('done-state').textContent = queued ? '已存到手機，等待上傳' : '已送出';
    $('done-sub').textContent = queued
      ? '連上網路後自動上傳，不要重填。上傳前請勿清除瀏覽器資料。'
      : hhmm(atMs) + ' 寫入紀錄表';
    var tbody = $('done-summary');
    tbody.textContent = '';
    Core.buildSummary(payload).forEach(function (row) {
      var tr = el('tr');
      tr.appendChild(el('th', '', row.label)).scope = 'row';
      tr.appendChild(el('td', row.ng ? 'ng' : '', row.value));
      tbody.appendChild(tr);
    });
    $('done-headline').textContent = Core.doneHeadline(S.machine, payload.category, queued);
    showScreen('screen-done');
    stamp.focus({ preventScroll: true });
  }

  function onAgain() {
    clearAllErrors();
    renderTempPlaceholders();
    syncInputsFromForm();
    renderMissing();
    $('recent-box').hidden = true; // 使用者主動再填，不再提醒
    showScreen('screen-form');
    var mold = $('f-mold');
    mold.scrollIntoView({ block: 'center' });
    mold.focus({ preventScroll: true });
    mold.select();
    scheduleDraft();
  }

  // ---------- 表單第一次顯示時：還原草稿、決定 5 分鐘提醒（之後不再變動）----------
  function renderRecent(serverRecent, online) {
    var box = $('recent-box');
    var pendingIds = S.queue.list().filter(function (e) { return e.status === 'pending'; })
      .map(function (e) { return e.id; });
    var merged = Core.mergeRecent(serverRecent, Core.loadLocalRecent(store, S.machine), pendingIds,
      Date.now(), online, S.machine);
    if (!merged) { box.hidden = true; return; }
    $('recent-title').textContent = merged.title;
    var ul = $('recent-list');
    ul.textContent = '';
    merged.items.forEach(function (it) { ul.appendChild(el('li', '', Core.recentLine(it))); });
    box.hidden = false;
  }

  function restoreDraft() {
    var d = Core.loadDraft(store, S.machine, Date.now(), S.ctx);
    if (!d) return;
    if (d.inspector === '' && S.form) d.inspector = S.form.inspector;
    S.form = d;
    renderInspectors();
    syncInputsFromForm();
    renderMissing();
    // 只剩保留欄位（人員、類別、模號）時靜默還原，不提示
    if (Core.draftHasContent(d)) showToast('已還原未送出的內容');
  }

  function firstDisplay(serverRecent, online) {
    if (S.shown) return;
    S.shown = true;
    restoreDraft();
    renderRecent(serverRecent, online);
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden' && S.draftTimer !== null) saveDraftNow();
  }

  // ---------- 2.2 期：新增／更新品名規格（同一頁切換）----------
  var SPEC_FOCUS_ID = {
    product: 's-product', lower: 's-lower', upper: 's-upper', registrant: 's-registrant', confirmUpdate: 's-confirm'
  };
  var SPEC_FIELDS = ['product', 'lower', 'upper', 'registrant', 'confirmUpdate'];
  var LEAVE_FALLBACK_MS = 600;

  function sbox(field) { return document.querySelector('.field[data-sfield="' + field + '"]'); }
  function setSpecError(field, message) {
    var box = sbox(field);
    if (!box) return;
    var p = box.querySelector('.err');
    box.classList.toggle('has-error', !!message);
    p.textContent = message || '';
    p.hidden = !message;
  }

  function specHasContent() {
    return !!S.spec && Core.specDraftHasContent(S.spec.draft, S.spec.initialProduct);
  }

  function pushSpecState() {
    try { history.pushState({ screen: 'specAdd' }, ''); } catch (e) { /* 不影響使用 */ }
  }

  // 進入。fromForward：使用者用「前進」回到歷史中的新增畫面，此時不能再 pushState
  function enterSpecAdd(fromForward) {
    if (S.screen !== 'screen-form' && !fromForward) return;
    if (S.screen === 'screen-spec') return;
    if (!S.init || !S.form) return;
    var keyword = fromForward === true ? '' : $('f-product').value;
    S.formScrollY = window.scrollY || 0;
    S.spec = {
      draft: Core.newSpecDraft(keyword, S.form.inspector),
      initialProduct: keyword.trim(),
      offline: !isOnline(),
      sending: false,
      uncertain: false,
      leavingByCode: false,
      showAll: false,
      serverErrors: {},
      existingFromServer: null,
      confirming: false
    };
    if (fromForward !== true) pushSpecState();
    showScreen('screen-spec');
    renderSpecInputs();
    renderSpecScreen();
    if (!S.spec.offline) $('s-product').focus({ preventScroll: true });
  }

  function exitSpecScreen() {
    S.spec = null;
    showScreen('screen-form');
    window.scrollTo(0, S.formScrollY);
    if (S.pendingToast) { showToast(S.pendingToast); S.pendingToast = ''; }
  }

  // 程式自己離開：先設旗標再 history.back()；popstate 看到旗標就只回表單、不確認
  function leaveSpecByCode() {
    if (!S.spec) return;
    var act = Core.specNavLeave({ leavingByCode: S.spec.leavingByCode, hasContent: specHasContent() });
    S.spec.leavingByCode = act.leavingByCode;
    S.spec.confirming = false;
    if (act.back) history.back();
    // 保險：popstate 沒有如期觸發時，強制回到表單
    setTimeout(function () {
      if (S.screen === 'screen-spec' && S.spec && S.spec.leavingByCode) exitSpecScreen();
    }, LEAVE_FALLBACK_MS);
  }

  function onPopState(ev) {
    if (S.screen !== 'screen-spec' || !S.spec) {
      if (ev && ev.state && ev.state.screen === 'specAdd' && S.screen === 'screen-form') enterSpecAdd(true);
      return;
    }
    var act = Core.specNavOnPop({ leavingByCode: S.spec.leavingByCode, hasContent: specHasContent() });
    S.spec.leavingByCode = act.leavingByCode;
    if (act.confirm) {
      if (act.push) pushSpecState(); // 歷史已退一層，立刻補回
      S.spec.confirming = true;
      renderSpecBar();
      return;
    }
    if (act.show === 'form') exitSpecScreen();
  }

  function specSpecs() { return S.init.specs; }

  // 目前的檢查結果（含伺服器回報的 existing）
  function specCheck() {
    var chk = Core.specAddCheck(S.spec.draft, specSpecs(), S.ctx.inspectors);
    if (!chk.existing && S.spec.existingFromServer) chk.existing = S.spec.existingFromServer;
    return chk;
  }

  function renderSpecInputs() {
    var d = S.spec.draft;
    $('s-product').value = d.product;
    $('s-lower').value = d.lower;
    $('s-upper').value = d.upper;
    var sel = $('s-registrant');
    sel.textContent = '';
    var ph = el('option', '', '請選擇');
    ph.value = '';
    sel.appendChild(ph);
    S.init.inspectors.forEach(function (n) {
      var o = el('option', '', n);
      o.value = n;
      sel.appendChild(o);
    });
    if (S.ctx.inspectors.has(d.registrant)) sel.value = d.registrant; else { sel.value = ''; d.registrant = ''; }
  }

  function renderSpecBar() {
    var sp = S.spec;
    if (!sp) return;
    var chk = specCheck();
    $('spec-bar-main').hidden = sp.confirming;
    $('spec-discard').hidden = !sp.confirming;
    var save = $('btn-spec-save');
    save.disabled = sp.sending;
    save.textContent = sp.sending ? '儲存中…' : (sp.uncertain ? '重試' : (chk.existing ? '儲存更新' : '儲存品名規格'));
    $('btn-spec-cancel').disabled = sp.sending;
  }

  function renderSpecScreen() {
    var sp = S.spec;
    if (!sp) return;
    $('spec-offline').hidden = !sp.offline;
    $('spec-main').hidden = sp.offline;
    $('spec-bar').hidden = sp.offline;
    if (sp.offline) return;
    var d = sp.draft;
    var chk = specCheck();
    var existing = chk.existing;
    $('spec-title').textContent = existing ? '更新品名規格' : '新增品名規格';
    $('spec-retry-msg').hidden = !sp.uncertain;

    // 將存為
    var as = $('s-product-as');
    as.textContent = '';
    if (chk.normalized !== '') {
      as.appendChild(document.createTextNode('將存為 '));
      as.appendChild(el('b', '', chk.normalized));
    }
    as.hidden = chk.normalized === '';

    // 已存在區塊
    $('s-existing').hidden = !existing;
    if (existing) {
      $('s-existing-title').textContent = String(existing.product) + ' 已有規格';
      var when = specDate(existing.timestamp);
      $('s-existing-line').textContent = Core.fmtMm(existing.lower) + ' – ' + Core.fmtMm(existing.upper) + ' mm' +
        (when ? '（' + when + ' 版）' : '');
    }
    $('s-confirm').setAttribute('aria-checked', String(d.confirmUpdate === true));
    $('s-warn').hidden = !(existing && chk.changeWarn);

    // 錯誤：品名格式與上下限關係隨時顯示；其餘按過儲存後才顯示；伺服器回報的錯誤保留到下一次編輯
    var live = {};
    chk.errors.forEach(function (e) {
      var always = (e.field === 'product' && d.product.trim() !== '') ||
        ((e.field === 'lower' || e.field === 'upper') && e.message === '下限必須小於上限');
      if (always || sp.showAll) live[e.field] = e.message;
    });
    SPEC_FIELDS.forEach(function (f) {
      setSpecError(f, sp.serverErrors[f] || live[f] || '');
    });
    renderSpecBar();
  }

  function clearSpecServerState() {
    S.spec.serverErrors = {};
    $('spec-err').hidden = true;
    $('spec-err').textContent = '';
  }

  // 使用者改了欄位：清掉伺服器回報的錯誤；若正處於「不確定是否已儲存」，改用新的 requestId（內容已不同）
  function onSpecEdited() {
    var sp = S.spec;
    clearSpecServerState();
    if (sp.uncertain) {
      sp.uncertain = false;
      sp.draft.requestId = Core.newSpecDraft('', '').requestId;
    }
    renderSpecScreen();
  }

  function focusSpecField(field) {
    var box = sbox(field);
    var target = $(SPEC_FOCUS_ID[field]);
    if (box) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    if (target) target.focus({ preventScroll: true });
  }

  function bindSpecScreen() {
    $('s-product').addEventListener('input', function () {
      S.spec.draft = Core.onProductEdit(S.spec.draft, $('s-product').value);
      S.spec.existingFromServer = null;
      onSpecEdited();
    });
    $('s-lower').addEventListener('input', function () { S.spec.draft.lower = $('s-lower').value; onSpecEdited(); });
    $('s-upper').addEventListener('input', function () { S.spec.draft.upper = $('s-upper').value; onSpecEdited(); });
    $('s-registrant').addEventListener('change', function () { S.spec.draft.registrant = $('s-registrant').value; onSpecEdited(); });
    $('s-confirm').addEventListener('click', function () {
      S.spec.draft.confirmUpdate = !S.spec.draft.confirmUpdate;
      onSpecEdited();
    });
    $('btn-spec-save').addEventListener('click', onSpecSave);
    $('btn-spec-cancel').addEventListener('click', function () {
      if (!S.spec || S.spec.sending) return;
      if (specHasContent()) { S.spec.confirming = true; renderSpecBar(); $('btn-spec-keep').focus({ preventScroll: true }); }
      else leaveSpecByCode();
    });
    $('btn-spec-discard').addEventListener('click', function () { leaveSpecByCode(); });
    $('btn-spec-keep').addEventListener('click', function () {
      S.spec.confirming = false;
      renderSpecBar();
      $('s-product').focus({ preventScroll: true });
    });
    $('btn-spec-offline-back').addEventListener('click', function () { leaveSpecByCode(); });
    $('screen-spec').addEventListener('submit', function (ev) { ev.preventDefault(); });
    window.addEventListener('popstate', onPopState);
  }

  function showSpecRejections(errors) {
    var sp = S.spec;
    sp.serverErrors = {};
    var general = [];
    errors.forEach(function (e) {
      if (SPEC_FIELDS.indexOf(e.field) >= 0) { if (!sp.serverErrors[e.field]) sp.serverErrors[e.field] = e.message; }
      else if (e.message) general.push(e.message);
    });
    sp.showAll = true;
    if (general.length > 0) {
      $('spec-err').textContent = general.join('；');
      $('spec-err').hidden = false;
    }
    renderSpecScreen();
    var first = SPEC_FIELDS.filter(function (f) { return sp.serverErrors[f]; })[0];
    if (first) focusSpecField(first);
    else if (general.length > 0) $('spec-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // 成功：併入規格清單與快取、選取該品名、準備浮動提示
  function applySpecSaved(res, payload, onScreen) {
    var key = Logic.normalizeText(payload.product);
    var hadBefore = !!S.ctx.specs[key];
    var spec = res.spec && typeof res.spec === 'object' ? res.spec : {
      product: key, lower: payload.lower, upper: payload.upper, timestamp: new Date().toISOString()
    };
    var merged = Core.mergeSpec(S.init, spec);
    if (merged === S.init) return; // 回應內容不合理：不動清單
    var updated = res.updated === true || (res.duplicate === true && hadBefore);
    S.init = merged;
    S.ctx = Core.buildCtx(S.init);
    Core.saveCache(store, S.machine, S.init, Date.now());
    var name = Logic.normalizeText(spec.product);
    var switched = S.form.product !== '' && Logic.normalizeText(S.form.product) !== name;
    S.form.product = name;
    $('f-product').value = name;
    closeCombo();
    $('product-none').hidden = true;
    clearError('product');
    renderSpec();
    renderMissing();
    scheduleDraft();
    S.pendingToast = Core.specToast(S.ctx.specs[name] || spec, updated, switched);
    if (!onScreen) { showToast(S.pendingToast); S.pendingToast = ''; }
  }

  async function onSpecSave() {
    var sp = S.spec;
    if (!sp || sp.sending) return;
    var chk = specCheck();
    if (chk.errors.length > 0) {
      sp.showAll = true;
      clearSpecServerState();
      renderSpecScreen();
      focusSpecField(chk.errors[0].field);
      return;
    }
    var payload = Core.buildSpecPayload(sp.draft);
    sp.sending = true;
    sp.showAll = true;
    renderSpecBar();
    var res = await Core.postSpec(window.fetch.bind(window), cfg.apiUrl, payload, TIMEOUT);
    sp.sending = false;
    var kind = Core.classifySpecResponse(res);
    var here = S.spec === sp && S.screen === 'screen-spec';
    if (kind === 'ok') {
      sp.uncertain = false;
      applySpecSaved(res, payload, here);
      if (here) leaveSpecByCode(); // 儲存成功：程式離開，不出現放棄確認
      return;
    }
    if (!here) return; // 已離開（放棄）：失敗不必處理
    if (kind === 'needConfirm') {
      sp.uncertain = false;
      if (res.existing && typeof res.existing === 'object') sp.existingFromServer = res.existing;
      sp.draft.confirmUpdate = false;
      showSpecRejections(Core.rejectionErrors(res));
      return;
    }
    if (kind === 'rejected') {
      sp.uncertain = false;
      showSpecRejections(Core.rejectionErrors(res));
      return;
    }
    sp.uncertain = true; // 網路錯誤、逾時、非 JSON、伺服器錯誤：同一個 requestId 重送不會重複新增
    renderSpecScreen();
    $('spec-retry-msg').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // ---------- 補送 ----------
  var flushTimer = null;
  async function flush() {
    if (!S.queue || S.queue.pendingCount() === 0) return;
    if (!isOnline()) return;
    await Core.flushQueue(S.queue, sendPayload);
    renderHeader();
  }
  function startFlushTimer() {
    if (flushTimer !== null) return;
    flushTimer = setInterval(function () {
      if (S.fromCache) refreshInit();
      flush();
    }, FLUSH_INTERVAL_MS);
  }

  // ---------- 啟動 ----------
  function showMachineError(msg) {
    $('machine-error-msg').textContent = msg;
    showScreen('screen-machine-error');
  }

  function applyInit(init, fromCache, savedAt) {
    var firstTime = S.form === null;
    S.init = init;
    S.ctx = Core.buildCtx(init);
    S.fromCache = fromCache;
    S.savedAt = savedAt;
    S.lastTemps = Core.lastTemps(store, S.machine);
    if (firstTime) {
      S.form = Core.newForm(S.machine);
      var saved = Core.loadInspector(store);
      if (S.ctx.inspectors.has(saved)) S.form.inspector = saved;
    }
    renderInspectors();
    renderTempPlaceholders();
    if (firstTime) syncInputsFromForm(); else renderSpec();
    renderMissing();
    renderHeader();
  }

  // 背景重新取得 init（離線資料使用中，恢復連線後）
  async function refreshInit() {
    if (!S.machine || !isOnline()) return;
    var res = await Core.fetchInit(window.fetch.bind(window), cfg.apiUrl, S.machine, TIMEOUT);
    var kind = Core.classifyInit(res);
    if (kind === 'ok') {
      Core.saveCache(store, S.machine, res, Date.now());
      applyInit(res, false, Date.now());
      if (S.form.product && !S.ctx.specs[Logic.normalizeText(S.form.product)]) {
        S.form.product = '';
        $('f-product').value = '';
        renderSpec();
        renderMissing();
      }
    } else if (kind === 'machine-error') {
      Core.dropCache(store, S.machine);
    }
  }

  async function start() {
    S.machine = Core.parseMachineParam(window.location.search);
    if (S.machine === null) {
      showMachineError('網址缺少機台號碼，或機台號碼格式不正確。');
      return;
    }
    S.queue = Core.createQueue(store);
    showScreen('screen-loading');
    var kind = 'failed';
    var res = null;
    if (isOnline()) {
      res = await Core.fetchInit(window.fetch.bind(window), cfg.apiUrl, S.machine, TIMEOUT);
      kind = Core.classifyInit(res);
    }
    if (kind === 'machine-error') {
      Core.dropCache(store, S.machine);
      S.machine = null;
      showMachineError('機台號碼無效或不在機台清單。');
      return;
    }
    if (kind === 'ok') {
      var now = Date.now();
      Core.saveCache(store, S.machine, res, now);
      applyInit(res, false, now);
      firstDisplay(res.recent, true);
      showScreen('screen-form');
    } else {
      var cached = Core.loadCache(store, S.machine);
      if (cached) {
        applyInit(cached.init, true, cached.savedAt);
        firstDisplay(null, false);
        showScreen('screen-form');
      } else {
        showScreen('screen-load-failed');
        return;
      }
    }
    startFlushTimer();
    flush();
  }

  function registerWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* 不影響使用 */ });
    }
  }

  function init() {
    buildStaticControls();
    S.form = null;
    // bindInputs 需要 S.form 存在才會被操作；事件觸發時表單已建立
    bindInputs();
    window.addEventListener('online', function () {
      renderHeader();
      if (S.fromCache) refreshInit();
      flush();
    });
    window.addEventListener('offline', renderHeader);
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', function () { if (S.draftTimer !== null) saveDraftNow(); });
    registerWorker();
    start();
  }

  init();
})();
