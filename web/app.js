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
  var SCREENS = ['screen-loading', 'screen-machine-error', 'screen-load-failed', 'screen-login', 'screen-form', 'screen-spec', 'screen-mgr', 'screen-done'];
  var FOCUS_ID = {
    product: 'f-product', mold: 'f-mold', tempUpper: 'f-tempUpper',
    tempLower1: 'f-tempLower1', tempLower2: 'f-tempLower2', tempLower3: 'f-tempLower3',
    thicknessMin: 'f-thicknessMin', thicknessMax: 'f-thicknessMax', membraneMin: 'f-membraneMin', membraneMax: 'f-membraneMax',
    abnormal: 'f-abnormal', measure: 'f-measure'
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
    lastTemps: { tempUpper: null, tempLower1: null, tempLower2: null, tempLower3: null },
    lastThickEdited: 'thicknessMax', // 最小值＞最大值的錯誤標在使用者最後編輯的那一格
    lastMemEdited: 'membraneMax', // 防爆膜同上
    memPrev: null, // 3.7 期：上一次畫面依據的規格（判斷防爆膜欄位是否「因換品名而出現」）
    pick: null, // 品名全螢幕選單的狀態（null ＝ 沒開）
    staleProduct: '', // 草稿或清單更新後「已不在清單」的品名（S.form.product 為空）
    confirmDelete: null,
    screen: '',
    shown: false,
    spec: null, // 新增品名規格畫面的狀態（null ＝ 不在該畫面）
    mgr: null, // 3.4 期：品名規格管理畫面的狀態（null ＝ 不在該畫面；新增畫面從管理清單進入時仍保留）
    nav: { pending: null, swallow: false, formGuardUntil: 0, backBusy: false, backTimer: null }, // 程式自己退歷史後要接著做的事；前進鍵被退回時要吞掉的 popstate；退回填寫頁後的短時間內（高解析時間戳記）不把返回當成切換人員；返回鈕正在退一層
    formScrollY: 0,
    pendingToast: '',
    session: { inspector: '' }, // 3.3 期：目前登入人員（每次開頁都要重新登入，不跨頁面保存）
    formHist: false, // 歷史中是否有「填寫頁」那一層（返回鍵＝切換人員）
    loginPending: false, // 已呼叫 history.back() 準備回登入頁
    loginNotice: '',
    switchOpen: false, // 「切換人員？」面板是否開著
    draftUndecided: false, // 草稿屬於別人，使用者還沒選「清空」或「接著填」
    firstRecent: null,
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
    $('bar').hidden = id !== 'screen-form' || S.switchOpen;
    $('spec-bar').hidden = id !== 'screen-spec';
    if (id !== 'screen-form') closeSwitchPanel();
    $('hdr').hidden = !(id === 'screen-form' || id === 'screen-done' || id === 'screen-login');
    if (id !== 'screen-form' && id !== 'screen-done') closeRejectedPanel();
    applyMgrChrome(id);
    renderUserRow();
    renderNav();
    window.scrollTo(0, 0);
  }

  // 頁首的登入人員列（登入頁不顯示；「切換」只在填寫頁）
  function renderUserRow() {
    var name = S.session.inspector;
    var on = name !== '' && (S.screen === 'screen-form' || S.screen === 'screen-spec' || S.screen === 'screen-mgr' || S.screen === 'screen-done');
    $('hdr-user').hidden = !on;
    $('hdr-user-name').textContent = name;
    $('btn-switch').hidden = S.screen !== 'screen-form';
    $('btn-submit-sub').textContent = name !== '' ? '記在 ' + name + ' 名下' : '';
  }

  // ---------- 3.5 期：管理與新增畫面的導覽列 ----------
  // 返回鈕一律 history.back()，交給 popstate（onMgrPop、新增畫面的 specNavOnPop）；放棄確認只有那一套。
  // 防連點：已有一層在退（backBusy、S.nav.pending）或儲存中就不處理；popstate 處理後或保險逾時清掉旗標
  // （否則第二次返回會退過填寫頁，變成切換人員）
  function onNavBack() {
    var sending = (S.spec && S.screen === 'screen-spec' && S.spec.sending === true) || (S.mgr && S.screen === 'screen-mgr' && S.mgr.sending === true);
    if (Core.navBackBlocked({ busy: S.nav.backBusy, pending: S.nav.pending !== null, sending: sending })) return;
    S.nav.backBusy = true;
    if (S.nav.backTimer !== null) clearTimeout(S.nav.backTimer); // 舊計時器不能提前清掉這一次的旗標
    S.nav.backTimer = setTimeout(function () { S.nav.backBusy = false; S.nav.backTimer = null; }, LEAVE_FALLBACK_MS);
    history.back();
  }

  function navNow() { return typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now(); }
  function armFormGuard() { S.nav.formGuardUntil = navNow() + Core.BACK_GUARD_MS; }

  function navState() {
    if (S.screen === 'screen-spec' && S.spec) return { screen: 'spec', origin: S.spec.origin };
    if (S.screen === 'screen-mgr' && S.mgr) return { screen: 'mgr', mode: S.mgr.mode, view: S.mgr.view };
    return null;
  }

  function renderNav() {
    var st = navState();
    var nav = $('nav');
    nav.hidden = st === null;
    if (st === null) return;
    var info = Core.navInfo(Core.navKey(st));
    $('nav-back-text').textContent = info.backText;
    var title = info.title;
    if (st.screen === 'spec') title = S.spec.titleText || '新增品名規格';
    else if (st.view === 'detail' && S.mgr.item) title = S.mgr.item.product;
    else if (st.view === 'correct' || st.view === 'confirm') title = Core.correctNavTitle(st.view, S.mgr.corr ? S.mgr.corr.mode : '');
    var t = $('nav-title');
    t.textContent = title;
    t.classList.toggle('mono', st.screen === 'mgr' && st.view === 'detail');
    t.title = title;
    $('nav-machine').textContent = S.machine || '';
    $('nav-user').textContent = S.session.inspector;
    var strip = Core.offlineStripState({ screen: st.screen, mode: st.mode, offline: st.screen === 'spec' && S.spec.offline });
    $('nav-offline-mgr').hidden = strip.mgrHidden;
    $('nav-offline-spec').hidden = strip.specHidden;
    var cur = st.screen === 'spec' ? S.spec : S.mgr;
    $('nav-back').disabled = Core.navBackDisabled({ sending: cur.sending });
    if (Core.navPanelInert({ screen: st.screen, confirming: cur.confirming, panel: cur.panel === undefined ? null : cur.panel })) nav.setAttribute('inert', '');
    else nav.removeAttribute('inert');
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
        '品名 ' + String(p.product || '') + '　模號 ' + String(p.mold || '') + '　人員 ' + String(p.inspector || '') +
        (Core.membraneText(p) !== '' ? '　防爆膜 ' + Core.membraneText(p) : '')));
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

  function renderTempPlaceholders() {
    var t = S.lastTemps;
    $('f-tempUpper').placeholder = t.tempUpper !== null ? '上一筆 ' + t.tempUpper : '°C';
    [1, 2, 3].forEach(function (i) {
      var v = t['tempLower' + i];
      $('f-tempLower' + i).placeholder = v !== null && v !== undefined ? '上一筆 ' + v : '°C';
    });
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
    var memLine = $('spec-membrane');
    var mr = spec ? Core.membraneRangeText(Core.membraneOf(spec)) : '';
    memLine.hidden = mr === '';
    memLine.classList.add('nb');
    memLine.textContent = mr !== '' ? '防爆膜厚度 下限 ' + Core.membraneOf(spec).lower + '　上限 ' + Core.membraneOf(spec).upper : '';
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
    $('f-mold').value = f.mold;
    $('f-tempUpper').value = f.tempUpper;
    $('f-tempLower1').value = f.tempLower1;
    $('f-tempLower2').value = f.tempLower2;
    $('f-tempLower3').value = f.tempLower3;
    $('f-thicknessMin').value = f.thicknessMin;
    $('f-thicknessMax').value = f.thicknessMax;
    $('f-membraneMin').value = f.membraneMin || '';
    $('f-membraneMax').value = f.membraneMax || '';
    $('f-abnormal').value = f.abnormal;
    $('f-measure').value = f.measure;
    renderToggles();
    renderSpec();
    renderProductButton();
    S.memPrev = currentSpec(); // 不提示（還原草稿、初次顯示）
    renderMembraneGroup(Core.membraneVisible(S.memPrev));
  }

  // ---------- 3.7 期：防爆膜厚度欄位 ----------
  function currentSpec() {
    return S.form && S.ctx && S.form.product !== '' ? (S.ctx.specs[Logic.normalizeText(S.form.product)] || null) : null;
  }

  function renderMembraneGroup(visible) {
    $('membrane-group').hidden = !visible;
  }

  // 品名或規格改變後：依目前品名的規格顯示或隱藏防爆膜欄位，換到沒有防爆膜的品名就清空數值（決策在 Core.membraneOnProductChange）。
  // hint：因換品名而出現時提示一次
  function applyMembraneState(hint) {
    if (!S.form || !S.ctx) return;
    var spec = currentSpec();
    var r = Core.membraneOnProductChange(S.form, S.memPrev, spec);
    S.form.membraneMin = r.form.membraneMin;
    S.form.membraneMax = r.form.membraneMax;
    S.memPrev = spec;
    if (r.cleared) { clearError('membraneMin'); clearError('membraneMax'); }
    $('f-membraneMin').value = S.form.membraneMin;
    $('f-membraneMax').value = S.form.membraneMax;
    renderMembraneGroup(r.visible);
    renderMissing();
    if (r.cleared) scheduleDraft();
    if (hint === true && r.hint) showToast(Core.MEMBRANE_HINT);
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
    Core.remapThicknessErrors(Core.remapThicknessErrors(errors, S.lastThickEdited), S.lastMemEdited).forEach(function (e) {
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
    if (S.draftUndecided) return; // 別人的草稿還沒處理：不得覆寫
    Core.saveDraft(store, S.machine, S.form, Date.now());
  }
  function cancelDraftTimer() {
    if (S.draftTimer !== null) { clearTimeout(S.draftTimer); S.draftTimer = null; }
  }
  function scheduleDraft() {
    cancelDraftTimer();
    if (S.draftUndecided) return;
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
    $('toast-text').textContent = Core.noBreakRanges(text);
    $('toast').hidden = false;
    if (S.toastTimer !== null) clearTimeout(S.toastTimer);
    S.toastTimer = setTimeout(hideToast, TOAST_MS);
  }

  // ---------- 品名全螢幕選單（2.3 期）----------
  function renderProductButton() {
    if (!S.init || !S.form) return;
    var shown = S.form.product !== '' ? S.form.product : S.staleProduct;
    var info = Core.productButtonText(shown, S.init.specs);
    var t = $('f-product-text');
    t.textContent = info.text;
    t.classList.toggle('ph', info.placeholder);
    t.classList.toggle('mono', !info.placeholder);
    t.classList.toggle('missing', info.missing);
    $('f-product').classList.toggle('stale', info.missing);
  }

  function chooseProduct(name) {
    S.form.product = name;
    S.staleProduct = '';
    renderProductButton();
    clearError('product');
    renderSpec();
    applyMembraneState(true);
    onFormChanged();
  }

  // 這台機台最近用過：後端 init.recentProducts ＋ 本機已送出或待送的紀錄
  function pickRecent() {
    var local = Core.loadLocalRecent(store, S.machine).map(function (e) { return { product: e.product, atMs: e.atMs }; });
    return Core.mergeRecentProducts(S.init.recentProducts, local, S.init.specs, Core.RECENT_PRODUCTS_LIMIT, S.ctx.aliases);
  }

  function renderPicker() {
    var p = S.pick;
    if (!p) return;
    var q = $('pp-q').value;
    var data = Core.pickerItems(S.init.specs, q, p.recent);
    var list = $('pp-list');
    list.textContent = '';
    var selKey = Logic.normalizeText(S.form.product);
    if (data.empty) {
      list.appendChild(el('p', 'pp-empty', q.trim() !== '' ? '找不到 ' + q.trim() : '目前沒有品名資料'));
      return;
    }
    data.groups.forEach(function (g) {
      var grp = el('div', 'pp-group');
      grp.setAttribute('role', 'group');
      var h = el('div', 'pp-gh', g.title);
      h.id = 'pp-g-' + g.key;
      grp.setAttribute('aria-labelledby', h.id);
      grp.appendChild(h);
      g.items.forEach(function (it) {
        var row = el('div', 'pp-row');
        row.setAttribute('role', 'option');
        row.tabIndex = 0;
        row.setAttribute('aria-selected', String(selKey !== '' && Logic.normalizeText(it.product) === selKey));
        row.appendChild(el('span', 'pp-name mono', it.product));
        row.appendChild(el('span', it.invalid ? 'pp-spec bad' : 'pp-spec', it.specText));
        row.addEventListener('click', function () { onPickRow(it.product); });
        row.addEventListener('keydown', function (ev) {
          if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onPickRow(it.product); }
        });
        grp.appendChild(row);
      });
      list.appendChild(grp);
    });
  }

  // 容器高度＝可視區高度、頂端＝可視區位移（iOS 鍵盤開關時跟著變）
  function layoutPicker() {
    var sc = $('screen-product');
    var vv = window.visualViewport;
    sc.style.height = (vv ? vv.height : window.innerHeight) + 'px';
    sc.style.top = (vv ? vv.offsetTop : 0) + 'px';
  }

  function setPickerBackdrop(on) {
    ['hdr', 'rejected-panel', 'main-wrap', 'toast', 'bar', 'spec-bar'].forEach(function (id) {
      var e = $(id);
      if (!e) return;
      if (on) e.setAttribute('inert', ''); else e.removeAttribute('inert');
    });
  }

  function openPicker() {
    if (S.pick || S.screen !== 'screen-form' || !S.init || !S.form) return;
    var y = window.scrollY || 0;
    S.pick = { leavingByCode: false, scrollY: y, recent: pickRecent() };
    try { history.pushState({ screen: Core.PICK_SCREEN }, ''); } catch (e) { /* 不影響使用 */ }
    // 鎖住 body 捲動（關閉時還原位置）
    document.body.style.position = 'fixed';
    document.body.style.top = (-y) + 'px';
    document.body.style.left = '0';
    document.body.style.right = '0';
    setPickerBackdrop(true);
    $('pp-q').value = '';
    renderPicker();
    $('screen-product').hidden = false;
    layoutPicker();
    if (window.visualViewport) {
      window.visualViewport.addEventListener('resize', layoutPicker);
      window.visualViewport.addEventListener('scroll', layoutPicker);
    }
    window.addEventListener('resize', layoutPicker);
    $('f-product').setAttribute('aria-expanded', 'true');
    $('pp-list').scrollTop = 0;
    var sel = $('pp-list').querySelector('[aria-selected="true"]');
    if (sel) sel.scrollIntoView({ block: 'center' });
    $('pp-title').focus({ preventScroll: true });
  }

  // 只收 UI（不動歷史）。opts.focus === false：不把焦點放回品名按鈕（接著要進新增畫面）
  function closePicker(opts) {
    var p = S.pick;
    if (!p) return;
    S.pick = null;
    $('screen-product').hidden = true;
    if (window.visualViewport) {
      window.visualViewport.removeEventListener('resize', layoutPicker);
      window.visualViewport.removeEventListener('scroll', layoutPicker);
    }
    window.removeEventListener('resize', layoutPicker);
    document.body.style.position = '';
    document.body.style.top = '';
    document.body.style.left = '';
    document.body.style.right = '';
    setPickerBackdrop(false);
    window.scrollTo(0, p.scrollY);
    $('f-product').setAttribute('aria-expanded', 'false');
    if (!opts || opts.focus !== false) $('f-product').focus({ preventScroll: true });
  }

  // 程式自己關閉（選了一列、✕、Esc）：先設旗標再 history.back()；popstate 看到選單開著就收起。
  // 已在關閉中不會再 back（重入防護）。保險：popstate 沒有如期觸發時強制收起
  function leavePickByCode() {
    var p = S.pick;
    if (!p) return;
    var act = Core.pickNavLeave({ leavingByCode: p.leavingByCode });
    p.leavingByCode = act.leavingByCode;
    if (act.back) history.back();
    setTimeout(function () {
      if (S.pick === p) closePicker();
    }, LEAVE_FALLBACK_MS);
  }

  function onPickRow(name) {
    if (!S.pick || S.pick.leavingByCode) return;
    chooseProduct(name);
    leavePickByCode();
  }

  // 從選單進新增畫面：這一層歷史換成 specAdd（不再 push），關鍵字取搜尋框文字
  function onPickAdd() {
    if (!S.pick || S.pick.leavingByCode) return;
    var kw = $('pp-q').value;
    closePicker({ focus: false });
    enterSpecAdd(false, kw, true);
  }

  function bindPicker() {
    $('f-product').addEventListener('click', openPicker);
    $('pp-close').addEventListener('click', leavePickByCode);
    $('pp-add').addEventListener('click', onPickAdd);
    $('pp-manage').addEventListener('click', onPickManage);
    $('pp-q').addEventListener('input', function () {
      renderPicker();
      $('pp-list').scrollTop = 0;
    });
    // Enter 只收鍵盤，不自動選唯一結果
    $('pp-q').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); $('pp-q').blur(); }
    });
    $('screen-product').addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') { ev.preventDefault(); leavePickByCode(); }
    });
  }

  // ---------- 其他輸入綁定 ----------
  function bindInputs() {
    [['f-mold', 'mold'], ['f-tempUpper', 'tempUpper'], ['f-tempLower1', 'tempLower1'],
      ['f-tempLower2', 'tempLower2'], ['f-tempLower3', 'tempLower3'], ['f-thicknessMin', 'thicknessMin'],
      ['f-thicknessMax', 'thicknessMax'], ['f-membraneMin', 'membraneMin'], ['f-membraneMax', 'membraneMax'],
      ['f-abnormal', 'abnormal'], ['f-measure', 'measure']].forEach(function (p) {
      $(p[0]).addEventListener('input', function () {
        S.form[p[1]] = $(p[0]).value;
        if (p[1] === 'thicknessMin' || p[1] === 'thicknessMax') {
          S.lastThickEdited = p[1];
          // 兩格互相約束：改其中一格，另一格上「最小值不能大於最大值」的錯誤一併清除
          ['thicknessMin', 'thicknessMax'].forEach(function (k) {
            var box = fieldBox(k);
            var errEl = box && box.querySelector('.err');
            if (errEl && errEl.textContent === Logic.MIN_GT_MAX_MESSAGE) clearError(k);
          });
        }
        if (p[1] === 'membraneMin' || p[1] === 'membraneMax') {
          S.lastMemEdited = p[1];
          ['membraneMin', 'membraneMax'].forEach(function (k) {
            var box = fieldBox(k);
            var errEl = box && box.querySelector('.err');
            if (errEl && errEl.textContent === Logic.MIN_GT_MAX_MESSAGE) clearError(k);
          });
        }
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
    bindPicker();
    $('screen-form').addEventListener('submit', function (ev) { ev.preventDefault(); });
    $('btn-submit').addEventListener('click', onSubmit);
    bindLogin();
    $('spec-add').addEventListener('click', function () { enterSpecAdd(); });
    bindSpecScreen();
    bindMgr();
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
    updateSubmitState();
    $('btn-submit-main').textContent = on ? '送出中…' : '送出';
  }

  function updateSubmitState() {
    $('btn-submit').disabled = S.submitting || S.draftUndecided;
  }

  function sendPayload(payload) {
    return Core.postSubmit(window.fetch.bind(window), cfg.apiUrl, payload, TIMEOUT);
  }

  async function onSubmit() {
    if (S.submitting || S.draftUndecided || S.switchOpen) return;
    if (S.session.inspector === '') { // 沒有登入人員：不送，回登入頁（內容保留）
      S.loginNotice = '請先選擇檢查人員';
      leaveToLogin();
      return;
    }
    S.form.inspector = S.session.inspector; // 記在登入人員名下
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
      var rejKind = Core.classifySubmitRejection(r.errors, r.info);
      if (rejKind === 'relogin') { reloginAfterRejection(); return; }
      if (rejKind === 'corrected') { handleCorrectedRejection(r.errors, r.info); return; }
      if (rejKind === 'membraneRequired') { handleMembraneRequired(r.errors, r.info); return; }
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
    S.staleProduct = '';
    S.lastTemps = Core.lastTemps(store, S.machine);
    showDone(payload, r.kind === 'queued', now.getTime());
    if (r.kind === 'ok') flush();
    renderHeader();
  }

  // 3.7 期：品名剛被加上防爆膜規格（後端回 membraneRequired）。用回應的 currentSpec 在本機更新規格（不等重新讀取），
  // 顯示欄位、提示補填，不自動重送
  async function handleMembraneRequired(errors, info) {
    var ap = Core.membraneRequiredApply(S.init, info, S.form.product);
    if (ap.showNow) {
      S.init = ap.init;
      S.ctx = Core.buildCtx(S.init);
      Core.saveCache(store, S.machine, S.init, Date.now());
      renderSpec();
      applyMembraneState(false);
      scheduleDraft();
      $('form-err').textContent = ap.notice;
      $('form-err').hidden = false;
      showToast(ap.notice);
      focusField('membraneMin');
      return;
    }
    showErrors(errors); // 沒有 currentSpec：先顯示後端的訊息，再嘗試重新讀取規格
    scheduleDraft();
    await refreshInit();
    renderSpec();
    applyMembraneState(false);
  }

  // 完成畫面：狀態章、摘要表、主訊息。之後補送成功只會更新頁首待送數字，這裡不再變動。
  function showDone(payload, queued, atMs) {
    S.formHist = false; // 完成畫面不處理「填寫頁」那一層歷史（返回鍵不再被當成切換）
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
      tr.appendChild(el('td', row.ng ? 'ng' : '', Core.noBreakRanges(row.value)));
      tbody.appendChild(tr);
    });
    $('done-headline').textContent = Core.doneHeadline(S.machine, payload.category, queued);
    showScreen('screen-done');
    stamp.focus({ preventScroll: true });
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
    var raw = Core.loadDraft(store, S.machine, Date.now()); // 不套清單：用來得知「已不在清單」的品名
    if (!raw) return;
    var d = Core.loadDraft(store, S.machine, Date.now(), S.ctx);
    if (!d) return;
    S.staleProduct = raw.product !== '' && d.product === '' ? raw.product : '';
    d.inspector = S.session.inspector; // 接手的內容一律記在目前登入人員名下
    S.form = d;
    syncInputsFromForm();
    renderMissing();
    // 只剩保留欄位（人員、類別、模號）時靜默還原，不提示
    if (Core.draftHasContent(d)) showToast('已還原未送出的內容');
    noteDraftAlias();
  }

  // 草稿歸屬（3.3 期）：同人或草稿沒有人員 → 照常還原；不同人 → 先問，選擇前不得覆寫或刪除草稿
  function setFormLocked(on) {
    Array.prototype.forEach.call(document.querySelectorAll('#screen-form > .sec'), function (e) {
      if (on) e.setAttribute('inert', ''); else e.removeAttribute('inert');
    });
    updateSubmitState();
  }

  function resolveDraft() {
    S.draftUndecided = false;
    $('draft-box').hidden = true;
    setFormLocked(false);
  }

  function evaluateDraft() {
    if (!S.draftUndecided) return;
    if (!Core.loadDraft(store, S.machine, Date.now())) { resolveDraft(); return; } // 沒有、過期或壞掉
    var owner = Core.draftInspector(store, S.machine);
    if (Core.draftOwnership(owner, S.session.inspector) === 'same') {
      resolveDraft();
      restoreDraft();
      return;
    }
    var at = Core.draftSavedAt(store, S.machine);
    $('draft-title').textContent = '這份未送出的內容是 ' + owner + ' 填的' + (at !== null ? '（最後修改 ' + hhmm(at) + '）' : '');
    $('draft-box').hidden = false;
    setFormLocked(true);
  }

  function firstDisplay() {
    if (S.shown) return;
    S.shown = true;
    S.draftUndecided = true;
    evaluateDraft();
    var fr = S.firstRecent || { recent: null, online: false };
    renderRecent(fr.recent, fr.online);
  }

  function bindDraftBox() {
    $('btn-draft-clear').addEventListener('click', function () {
      if (!S.draftUndecided) return;
      Core.dropDraft(store, S.machine);
      resolveDraft();
      renderMissing();
    });
    $('btn-draft-keep').addEventListener('click', function () {
      if (!S.draftUndecided) return;
      resolveDraft();
      restoreDraft();
      scheduleDraft(); // 內容改記在目前人員名下，草稿一併更新
    });
  }

  function onVisibilityChange() {
    if (document.visibilityState === 'hidden' && S.draftTimer !== null) saveDraftNow();
  }

  // ---------- 2.2 期：新增／更新品名規格（同一頁切換）----------
  var SPEC_FOCUS_ID = {
    product: 's-product', lower: 's-lower', upper: 's-upper', membraneLower: 's-membraneLower', membraneUpper: 's-membraneUpper',
    registrant: 's-registrant', confirmUpdate: 's-confirm'
  };
  var SPEC_FIELDS = ['product', 'lower', 'upper', 'membraneLower', 'membraneUpper', 'registrant', 'confirmUpdate'];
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
  function replaceSpecState() {
    try { history.replaceState({ screen: 'specAdd' }, ''); } catch (e) { /* 不影響使用 */ }
  }

  // 進入。fromForward：使用者用「前進」回到歷史中的新增畫面，此時不能再 pushState。
  // keyword：預填品名（從選單進來時是搜尋框文字）。replace：從選單進來，把選單那一層歷史換成新增畫面（不再 push）
  function enterSpecAdd(fromForward, keyword, replace, origin) {
    origin = origin === 'mgr' ? 'mgr' : 'form';
    if (S.screen !== 'screen-form' && !(origin === 'mgr' && S.screen === 'screen-mgr' && S.mgr) && !fromForward) return;
    if (S.screen === 'screen-spec') return;
    if (!S.init || !S.form) return;
    keyword = fromForward === true || typeof keyword !== 'string' ? '' : keyword;
    if (origin === 'form') S.formScrollY = window.scrollY || 0;
    S.spec = {
      origin: origin, // 'form'：從品名選單進來；'mgr'：從管理清單進來（離開後回管理清單）
      draft: Core.newSpecDraft(keyword, S.session.inspector),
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
    if (fromForward !== true) { if (replace === true) replaceSpecState(); else pushSpecState(); }
    showScreen('screen-spec');
    renderSpecInputs();
    renderSpecScreen();
    if (!S.spec.offline) $('s-product').focus({ preventScroll: true });
  }

  function exitSpecScreen() {
    var origin = S.spec ? S.spec.origin : 'form';
    var saved = S.spec && S.spec.savedProduct ? S.spec.savedProduct : '';
    S.spec = null;
    armFormGuard();
    if (origin === 'mgr' && S.mgr) {
      Object.assign(S.mgr, Core.specExitMgrState(saved));
      showScreen('screen-mgr');
      renderMgr();
      loadMgrData(); // 可能剛新增或重新啟用了品名
      return;
    }
    showScreen('screen-form');
    window.scrollTo(0, S.formScrollY);
    if (S.pendingToast) {
      showToast(S.pendingToast);
      S.pendingToast = '';
      $('f-product').focus({ preventScroll: true }); // 新增成功：焦點放品名按鈕
    }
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
    var st = ev && ev.state ? ev.state : null;
    S.nav.backBusy = false;
    if (S.nav.swallow) { S.nav.swallow = false; return; } // 前進鍵被退回時的那一次
    if (S.nav.pending) { // 程式自己退的一層：退完接著做
      var pn = S.nav.pending;
      S.nav.pending = null;
      pn.fn();
      return;
    }
    if (S.loginPending) { // 程式自己離開填寫頁（切換人員）
      S.loginPending = false;
      S.formHist = false;
      showLogin();
      return;
    }
    if (S.pick) {
      var pa = Core.pickNavOnPop({ open: true, leavingByCode: S.pick.leavingByCode });
      if (pa.close) closePicker();
      return;
    }
    if (st && st.screen === Core.PICK_SCREEN) {
      // 前進鍵回到選單那一層：不重新開啟，清掉
      var fa = Core.pickNavOnPop({ open: false, target: st.screen });
      if (fa.clean) { try { history.replaceState(null, ''); } catch (e) { /* 不影響使用 */ } }
      return;
    }
    if (S.screen === 'screen-mgr' && S.mgr) { onMgrPop(ev); return; }
    if (S.screen === 'screen-form' && st && Core.isMgrNavScreen(st.screen)) {
      // 前進鍵回到管理畫面那一層：不重新開啟，清掉
      try { history.replaceState(null, ''); } catch (e) { /* 不影響使用 */ }
      return;
    }
    if (S.screen === 'screen-form' && S.formHist && !(st && st.screen === 'specAdd')) {
      // 返回鍵（或滑動返回）在填寫頁：等同按「切換」
      S.formHist = false;
      if (S.switchOpen) { closeSwitchPanel(); pushFormState(); return; } // 面板開著再按返回＝取消
      if (Core.navBackGuarded(Core.eventTime(ev.timeStamp, navNow()), S.nav.formGuardUntil)) { pushFormState(); return; } // 剛從管理／新增畫面退回：連按返回不一路退到登入頁
      requestSwitch();
      return;
    }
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

  // 從管理清單進來時用完整清單（含停用），新增畫面才一開始就知道品名是停用的
  function specSpecs() {
    if (S.spec && S.spec.origin === 'mgr' && S.mgr && S.mgr.data) return Core.specsWithCatalog(S.init.specs, S.mgr.data);
    return S.init.specs;
  }

  // 目前的檢查結果（含伺服器回報的 existing）
  function specCheck() {
    return Core.specAddCheck(S.spec.draft, specSpecs(), S.ctx.inspectors, S.spec.existingFromServer);
  }

  function renderSpecInputs() {
    var d = S.spec.draft;
    $('s-product').value = d.product;
    $('s-lower').value = d.lower;
    $('s-upper').value = d.upper;
    $('s-membraneLower').value = d.membraneLower;
    $('s-membraneUpper').value = d.membraneUpper;
    // 3.3 期：登錄人員就是登入人員，不能改
    d.registrant = S.session.inspector;
    $('s-registrant').textContent = '登錄人員：' + S.session.inspector;
  }

  function renderSpecBar() {
    var sp = S.spec;
    if (!sp) return;
    var chk = specCheck();
    $('spec-bar-main').hidden = sp.confirming;
    $('spec-discard').hidden = !sp.confirming;
    var save = $('btn-spec-save');
    save.disabled = sp.sending;
    save.textContent = sp.sending ? '儲存中…' : (sp.uncertain ? '重試' : (chk.existing ? (chk.existing.disabled === true ? '儲存並重新啟用' : '儲存更新') : '儲存品名規格'));
    $('btn-spec-discard').textContent = Core.navInfo(Core.navKey({ screen: 'spec', origin: sp.origin })).discardText;
    renderNav();
  }

  function renderSpecScreen() {
    var sp = S.spec;
    if (!sp) return;
    $('spec-offline').hidden = !sp.offline;
    $('spec-main').hidden = sp.offline;
    $('spec-bar').hidden = sp.offline;
    if (sp.offline) { renderNav(); return; }
    var chk = specCheck();
    // 3.7 期：輸入到已存在的品名，防爆膜兩格沒動過就帶入現有的規格（動過的不覆蓋）
    var filled = Core.specMembraneFill(sp.draft, chk.existing);
    if (filled !== sp.draft) {
      sp.draft = filled;
      $('s-membraneLower').value = filled.membraneLower;
      $('s-membraneUpper').value = filled.membraneUpper;
      chk = specCheck();
    }
    var d = sp.draft;
    var existing = chk.existing;
    var wasOff = !!existing && existing.disabled === true;
    sp.titleText = wasOff ? '重新啟用品名規格' : (existing ? '更新品名規格' : '新增品名規格');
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
      $('s-existing-title').textContent = String(existing.product) + (wasOff ? ' 曾停用' : ' 已有規格');
      var when = specDate(existing.timestamp);
      var exMem = Core.membraneRangeText(Core.membraneOf(existing));
      $('s-existing-line').textContent = Core.fmtMm(existing.lower) + ' – ' + Core.fmtMm(existing.upper) + ' mm' +
        (when ? '（' + when + ' 版）' : '');
      // 防爆膜另起一行，範圍不斷行
      $('s-existing-mem').hidden = exMem === '';
      $('s-existing-mem-range').textContent = exMem !== '' ? exMem.replace('–', ' – ') + ' mm' : '';
    }
    $('s-existing-note').textContent = wasOff ? '這個品名曾停用，儲存後會重新啟用' : '儲存後以新規格為準，舊紀錄的規格快照不受影響。';
    $('s-confirm-text').textContent = wasOff ? '確認重新啟用這個品名' : '確認更新這個品名的規格';
    $('s-confirm').setAttribute('aria-checked', String(d.confirmUpdate === true));
    $('s-warn').hidden = !(existing && chk.changeWarn);

    // 錯誤：品名格式與上下限關係隨時顯示；其餘按過儲存後才顯示；伺服器回報的錯誤保留到下一次編輯
    var live = {};
    chk.errors.forEach(function (e) {
      var always = (e.field === 'product' && d.product.trim() !== '') ||
        ((e.field === 'lower' || e.field === 'upper') && e.message === '下限必須小於上限') ||
        ((e.field === 'membraneLower' || e.field === 'membraneUpper') && e.message === '防爆膜下限必須小於上限');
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
    ['membraneLower', 'membraneUpper'].forEach(function (k) {
      $('s-' + k).addEventListener('input', function () {
        S.spec.draft = Core.onMembraneEdit(S.spec.draft, k, $('s-' + k).value);
        onSpecEdited();
      });
    });
    $('s-confirm').addEventListener('click', function () {
      S.spec.draft.confirmUpdate = !S.spec.draft.confirmUpdate;
      onSpecEdited();
    });
    $('btn-spec-save').addEventListener('click', onSpecSave);
    $('btn-spec-discard').addEventListener('click', function () { leaveSpecByCode(); });
    $('btn-spec-keep').addEventListener('click', function () {
      S.spec.confirming = false;
      renderSpecBar();
      $('s-product').focus({ preventScroll: true });
    });
    $('nav-back').addEventListener('click', onNavBack);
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

  // 成功：併入規格清單與快取、準備浮動提示。onScreen 為真才改選該品名；已放棄（離開畫面）則不改選
  function applySpecSaved(res, payload, onScreen) {
    var r = Core.applySpecResult(S.init, S.form.product, res, payload, onScreen);
    if (!r) return; // 回應內容不合理：不動清單
    S.init = r.init;
    S.ctx = Core.buildCtx(S.init);
    Core.saveCache(store, S.machine, S.init, Date.now());
    if (onScreen) {
      S.form.product = r.product;
      S.staleProduct = '';
      clearError('product');
      scheduleDraft();
    }
    renderSpec();
    renderProductButton();
    applyMembraneState(false);
    renderMissing();
    if (onScreen) { S.pendingToast = r.toast; } else { showToast(r.toast); }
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
    var here = S.spec === sp && S.screen === 'screen-spec' && !sp.leavingByCode;
    if (kind === 'ok') {
      sp.uncertain = false;
      sp.savedProduct = Core.highlightAfterSpecSave(sp.origin, payload.product);
      applySpecSaved(res, payload, here && sp.origin !== 'mgr'); // 從管理清單進來：不改選填表的品名，提示直接顯示
      if (here) leaveSpecByCode(); // 儲存成功：程式離開，不出現放棄確認
      return;
    }
    if (!here) return; // 已離開（放棄）：失敗不必處理；成功時上面已併入清單並提示，但沒有改選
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

  // ---------- 3.3 期：登入頁、切換人員 ----------
  function renderLoginOptions(selected) {
    var sel = $('l-inspector');
    sel.textContent = '';
    var ph = el('option', '', '請選擇');
    ph.value = '';
    sel.appendChild(ph);
    S.init.inspectors.forEach(function (n) {
      var o = el('option', '', n);
      o.value = n;
      sel.appendChild(o);
    });
    sel.value = Core.loginDefault(selected, S.init.inspectors);
  }

  function showLogin() {
    var e = $('view-entry');
    if (e) {
      e.href = S.machine ? 'view.html?m=' + encodeURIComponent(S.machine) : 'view.html';
      e.hidden = !cfg.viewerUrl;
    }
    var rec = Core.loadInspectorRecord(store);
    // 預設：切換前的這位；否則上次的人員（要在名單內）
    var preset = S.session.inspector !== '' ? S.session.inspector : rec.name;
    renderLoginOptions(preset);
    var picked = $('l-inspector').value;
    var last = $('l-last');
    var when = picked !== '' && picked === rec.name ? Core.lastUsedText(rec.atMs, Date.now()) : '';
    last.textContent = when !== '' ? '上次使用：' + when + '（不是你的話請改選）' : '';
    last.hidden = when === '';
    var empty = S.init.inspectors.length === 0;
    $('btn-login').disabled = empty;
    $('l-empty').hidden = !empty;
    $('l-err').hidden = true;
    $('l-err').textContent = '';
    $('l-inspector').closest('.field').classList.remove('has-error');
    var notice = $('login-notice');
    notice.textContent = S.loginNotice;
    notice.hidden = S.loginNotice === '';
    S.loginNotice = '';
    showScreen('screen-login');
    $('l-inspector').focus({ preventScroll: true });
  }

  function showLoginError(msg) {
    $('l-err').textContent = msg;
    $('l-err').hidden = false;
    $('l-inspector').closest('.field').classList.add('has-error');
  }

  function bindLogin() {
    var entry = $('view-entry');
    if (entry) entry.addEventListener('click', function (event) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      try { window.sessionStorage.setItem('viewFromIndex', String(Date.now())); } catch (e) { /* 查閱頁仍可依機台返回 */ }
    });
    $('l-inspector').addEventListener('change', function () {
      $('l-err').hidden = true;
      $('l-inspector').closest('.field').classList.remove('has-error');
      var rec = Core.loadInspectorRecord(store);
      var v = $('l-inspector').value;
      var when = v !== '' && v === rec.name ? Core.lastUsedText(rec.atMs, Date.now()) : '';
      $('l-last').textContent = when !== '' ? '上次使用：' + when + '（不是你的話請改選）' : '';
      $('l-last').hidden = when === '';
    });
    $('btn-login').addEventListener('click', onLogin);
    $('btn-switch').addEventListener('click', function () {
      if (S.screen !== 'screen-form' || S.pick || S.switchOpen || S.submitting) return;
      requestSwitch();
    });
    $('btn-switch-cancel').addEventListener('click', function () { closeSwitchPanel(); });
    $('btn-switch-clear').addEventListener('click', function () {
      closeSwitchPanel();
      cancelDraftTimer();
      Core.dropDraft(store, S.machine);
      S.form = Core.newForm(S.machine);
      S.staleProduct = '';
      leaveToLogin();
    });
    $('btn-switch-keep').addEventListener('click', function () {
      closeSwitchPanel();
      saveDraftNow();
      leaveToLogin();
    });
    bindDraftBox();
  }

  function onLogin() {
    var name = $('l-inspector').value;
    if (name === '' || !S.ctx.inspectors.has(name)) {
      showLoginError('請選擇檢查人員');
      $('l-inspector').focus({ preventScroll: true });
      return;
    }
    S.session.inspector = name;
    Core.saveInspector(store, name, Date.now());
    enterForm();
  }

  function pushFormState() {
    if (S.formHist) return;
    try { history.pushState({ screen: Core.FORM_SCREEN }, ''); S.formHist = true; } catch (e) { /* 不影響使用 */ }
  }

  function enterForm() {
    S.form.inspector = S.session.inspector;
    clearAllErrors();
    firstDisplay();
    evaluateDraft(); // 換人後重新判斷（仍未處理的草稿可能屬於這位）
    syncInputsFromForm();
    renderMissing();
    pushFormState();
    showScreen('screen-form');
    // 保留內容給新人員：草稿改記在新人員名下
    if (!S.draftUndecided && Core.filledCount(S.form) > 0) scheduleDraft();
  }

  // 按「切換」或返回鍵
  function requestSwitch() {
    var plan = Core.switchPlan(S.form);
    if (S.draftUndecided || !plan.ask) { leaveToLogin(); return; }
    pushFormState(); // 返回鍵進來時歷史已退一層，補回，面板開著時歷史才一致
    openSwitchPanel(plan.count);
  }

  function openSwitchPanel(count) {
    S.switchOpen = true;
    $('switch-msg').textContent = '切換人員？目前是 ' + S.session.inspector + '，已填 ' + count + ' 項。換人後，這些內容要怎麼處理？';
    $('switch-bar').hidden = false;
    $('bar').hidden = true;
    $('main-wrap').setAttribute('inert', '');
    $('switch-msg').focus({ preventScroll: true }); // 不預設任何按鈕
  }

  function closeSwitchPanel() {
    if (!S.switchOpen && $('switch-bar').hidden) return;
    S.switchOpen = false;
    $('switch-bar').hidden = true;
    $('main-wrap').removeAttribute('inert');
    $('bar').hidden = S.screen !== 'screen-form';
  }

  // 回登入頁：歷史裡有填寫頁那一層就退一層（popstate 再顯示登入頁），否則直接顯示
  function leaveToLogin() {
    if (S.formHist) {
      S.loginPending = true;
      try { history.back(); } catch (e) { /* 由下面的保險處理 */ }
      setTimeout(function () {
        if (S.loginPending) { S.loginPending = false; S.formHist = false; showLogin(); }
      }, LEAVE_FALLBACK_MS);
    } else {
      showLogin();
    }
  }

  // 送出時人員已不在名單：回登入頁、內容保留；同時重新取名單（取不到就用現有的）
  async function reloginAfterRejection() {
    saveDraftNow();
    S.session.inspector = '';
    S.loginNotice = '你的名字已不在人員名單，請重新選擇';
    $('main-wrap').setAttribute('inert', ''); // 等待名單期間畫面不可操作
    $('btn-submit').disabled = true;
    $('btn-switch').disabled = true;
    try {
      if (isOnline()) {
        var res = await Core.fetchInit(window.fetch.bind(window), cfg.apiUrl, S.machine, TIMEOUT);
        if (Core.classifyInit(res) === 'ok') {
          Core.saveCache(store, S.machine, res, Date.now());
          applyInit(res, false, Date.now());
        }
      }
    } finally {
      $('main-wrap').removeAttribute('inert');
      $('btn-switch').disabled = false;
      updateSubmitState();
    }
    leaveToLogin();
  }

  // ---------- 3.4 期：品名規格管理（清單 → 詳細頁 → 面板）----------
  // 歷史層級：填寫頁（formMain）→ 清單（specMgr，取代品名選單那一層）→ 詳細頁（specMgrDetail）→ 面板（specMgrPanel）。
  // 使用者按返回鍵走 onMgrPop；程式自己退一層（儲存成功、取消、放棄）一律走 backThen，退完才改畫面。
  function newMgrState() {
    return {
      mode: 'ready', // 'offline'：顯示「需要連線」
      view: 'list', // 'list' | 'detail'
      data: null, // 完整清單（Core.normalizeCatalog 的結果）
      loading: false, failed: false, loadToken: 0, disOpen: false, disManual: false, lastQuery: '', provisional: false, listScrollY: 0,
      item: null, draft: null, serverErrors: {}, notice: '', showAll: false,
      uncertain: false, sending: false, actionToken: 0,
      panel: null, // null | 'confirm' | 'disable' | 'discard'
      disableReq: '', hint: false, fresh: false, highlight: '', formSpecBefore: null
    };
  }

  // 程式自己退一層歷史，popstate 到了才執行 fn；保險：popstate 沒有如期觸發時，過了 LEAVE_FALLBACK_MS 照樣執行
  function backThen(fn) {
    var act = Core.mgrNavLeave({ pending: S.nav.pending !== null });
    if (!act.back) return;
    var token = { fn: fn };
    S.nav.pending = token;
    try { history.back(); } catch (e) { /* 由保險處理 */ }
    setTimeout(function () {
      if (S.nav.pending === token) { S.nav.pending = null; fn(); }
    }, LEAVE_FALLBACK_MS);
  }

  function mgrBarKind(scr) {
    var m = S.mgr;
    return scr === 'screen-mgr' && !!m ? Core.mgrBarKind({ mode: m.mode, view: m.view, panel: m.panel }) : '';
  }

  function mgrBarOn(scr) {
    return mgrBarKind(scr) === 'save';
  }

  // 底部列與浮動提示的位置（showScreen 與每次畫面／面板改變時呼叫）
  function applyMgrChrome(id) {
    var scr = id || S.screen;
    var on = mgrBarOn(scr);
    var kind = mgrBarKind(scr);
    $('mgr-bar').hidden = !on;
    $('corr-bar').hidden = !(kind === 'correct' || kind === 'confirm');
    $('toast').classList.toggle('no-bar', scr !== 'screen-form' && !on && kind === '');
  }

  function onPickManage() {
    if (!S.pick || S.pick.leavingByCode) return;
    closePicker({ focus: false });
    enterMgr();
  }

  function enterMgr() {
    if (!S.init || !S.form) return;
    S.formScrollY = window.scrollY || 0;
    var m = newMgrState();
    if (Core.mgrEntryState(isOnline()) === 'offline') m.mode = 'offline';
    var fp = S.form.product !== '' ? S.ctx.specs[Logic.normalizeText(S.form.product)] : null;
    m.formSpecBefore = fp ? { product: S.form.product, lower: fp.lower, upper: fp.upper, membrane: fp.membrane || null } : null;
    S.mgr = m;
    try { history.replaceState({ screen: Core.MGR_SCREEN }, ''); } catch (e) { /* 不影響使用 */ } // 取代品名選單那一層，不再 push
    $('mgr-q').value = '';
    showScreen('screen-mgr');
    renderMgr();
    if (m.mode === 'ready') loadMgrData();
    else $('nav-back').focus({ preventScroll: true });
  }

  // 回填寫頁（歷史已在填寫頁那一層）
  function exitMgr() {
    var m = S.mgr;
    S.mgr = null;
    armFormGuard();
    $('mgr-panel').hidden = true;
    $('mgr-save-hint').hidden = true;
    $('main-wrap').removeAttribute('inert');
    showScreen('screen-form');
    window.scrollTo(0, S.formScrollY);
    $('f-product').focus({ preventScroll: true });
    // 表單目前選的品名在管理畫面被改了規格：厚度規格（參考）已換新，提示一下
    var b = m ? m.formSpecBefore : null;
    var after = b && S.form.product !== '' ? S.ctx.specs[Logic.normalizeText(S.form.product)] : null;
    applyMembraneState(false); // 品名在管理畫面被改了防爆膜規格：移除就清空並隱藏，新加上就顯示
    var note = Core.specChangeNotice(b ? b.product : '', b, after ? { lower: after.lower, upper: after.upper, membrane: after.membrane || null } : null);
    if (note !== '' && Logic.normalizeText(S.form.product) === Logic.normalizeText(b.product)) showToast(note);
  }

  // 使用者按返回鍵（歷史已退一層）
  function onMgrPop(ev) {
    var m = S.mgr;
    var landed = ev && ev.state ? ev.state.screen : null;
    if (Core.mgrPopKind({ view: m.view, panel: m.panel !== null }, landed) === 'forward') {
      S.nav.swallow = true; // 前進鍵：立刻退回去，不顯示任何東西
      try { history.back(); } catch (e) { S.nav.swallow = false; }
      return;
    }
    var act = Core.mgrNavOnPop({ view: m.view, panel: m.panel !== null, dirty: mgrDirty(), sending: m.sending === true });
    if (act.action === 'stay') { restoreConfirmLayer(); return; }
    if (act.action === 'toCorrect') { Object.assign(m, Core.correctBackState(m.corr)); renderMgr(); return; }
    if (act.action === 'toDetail') { Object.assign(m, Core.detailViewState()); renderMgr(); return; }
    if (act.action === 'closePanel') { closePanelUI(); return; }
    if (act.action === 'confirmDiscard') {
      try { history.pushState({ screen: Core.MGR_DETAIL_SCREEN }, ''); } catch (e) { /* 不影響使用 */ } // 補回剛退掉的詳細頁那一層
      openPanel('discard');
      return;
    }
    if (act.action === 'toList') { showMgrList(); return; }
    exitMgr();
  }

  function mgrDirty() {
    var m = S.mgr;
    return !!m && m.view === 'detail' && !!m.item && !m.sending && Core.specFieldChanges(m.item, m.draft).any;
  }

  // ----- 清單 -----
  // 回傳 Promise<boolean>：讀取是否成功。讀取中保留舊資料
  async function loadMgrData() {
    var m = S.mgr;
    if (!m || m.mode !== 'ready') return false;
    var token = ++m.loadToken;
    m.loading = true;
    m.failed = false;
    if (m.view === 'list') renderMgrList();
    var res = await Core.fetchSpecList(window.fetch.bind(window), cfg.apiUrl, TIMEOUT);
    if (S.mgr !== m || m.loadToken !== token) return false;
    m.loading = false;
    var ok = Core.classifySpecList(res) === 'ok';
    if (ok) { m.data = Core.normalizeCatalog(res.specs); m.incomplete = Core.normalizeIncomplete(res.incomplete); m.provisional = false; }
    m.failed = !ok;
    if (m.view === 'list') renderMgrList();
    if (ok && m.view === 'list' && m.highlight !== '') flashNewRow(m);
    return ok;
  }

  function mgrRow(it, off) {
    var m0 = S.mgr;
    var li = el('li');
    var b = el('button', 'mgr-row');
    b.type = 'button';
    b.appendChild(el('span', 'mgr-name', it.product));
    var side = el('span', 'mgr-side');
    var txt = el('span', 'mgr-side-txt');
    txt.appendChild(el('span', it.invalid ? 'mgr-range bad' : 'mgr-range', it.rangeText));
    txt.appendChild(el('span', 'mgr-date', it.dateText !== '' ? it.dateText + (off ? ' 停用' : ' 更新') : ''));
    side.appendChild(txt);
    side.appendChild(el('span', 'mgr-chev', '›')).setAttribute('aria-hidden', 'true');
    b.appendChild(side);
    if (m0 && m0.highlight !== '' && Logic.normalizeText(it.product) === m0.highlight) b.classList.add('fresh');
    b.addEventListener('click', function () { openMgrDetail(it.product, true); });
    li.appendChild(b);
    return li;
  }

  function renderMgrList() {
    var m = S.mgr;
    if (!m) return;
    var hasData = m.data !== null;
    $('mgr-loading').hidden = !m.loading;
    $('mgr-loading').textContent = hasData ? '更新中…' : '讀取中…';
    $('mgr-fail').hidden = !m.failed;
    $('mgr-lists').hidden = !hasData;
    renderIncomplete();
    if (!hasData) return;
    var q = $('mgr-q').value;
    var g = Core.mgrGroups(m.data, q);
    var ds = Core.disabledAreaState({ query: q.trim(), lastQuery: m.lastQuery, expand: g.expandDisabled, manual: m.disManual, open: m.disOpen });
    m.lastQuery = q.trim();
    m.disManual = ds.manual;
    m.disOpen = ds.open;
    $('mgr-active-title').textContent = '使用中（' + g.active.length + '）';
    var ul = $('mgr-active');
    ul.textContent = '';
    g.active.forEach(function (it) { ul.appendChild(mgrRow(it, false)); });
    var empty = $('mgr-empty');
    empty.hidden = g.active.length > 0 || (g.disabled.length > 0 && q.trim() !== '');
    empty.textContent = q.trim() !== '' ? '找不到 ' + q.trim() : '目前沒有品名規格';
    var tg = $('mgr-dis-toggle');
    tg.hidden = g.disabled.length === 0;
    tg.textContent = '已停用（' + g.disabled.length + '）';
    tg.setAttribute('aria-expanded', String(m.disOpen));
    var dl = $('mgr-disabled');
    dl.hidden = g.disabled.length === 0 || !m.disOpen;
    dl.textContent = '';
    g.disabled.forEach(function (it) { dl.appendChild(mgrRow(it, true)); });
  }

  // 從清單「＋新增」存檔後回到清單：捲到新的那一列，粗深框短暫強調（不用藍色）
  function flashNewRow(m) {
    var row = document.querySelector('#screen-mgr .mgr-row.fresh');
    if (!row) { m.highlight = ''; return; }
    row.scrollIntoView({ block: 'center' });
    setTimeout(function () {
      m.highlight = '';
      Array.prototype.forEach.call(document.querySelectorAll('#screen-mgr .mgr-row.fresh'), function (r) { r.classList.remove('fresh'); });
    }, 2500);
  }

  // 搜尋：命中已停用的品名就自動展開停用區
  function onMgrQuery() {
    var m = S.mgr;
    if (!m || m.data === null) return;
    renderMgrList();
    $('mgr-lists').scrollTop = 0;
  }

  function showMgrList() {
    var m = S.mgr;
    if (!m) return;
    Object.assign(m, Core.listViewState());
    m.actionToken++;
    renderMgr();
    window.scrollTo(0, m.listScrollY || 0);
    loadMgrData(); // 每次回到清單都重新讀取
  }

  // ----- 詳細頁 -----
  // push：從清單點進來（推一層歷史）。stale 後重新讀取時不推
  function openMgrDetail(product, push) {
    var m = S.mgr;
    if (!m || !m.data || m.provisional || m.view === 'detail' && push) return; // 暫時資料（成功後先顯示的）不能當 baseTimestamp
    var it = Core.findCatalogItem(m.data, product);
    if (!it) return;
    if (push) {
      m.listScrollY = window.scrollY || 0;
      try { history.pushState({ screen: Core.MGR_DETAIL_SCREEN }, ''); } catch (e) { /* 不影響使用 */ }
    }
    Object.assign(m, Core.openDetailState(it));
    m.actionToken++;
    renderMgr();
    window.scrollTo(0, 0);
  }

  function mfieldBox(f) { return document.querySelector('.field[data-mfield="' + f + '"]'); }

  function renderMgrDetail() {
    var m = S.mgr;
    var it = m.item;
    if (!it) return;
    var off = it.disabled;
    var banner = $('md-banner');
    banner.hidden = !off;
    banner.textContent = off ? Core.disabledBannerText(it) : '';
    $('md-current-title').textContent = off ? '停用前的規格' : '目前規格';
    $('md-cur-box').classList.toggle('fresh', m.fresh === true);
    $('md-current').textContent = it.invalid ? '規格有誤' : Core.fmtMm(it.lower) + ' – ' + Core.fmtMm(it.upper) + ' mm';
    var itMem = Core.membraneOf(it);
    $('md-current-mem-range').textContent = it.membraneInvalid === true ? '規格有誤' : (itMem ? Core.membraneRangeText(itMem).replace('–', ' – ') + ' mm' : '沒有');
    $('md-current-mem').classList.toggle('bad', it.membraneInvalid === true);
    $('md-mem-clear').hidden = it.membraneInvalid !== true;
    $('md-meta').textContent = off ? '' : Core.updatedByText(it);
    $('md-edit-title').textContent = off ? '重新啟用的規格（帶入停用前的值）' : '修改規格';
    $('md-lower').value = m.draft.lower;
    $('md-upper').value = m.draft.upper;
    $('md-membraneLower').value = m.draft.membraneLower || '';
    $('md-membraneUpper').value = m.draft.membraneUpper || '';
    $('md-registrant').textContent = (off ? '登錄人員：' : '修改人：') + S.session.inspector;
    var ul = $('md-hist');
    ul.textContent = '';
    if (it.history.length === 0) ul.appendChild(el('li', '', '沒有紀錄'));
    it.history.forEach(function (h) {
      var l = Core.historyLine(h);
      var li = el('li');
      li.appendChild(el('span', 'md-h-when', l.when));
      li.appendChild(el('span', 'md-h-range', l.range));
      li.appendChild(el('span', 'md-h-mem', Core.noBreakRanges(l.membrane)));
      li.appendChild(el('span', 'md-h-who', l.who));
      if (l.tag !== '') li.appendChild(el('span', 'md-h-tag', l.tag));
      appendHistNote(li, l);
      ul.appendChild(li);
    });
    $('md-disable').hidden = off;
    renderDetailExtras(it);
    renderMgrDetailState();
  }

  // 輸入框以外會隨輸入改變的部分：改過的格子、錯誤、不確定提示、底部列
  function renderMgrDetailState() {
    var m = S.mgr;
    if (!m || m.view !== 'detail' || !m.item) return;
    var it = m.item;
    var ch = Core.specFieldChanges(it, m.draft);
    var local = { fields: {}, general: [] };
    if (m.showAll) {
      local = Core.partitionActionErrors(Core.specActionCheck(it.disabled ? 'enable' : 'update', m.draft, it, S.ctx.inspectors, S.session.inspector));
    }
    ['lower', 'upper', 'membraneLower', 'membraneUpper'].forEach(function (f) {
      var box = mfieldBox(f);
      var msg = m.serverErrors[f] || local.fields[f] || '';
      box.classList.toggle('chg', ch[f]);
      box.querySelector('.chg-mark').hidden = !ch[f];
      box.classList.toggle('has-error', msg !== '');
      var p = box.querySelector('.err');
      p.textContent = msg;
      p.hidden = msg === '';
    });
    var general = [];
    if (m.notice !== '') general.push(m.notice);
    local.general.forEach(function (g) { if (general.indexOf(g) < 0) general.push(g); });
    $('md-err').textContent = general.join('；');
    $('md-err').hidden = general.length === 0;
    $('md-retry-msg').hidden = !(m.uncertain && m.panel === null);
    var save = $('btn-mgr-save');
    if (it.disabled) {
      save.textContent = m.sending ? '重新啟用中…' : (m.uncertain ? '重試' : '重新啟用');
    } else {
      save.textContent = '儲存修改';
    }
    save.disabled = m.sending; // 沒有修改時不變灰：按下去在按鈕上方提示「尚未修改任何值」
    if (ch.any) m.hint = false;
    $('mgr-save-hint').hidden = !(m.hint && !it.disabled && m.panel === null);
    $('md-disable').disabled = m.sending;
    $('md-correct').disabled = m.sending;
    renderNav();
  }

  // 使用者改了數字：清掉伺服器回報的錯誤；若正處於「不確定是否已儲存」，內容已不同，換新的 requestId
  function onMgrEdited() {
    var m = S.mgr;
    if (!m || !m.draft) return;
    m.draft.lower = $('md-lower').value;
    m.draft.upper = $('md-upper').value;
    var mlo = $('md-membraneLower').value;
    var mup = $('md-membraneUpper').value;
    if (mlo !== m.draft.membraneLower || mup !== m.draft.membraneUpper) m.draft.membraneClear = false; // 自己改了防爆膜：不再是「明確清除」
    m.draft.membraneLower = mlo;
    m.draft.membraneUpper = mup;
    m.serverErrors = {};
    m.notice = '';
    m.hint = false;
    m.fresh = false;
    $('md-cur-box').classList.remove('fresh');
    if (m.uncertain) {
      m.uncertain = false;
      m.draft.requestId = Core.newSpecDraft('', '').requestId;
    }
    renderMgrDetailState();
  }

  function focusMgrField(f) {
    var box = mfieldBox(f);
    if (box) box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    $('md-' + f).focus({ preventScroll: true });
  }

  function leaveDetailByCode() {
    backThen(showMgrList);
  }

  function onMgrSave() {
    var m = S.mgr;
    if (!m || m.sending || m.panel !== null || m.view !== 'detail' || !m.item) return;
    var op = m.item.disabled ? 'enable' : 'update';
    if (Core.saveBlockHint(op, m.item, m.draft) !== '') { // 沒有修改：提示，不送出
      m.hint = true;
      renderMgrDetailState();
      return;
    }
    if (!Core.canSaveNow(m.item)) { // 剛儲存成功、還沒重新讀到正式時間戳記：先讀，不拿暫時資料當 base
      m.notice = Core.REFRESH_NOTICE;
      renderMgrDetailState();
      refreshDetailAfterLoad(m);
      return;
    }
    var errs = Core.specActionCheck(op, m.draft, m.item, S.ctx.inspectors, S.session.inspector);
    if (errs.length > 0) {
      m.showAll = true;
      renderMgrDetailState();
      var first = ['lower', 'upper', 'membraneLower', 'membraneUpper'].filter(function (f) { return errs.some(function (e) { return e.field === f; }); })[0];
      if (first) focusMgrField(first);
      else $('md-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    if (op === 'update') openPanel('confirm');
    else sendAction('enable');
  }

  // ----- 面板（確認修改、停用、放棄修改）。每個面板各佔一層歷史 -----
  function openPanel(kind) {
    var m = S.mgr;
    if (!m || m.panel !== null || m.view !== 'detail') return;
    m.panel = kind;
    if (kind === 'disable') m.disableReq = Core.newSpecDraft('', '').requestId;
    try { history.pushState({ screen: Core.MGR_PANEL_SCREEN }, ''); } catch (e) { /* 不影響使用 */ }
    renderMgrPanel();
    applyMgrChrome();
    renderMgrDetailState();
    $('mgr-panel-msg').focus({ preventScroll: true });
  }

  // 只收 UI（歷史已經退掉了）
  function closePanelUI() {
    var m = S.mgr;
    if (!m) return;
    m.panel = null;
    settlePendingSync(m);
    renderMgrPanel();
    applyMgrChrome();
    renderMgrDetailState();
  }

  function closePanelByCode(then) {
    var m = S.mgr;
    if (!m || m.panel === null) { if (then) then(); return; }
    backThen(function () { closePanelUI(); if (then) then(); });
  }

  function renderMgrPanel() {
    var m = S.mgr;
    var panel = $('mgr-panel');
    if (!m || m.panel === null || !m.item) {
      panel.hidden = true;
      $('main-wrap').removeAttribute('inert');
      renderNav();
      return;
    }
    var name = S.session.inspector;
    var lines = $('mgr-panel-lines');
    var ok = $('btn-mgr-panel-ok');
    lines.textContent = '';
    $('mgr-panel-warn').hidden = true;
    ok.classList.remove('danger');
    if (m.panel === 'confirm') {
      var warns = Core.specConfirmWarnings(m.item, m.draft); // 防爆膜被移除：醒目提示
      $('mgr-panel-warn').textContent = warns.join('\n');
      $('mgr-panel-warn').hidden = warns.length === 0;
      $('mgr-panel-msg').textContent = '確認修改 ' + m.item.product;
      Core.specDiffLines(m.item, m.draft).forEach(function (l) {
        lines.appendChild(el('li', l.changed ? 'changed' : '', l.text));
      });
      $('mgr-panel-sub').textContent = '修改人：' + name;
      ok.textContent = m.sending ? '儲存中…' : (m.uncertain ? '重試' : '確認儲存');
      $('btn-mgr-panel-back').textContent = '返回修改';
    } else if (m.panel === 'disable') {
      $('mgr-panel-msg').textContent = '停用 ' + m.item.product + '？';
      $('mgr-panel-sub').textContent = '停用後，填表的品名清單不再出現這個品名。已存在的檢查紀錄不會改變；之後可以重新啟用。停用人員：' + name;
      ok.textContent = m.sending ? '停用中…' : (m.uncertain ? '重試' : '確定停用');
      ok.classList.add('danger');
      $('btn-mgr-panel-back').textContent = '取消';
    } else {
      $('mgr-panel-msg').textContent = '放棄修改？';
      $('mgr-panel-sub').textContent = Core.discardSummaryText(m.item, m.draft);
      ok.textContent = Core.navInfo('mgr-detail').discardText;
      $('btn-mgr-panel-back').textContent = '繼續編輯';
    }
    $('mgr-panel-retry').hidden = !(m.uncertain && m.panel !== 'discard');
    ok.disabled = m.sending;
    $('btn-mgr-panel-back').disabled = m.sending;
    panel.hidden = false;
    $('main-wrap').setAttribute('inert', '');
    renderNav();
  }

  function onMgrPanelOk() {
    var m = S.mgr;
    if (!m || m.panel === null || m.sending) return;
    if (m.panel === 'confirm') sendAction('update');
    else if (m.panel === 'disable') sendAction('disable');
    else closePanelByCode(leaveDetailByCode); // 放棄：先退面板那一層，再退詳細頁那一層
  }

  // ----- 送出 -----
  // 成功（含 duplicate）：更新填表用的規格（記憶體與本機快取）；被停用的品名若正是表單選的，清除選擇
  function applyActionResult(op, payload, res) {
    var r = Core.applySpecActionResult(S.init, S.form.product, op, res, payload);
    S.init = r.init;
    S.ctx = Core.buildCtx(S.init);
    Core.saveCache(store, S.machine, S.init, Date.now());
    if (r.clearedProduct) {
      S.form.product = '';
      S.staleProduct = '';
      clearError('product');
      if (!S.draftUndecided && Core.filledCount(S.form) > 0) Core.saveDraft(store, S.machine, S.form, Date.now());
    }
    renderSpec();
    renderProductButton();
    applyMembraneState(false);
    renderMissing();
    return r.toast;
  }

  async function sendAction(op) {
    var m = S.mgr;
    if (!m || m.sending || !m.item || m.view !== 'detail') return;
    var payload = Core.buildSpecActionPayload(op, m.item, op === 'disable' ? { requestId: m.disableReq } : m.draft, S.session.inspector);
    var token = ++m.actionToken;
    m.sending = true;
    renderMgrPanel();
    renderMgrDetailState();
    var res = await Core.postSpec(window.fetch.bind(window), cfg.apiUrl, payload, TIMEOUT);
    var kind = Core.classifySpecActionResponse(res);
    var here = S.mgr === m && m.actionToken === token;
    if (here) m.sending = false;
    if (kind === 'ok') {
      if (S.mgr === m && m.data !== null) {
        m.data = Core.patchCatalog(m.data, op, res && res.spec ? res.spec : { product: payload.product, lower: payload.lower, upper: payload.upper, timestamp: '' });
        m.provisional = true; // 重新讀取完成前，清單只是暫時的
      }
      var prevItem = S.mgr === m ? m.item : null;
      var formToast = applyActionResult(op, payload, res); // 就算已離開畫面，後端已寫入，填表用的規格也要更新
      if (here && prevItem) {
        // 3.5 期：成功後留在詳細頁（先退掉面板那一層歷史），換成新值
        closePanelByCode(function () { showDetailAfterSuccess(m, op, payload, res, formToast); });
      } else {
        showToast(formToast);
      }
      return;
    }
    if (!here) return;
    if (kind === 'stale') {
      closePanelByCode(function () { handleStale(m, payload.product); });
      return;
    }
    if (kind === 'rejected') {
      var part = Core.partitionActionErrors(Core.rejectionErrors(res));
      closePanelByCode(function () {
        m.serverErrors = part.fields;
        m.notice = part.general.join('；');
        m.showAll = true;
        renderMgrDetailState();
        var first = ['lower', 'upper', 'membraneLower', 'membraneUpper'].filter(function (f) { return part.fields[f]; })[0];
        if (first) focusMgrField(first);
        else if (m.notice !== '') $('md-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
      });
      return;
    }
    m.uncertain = true; // 網路錯誤、逾時、伺服器錯誤：同一個 requestId 重送不會重複
    settlePendingSync(m); // 儲存結束，沒有面板可關時在這裡套用延後的重讀結果
    renderMgrPanel();
    renderMgrDetailState();
    if (m.panel === null) $('md-retry-msg').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // 成功後留在詳細頁：目前規格粗深框強調、輸入框換成新值、未存修改歸零；停用／啟用原地換版面。清單那一列同步更新
  function showDetailAfterSuccess(m, op, payload, res, formToast) {
    if (S.mgr !== m || m.view !== 'detail' || !m.item) return;
    var r = Core.mgrDetailAfterSuccess(m.item, op, res, payload);
    Object.assign(m, Core.detailStateAfterSuccess(r));
    var reload = m.reload === true;
    m.reload = false;
    renderMgr();
    $('md-cur-box').scrollIntoView({ block: 'nearest' });
    showToast(op === 'disable' ? formToast : r.toast);
    setTimeout(function () {
      if (S.mgr !== m) return;
      m.fresh = false;
      $('md-cur-box').classList.remove('fresh');
    }, 2500);
    if (reload) refreshDetailAfterLoad(m);
  }

  // 重新讀取清單，把詳細頁的目前規格與變更紀錄換成後端的正式內容（使用者已輸入的內容保留）
  async function refreshDetailAfterLoad(m) {
    var ok = await loadMgrData();
    if (S.mgr !== m) return;
    var fresh = ok && m.item && m.data !== null ? Core.findCatalogItem(m.data, m.item.product) : null;
    var step = Core.refreshDetailStep(m, ok, fresh);
    Object.assign(m, step);
    if (m.view !== 'detail') return;
    if (step.applied) renderMgrDetail(); else renderMgrDetailState();
  }

  // 延後的套用到期（面板關了、儲存結束）：以目前清單的內容換上
  function settlePendingSync(m) {
    if (!Core.pendingSyncDue(m)) return;
    var fresh = m.item && m.data !== null ? Core.findCatalogItem(m.data, m.item.product) : null;
    var r = Core.applyFreshItemState(m, fresh);
    Object.assign(m, r);
    if (r.applied) renderMgrDetail();
  }

  // 規格已被別人更新：重新讀取，停在同一品名的詳細頁（用新值）
  async function handleStale(m, product) {
    var msg = '規格已被更新，請重新確認';
    showToast(msg);
    m.notice = msg;
    renderMgrDetailState();
    var ok = await loadMgrData();
    if (S.mgr !== m || m.view !== 'detail') return;
    var it = ok ? Core.findCatalogItem(m.data, product) : null;
    if (it) {
      openMgrDetail(product, false);
      m.notice = msg;
      renderMgrDetailState();
    } else if (ok) {
      leaveDetailByCode(); // 品名已不存在
    }
  }

  function bindMgr() {
    $('mgr-q').addEventListener('input', onMgrQuery);
    $('mgr-q').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); $('mgr-q').blur(); }
    });
    $('mgr-dis-toggle').addEventListener('click', function () {
      if (!S.mgr) return;
      S.mgr.disOpen = !S.mgr.disOpen;
      S.mgr.disManual = true;
      renderMgrList();
    });
    $('btn-mgr-retry').addEventListener('click', function () { loadMgrData(); });
    $('mgr-add').addEventListener('click', function () { enterSpecAdd(false, '', false, 'mgr'); });
    $('md-lower').addEventListener('input', onMgrEdited);
    $('md-upper').addEventListener('input', onMgrEdited);
    $('md-membraneLower').addEventListener('input', onMgrEdited);
    $('md-membraneUpper').addEventListener('input', onMgrEdited);
    $('md-mem-clear').addEventListener('click', function () { // 防爆膜規格有誤：明確清空（兩格留空儲存）
      var m = S.mgr;
      if (!m || !m.draft || !m.item || m.sending) return;
      m.draft.membraneLower = '';
      m.draft.membraneUpper = '';
      m.draft.membraneClear = true;
      m.serverErrors = {};
      m.notice = '';
      m.hint = false;
      renderMgrDetail();
    });
    $('btn-mgr-save').addEventListener('click', onMgrSave);
    $('md-disable').addEventListener('click', function () {
      var m = S.mgr;
      if (!m || m.sending || m.panel !== null || m.view !== 'detail' || !m.item || m.item.disabled) return;
      openPanel('disable');
    });
    $('btn-mgr-panel-ok').addEventListener('click', onMgrPanelOk);
    $('btn-mgr-panel-back').addEventListener('click', function () {
      var m = S.mgr;
      if (!m || m.panel === null || m.sending) return;
      closePanelByCode();
    });
    $('screen-mgr').addEventListener('submit', function (ev) { ev.preventDefault(); });
    bindCorrect();
  }

  // 依目前狀態顯示離線／清單／詳細頁與面板
  function renderMgr() {
    var m = S.mgr;
    if (!m) return;
    var ready = m.mode === 'ready';
    $('mgr-offline').hidden = ready;
    $('mgr-list-view').hidden = !(ready && m.view === 'list');
    $('mgr-detail-view').hidden = !(ready && m.view === 'detail');
    if (ready && m.view === 'list') renderMgrList();
    if (ready && m.view === 'detail') renderMgrDetail();
    renderCorrectViews(m, ready);
    renderMgrPanel();
    applyMgrChrome();
  }

  /* 3.6-correct:begin */
  // ---------- 3.6 期：更正品名 ----------
  // 決策都在 core.js（別名、導覽、畫面狀態、送出後的狀態）；這裡只呼叫純函式、用 Object.assign 套回傳值、畫面。

  // 填寫中的品名是已被更正的舊名 → 換成正確品名並提示
  function applyAliasToForm() {
    if (!S.form || !S.ctx) return;
    var r = Core.aliasDraftState(S.form.product, S.staleProduct, S.ctx.aliases);
    if (!r.changed) return;
    S.form.product = r.product;
    S.staleProduct = r.stale;
    clearError('product');
    renderProductButton();
    renderSpec();
    applyMembraneState(false);
    renderMissing();
    showToast(r.notice);
    scheduleDraft();
  }

  // 還原的草稿裡是舊品名（loadDraft 已換成正確品名）→ 提示
  function noteDraftAlias() {
    var an = Core.draftAliasNotice(store, S.machine, S.ctx.aliases);
    var st = Core.aliasDraftState('', S.staleProduct, S.ctx.aliases);
    if (st.changed) S.staleProduct = st.stale;
    if (an !== '' || st.changed) showToast(an !== '' ? an : st.notice);
  }

  // 即時送出被擋（別支手機剛更正了這個品名）：自動換成正確品名、重新讀取規格，請人員重新確認後再送
  async function handleCorrectedRejection(errors, info) {
    var st = Core.correctedSubmitApply(errors, S.form.product, S.init, info);
    S.init = st.init;
    S.ctx = Core.buildCtx(S.init);
    Core.saveCache(store, S.machine, S.init, Date.now());
    S.form.product = st.product;
    S.staleProduct = '';
    clearError('product');
    renderProductButton();
    renderSpec();
    applyMembraneState(false); // 正確品名有防爆膜規格 → 欄位出現（仍由人員確認後再送）
    renderMissing();
    scheduleDraft();
    $('form-err').textContent = st.notice;
    $('form-err').hidden = false;
    $('form-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
    showToast(st.notice);
    await refreshInit();
    renderSpec();
    applyMembraneState(false);
  }

  // 更正成功後：填表用的資料（別名、清單、最近用過、表單目前的品名）跟著換，回提示文字
  function applyCorrectionToApp(payload, res) {
    var r = Core.applyCorrectionResult(S.init, S.form.product, payload, res);
    S.init = r.init;
    S.ctx = Core.buildCtx(S.init);
    Core.saveCache(store, S.machine, S.init, Date.now());
    if (r.productChanged) {
      S.form.product = r.product;
      S.staleProduct = '';
      clearError('product');
      if (!S.draftUndecided && Core.filledCount(S.form) > 0) Core.saveDraft(store, S.machine, S.form, Date.now());
    }
    renderSpec();
    renderProductButton();
    applyMembraneState(false);
    renderMissing();
    return r.toast;
  }

  function segmentsInto(node, segs) {
    node.textContent = '';
    segs.forEach(function (g) { node.appendChild(el('span', g.diff ? 'mc-d' : '', g.text)); });
  }

  // 清單上的「有更正未完成」提示
  function renderIncomplete() {
    var m = S.mgr;
    var list = m && Array.isArray(m.incomplete) ? m.incomplete : [];
    $('mgr-incomplete').hidden = list.length === 0;
    if (list.length === 0) return;
    $('mgr-incomplete-msg').textContent = Core.incompleteText(list);
    var msg = m.resumeError || '';
    $('mgr-resume-err').textContent = msg;
    $('mgr-resume-err').hidden = msg === '';
    $('btn-mgr-resume').disabled = m.sending === true;
    $('btn-mgr-resume').textContent = m.sending === true ? '繼續中…' : '繼續完成';
  }

  async function onResume() {
    var m = S.mgr;
    if (!m || m.sending || m.view !== 'list' || !m.incomplete || m.incomplete.length === 0) return;
    var entry = m.incomplete[0];
    var payload = Core.buildResumePayload(entry, S.session.inspector);
    m.sending = true;
    m.resumeError = '';
    renderMgr();
    var res = await Core.postSpec(window.fetch.bind(window), cfg.apiUrl, payload, TIMEOUT);
    var kind = Core.classifyCorrectResponse(res);
    var toast = kind === 'ok' ? applyCorrectionToApp(payload, res) : '';
    if (S.mgr !== m) { if (toast !== '') showToast(toast); return; }
    Object.assign(m, Core.resumeDoneState(kind, res, entry));
    if (kind === 'ok') Object.assign(m, Core.correctPatchState(m.data, payload, res));
    renderMgr();
    if (kind === 'ok') { showToast(toast); loadMgrData(); }
  }

  // 詳細頁：更正按鈕、舊品名警示、變更紀錄的補充文字
  function renderDetailExtras(it) {
    var alerts = Array.isArray(it.alerts) ? it.alerts : [];
    $('md-alerts').hidden = alerts.length === 0;
    $('md-alerts').textContent = alerts.join('\n');
    $('md-correct').disabled = S.mgr.sending === true;
  }

  function appendHistNote(li, l) {
    if (l.note) li.appendChild(el('span', 'md-h-note', l.note));
  }

  // 兩個新畫面（輸入、確認）與底部列
  function renderCorrectViews(m, ready) {
    $('mgr-correct-view').hidden = !(ready && m.view === 'correct');
    $('mgr-confirm-view').hidden = !(ready && m.view === 'confirm');
    if (!ready || !m.item || !m.corr) return;
    if (m.view === 'correct') renderCorrectInput();
    if (m.view === 'confirm') renderCorrectConfirm();
    renderNav();
  }

  function renderCorrectInput() {
    var m = S.mgr;
    var c = m.corr;
    var st = Core.correctInputState(c, m.item, m.data);
    segmentsInto($('mc-wrong'), Core.correctWrongSegments(m.item.product, st.target));
    if ($('mc-target').value !== c.target) $('mc-target').value = c.target;
    $('mc-as').hidden = st.saveAs === '';
    $('mc-as').textContent = st.saveAs;
    var msg = c.error !== '' ? c.error : st.error;
    $('mc-err').textContent = msg;
    $('mc-err').hidden = msg === '';
    var sug = Core.correctSuggestions(m.item, m.data, c.target);
    var ul = $('mc-sug');
    ul.textContent = '';
    sug.forEach(function (x) {
      var li = el('li');
      var b = el('button', 'mc-sug-row');
      b.type = 'button';
      var name = el('span', 'mc-sug-name');
      segmentsInto(name, x.segments);
      b.appendChild(name);
      b.appendChild(el('span', 'mc-sug-side', x.rangeText + (x.disabled ? '（已停用）' : '')));
      b.addEventListener('click', function () { onCorrectPick(x.product); });
      li.appendChild(b);
      ul.appendChild(li);
    });
    $('mc-sug-sec').hidden = sug.length === 0;
    $('btn-corr-next').hidden = false;
    $('btn-corr-go').hidden = true;
    $('btn-corr-next').disabled = !st.canNext || c.loading === true;
    $('btn-corr-next').textContent = c.loading === true ? '檢查中…' : '下一步：檢查影響範圍';
    $('corr-hint').hidden = true;
  }

  function renderCorrectConfirm() {
    var m = S.mgr;
    var c = m.corr;
    var cs = Core.correctConfirmState(c, m.sending === true, m.item.product);
    if (!cs.ready) return;
    segmentsInto($('mcf-wrong'), cs.wrongSegments);
    segmentsInto($('mcf-target'), cs.targetSegments);
    $('mcf-arrow').textContent = '↓ ' + cs.arrowText;
    $('mcf-warn').hidden = cs.warnLines.length === 0;
    $('mcf-warn').textContent = cs.warnLines.join('\n');
    $('mcf-impact').classList.toggle('big', cs.big);
    $('mcf-head').textContent = cs.headline;
    var ul = $('mcf-groups');
    ul.textContent = '';
    cs.groups.forEach(function (g) { ul.appendChild(el('li', '', g)); });
    $('mcf-lines').textContent = cs.lines.join('\n');
    $('mcf-check').setAttribute('aria-checked', String(c.checked === true));
    $('mcf-who').textContent = '更正人員：' + S.session.inspector + '。每次更正都會留紀錄，可以查到改了哪些紀錄。';
    $('mcf-err').textContent = c.error;
    $('mcf-err').hidden = c.error === '';
    $('mcf-retry').hidden = c.uncertain !== true;
    $('btn-corr-next').hidden = true;
    $('btn-corr-go').hidden = false;
    $('btn-corr-go').textContent = cs.buttonText;
    $('btn-corr-go').disabled = m.sending === true;
    $('btn-corr-go').classList.toggle('dim', !cs.enabled);
    $('corr-hint').hidden = true;
  }

  // 詳細頁 → 輸入畫面（多一層歷史）
  function openCorrect() {
    var m = S.mgr;
    if (!m || m.sending || m.panel !== null || m.view !== 'detail' || !m.item) return;
    if (!Core.canSaveNow(m.item)) { // 剛儲存成功、還沒讀到正式時間戳記：先重新讀取
      m.notice = Core.REFRESH_NOTICE;
      renderMgrDetailState();
      refreshDetailAfterLoad(m);
      return;
    }
    try { history.pushState({ screen: Core.MGR_CORRECT_SCREEN }, ''); } catch (e) { /* 不影響使用 */ }
    Object.assign(m, Core.openCorrectState());
    renderMgr();
    window.scrollTo(0, 0);
    $('mc-target').focus({ preventScroll: true });
  }

  function onCorrectInput() {
    var m = S.mgr;
    if (!m || m.view !== 'correct' || !m.corr || m.corr.loading) return;
    Object.assign(m, Core.correctEditState(m.corr, $('mc-target').value));
    renderCorrectInput();
  }

  function onCorrectPick(name) {
    var m = S.mgr;
    if (!m || m.view !== 'correct' || !m.corr || m.corr.loading) return;
    Object.assign(m, Core.correctEditState(m.corr, name));
    renderCorrectInput();
  }

  // 輸入畫面「下一步」：讀取影響範圍，成功才進確認畫面
  async function onCorrectNext() {
    var m = S.mgr;
    if (!m || m.view !== 'correct' || !m.corr || m.corr.loading || !m.item) return;
    var st = Core.correctInputState(m.corr, m.item, m.data);
    if (!st.canNext) {
      Object.assign(m, Core.correctErrorState(m.corr, st.error !== '' ? st.error : '請輸入正確品名'));
      renderCorrectInput();
      return;
    }
    Object.assign(m, Core.correctLoadingState(m.corr));
    renderCorrectInput();
    var res = await Core.fetchCorrectPreview(window.fetch.bind(window), cfg.apiUrl, m.item.product, st.target, TIMEOUT);
    if (S.mgr !== m || m.view !== 'correct') return;
    var kind = Core.classifyCorrectPreview(res);
    if (kind !== 'ok') {
      Object.assign(m, Core.correctPreviewFailedState(m.corr, kind, res));
      renderCorrectInput();
      return;
    }
    if (Core.correctPreviewOutdated(m.corr, res)) { // 等待期間輸入又改了
      Object.assign(m, Core.correctErrorState(m.corr, ''));
      renderCorrectInput();
      return;
    }
    try { history.pushState({ screen: Core.MGR_CONFIRM_SCREEN }, ''); } catch (e) { /* 不影響使用 */ }
    Object.assign(m, Core.correctPreviewLoadedState(m.corr, res));
    renderMgr();
    window.scrollTo(0, 0);
  }

  function onCorrectCheck() {
    var m = S.mgr;
    if (!m || m.view !== 'confirm' || m.sending || !m.corr) return;
    Object.assign(m, Core.correctCheckedState(m.corr, m.corr.checked !== true));
    renderCorrectConfirm();
  }

  // 送出中按返回鍵：歷史已退一層，補回確認畫面那一層
  function restoreConfirmLayer() {
    try { history.pushState({ screen: Core.MGR_CONFIRM_SCREEN }, ''); } catch (e) { /* 不影響使用 */ }
  }

  // 連退 n 層歷史（每層都等 popstate），退完才執行 then
  function unwindMgr(n, then) {
    if (n <= 0) { then(); return; }
    backThen(function () { unwindMgr(n - 1, then); });
  }

  async function onCorrectGo() {
    var m = S.mgr;
    if (!m || m.sending || m.view !== 'confirm' || !m.corr || !m.item) return;
    var block = Core.correctSendBlock(m.corr, m.item);
    if (block !== '') {
      Object.assign(m, Core.correctErrorState(m.corr, block));
      renderCorrectConfirm();
      $('mcf-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
      return;
    }
    var payload = Core.buildCorrectPayload(m.corr, m.item, S.session.inspector);
    var token = ++m.actionToken;
    m.sending = true;
    renderMgr();
    var res = await Core.postSpec(window.fetch.bind(window), cfg.apiUrl, payload, TIMEOUT);
    var kind = Core.classifyCorrectResponse(res);
    var here = S.mgr === m && m.actionToken === token;
    if (kind === 'ok') {
      var toast = applyCorrectionToApp(payload, res); // 後端已寫入：就算已離開畫面，填表用的資料也要換
      if (!here) { showToast(toast); return; }
      m.sending = false;
      finishCorrect(m, payload, res, toast);
      return;
    }
    if (!here) return;
    if (kind === 'stale') { // 規格已被別人更新：退回詳細頁，重新讀取
      m.sending = false;
      unwindMgr(2, function () {
        Object.assign(m, Core.detailViewState());
        renderMgr();
        handleStale(m, payload.product);
      });
      return;
    }
    Object.assign(m, Core.correctFailState(m.corr, kind, res));
    renderMgr();
    $(m.corr.uncertain === true ? 'mcf-retry' : 'mcf-err').scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // 更正完成：退回詳細頁那一層，用回應在本機更新清單並直接顯示正確品名的詳細頁，重新讀取放背景
  function finishCorrect(m, payload, res, toast) {
    unwindMgr(2, function () { // 退回詳細頁那一層（清單那層在它之下），直接顯示正確品名；不等重新讀取
      if (S.mgr !== m) return;
      Object.assign(m, Core.correctResultState(m.data, payload, res, new Date().toISOString()));
      m.actionToken++;
      renderMgr();
      window.scrollTo(0, 0);
      showToast(toast);
      var freshToken = m.actionToken;
      setTimeout(function () { // 強調 2.5 秒後清除（離開畫面或已有新動作就不動）
        if (S.mgr !== m || m.actionToken !== freshToken) return;
        Object.assign(m, Core.freshClearedState());
        $('md-cur-box').classList.remove('fresh');
      }, Core.FRESH_MS);
      refreshDetailAfterLoad(m); // 背景重新讀取：失敗不蓋掉成功結果
    });
  }

  function bindCorrect() {
    $('md-correct').addEventListener('click', openCorrect);
    $('mc-target').addEventListener('input', onCorrectInput);
    $('mc-target').addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') { ev.preventDefault(); $('mc-target').blur(); }
    });
    $('btn-corr-next').addEventListener('click', onCorrectNext);
    $('btn-corr-go').addEventListener('click', onCorrectGo);
    $('mcf-check').addEventListener('click', onCorrectCheck);
    $('btn-mgr-resume').addEventListener('click', onResume);
  }
  /* 3.6-correct:end */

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
    S.init = Core.applyAliasesToInit(init);
    S.ctx = Core.buildCtx(S.init);
    S.fromCache = fromCache;
    S.savedAt = savedAt;
    S.lastTemps = Core.lastTemps(store, S.machine);
    if (firstTime) S.form = Core.newForm(S.machine);
    renderTempPlaceholders();
    if (firstTime) syncInputsFromForm(); else renderSpec();
    applyAliasToForm();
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
      if (S.screen === 'screen-login') { renderLoginOptions($('l-inspector').value); $('btn-login').disabled = S.init.inspectors.length === 0; $('l-empty').hidden = S.init.inspectors.length > 0; }
      var rc = Core.reconcileProduct(S.form.product, S.staleProduct, S.init.specs);
      S.form.product = rc.product;
      S.staleProduct = rc.stale;
      if (rc.changed) {
        clearError('product');
        renderSpec();
        renderMissing();
        scheduleDraft();
      }
      applyMembraneState(false); // 規格重新讀到：防爆膜規格有增減時跟著顯示或隱藏
      renderProductButton();
      if (S.pick) { S.pick.recent = pickRecent(); renderPicker(); }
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
      S.firstRecent = { recent: res.recent, online: true };
      showLogin();
    } else {
      var cached = Core.loadCache(store, S.machine);
      if (cached) {
        applyInit(cached.init, true, cached.savedAt);
        S.firstRecent = { recent: null, online: false };
        showLogin();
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
    // 有意的操作（點擊、按鍵）之後的返回一律照常：清掉「剛退回填寫頁」的保護
    ['pointerdown', 'keydown'].forEach(function (t) {
      document.addEventListener(t, function () { if (S.screen === 'screen-form') S.nav.formGuardUntil = 0; }, true);
    });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', function () { if (S.draftTimer !== null) saveDraftNow(); });
    registerWorker();
    // 重新整理後 history.state 可能殘留 productPick／specAdd，清掉（不會重新開啟任何畫面）
    try { if (Core.isStaleNavState(history.state)) history.replaceState(null, ''); } catch (e) { /* 不影響使用 */ }
    start();
  }

  init();
})();
