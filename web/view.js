/* 查閱頁的登入、清單與明細畫面。 */
(function () {
  'use strict';

  const Core = window.ViewerCore;
  const { CATEGORIES, RECORD_HEADERS, normalizeMachine } = window.InspectionLogic;
  const config = window.APP_CONFIG || {};
  const $ = (id) => document.getElementById('view-' + id);
  const NETWORK_ERROR = '連不上，請確認網路後再試';
  const FORMAT_ERROR = '資料格式不正確，請稍後再試';
  const DETAIL_FOOTER = ['紀錄ID', '用戶端時間'];
  const TIME_FIELDS = ['伺服器時間', '規格時間戳記', '用戶端時間'];
  const MEMBRANE_FIELDS = RECORD_HEADERS.filter((field) => field.startsWith('防爆膜'));
  const MONO_FIELDS = new Set([
    ...TIME_FIELDS, ...MEMBRANE_FIELDS, '紀錄ID', '機台', '模號',
    '上模溫度', '下模溫度1', '下模溫度2', '下模溫度3', '厚度最小值', '厚度最大值', '厚度下限', '厚度上限'
  ]);
  const FROM_INDEX = 'viewFromIndex';
  const FROM_INDEX_MAX_AGE_MS = 60_000;
  const BACK_GUARD_MS = 600;
  const REFRESH_TOAST_MS = 4000;

  const local = storage('localStorage');
  const session = storage('sessionStorage');
  let pass;
  let navigation;
  let backGuardUntil = 0;
  let loginBusy = false;
  let viewerWarmed = false;
  let throttleUntil = 0;
  let throttleTimer;
  let listSequence = 0;
  let listBusy = false;
  let listBody;
  let listRetry;
  let nextCursor = null;
  let rowCount = 0;
  let lastPageEmpty = false;
  let searchTimer;
  let refreshTimer;
  let composing = false;
  let committedQuery = '';
  let detail;
  let detailSequence = 0;
  let leavingDetail = false;

  function storage(name) {
    try { return window[name]; } catch { return undefined; }
  }

  function el(tag, className = '', text = '') {
    const item = document.createElement(tag);
    item.className = className;
    item.textContent = text;
    return item;
  }

  function message(id, text) {
    $(id).textContent = text;
    $(id).hidden = !text;
  }

  function status(id, text, error = false) {
    $(id).className = (error ? 'form-err' : 'mgr-status') + ' view-feedback';
    message(id, text);
  }

  function setNavigation(screen, row) {
    navigation = Core.VIEW_NAV_TABLE[screen];
    $('nav-title').textContent = typeof navigation.title === 'function' ? navigation.title(row) : navigation.title;
    $('nav-title').className = screen === 'detail' ? 'nav-title mono' : 'nav-title';
    $('nav-back').textContent = navigation.backText;
  }

  function show(screen, row) {
    for (const id of ['closed', 'login', 'list', 'detail']) $(id).hidden = id !== screen;
    setNavigation(screen, row);
    if (screen === 'login') warmViewer();
  }

  async function warmViewer() {
    if (viewerWarmed || navigator.onLine === false) return;
    viewerWarmed = true;
    try {
      await fetch(config.viewerUrl, { method: 'GET', credentials: 'omit', cache: 'no-store', mode: 'no-cors' });
    } catch { /* 暖機失敗不影響登入。 */ }
  }

  function updateOffline() {
    $('offline').hidden = navigator.onLine !== false;
  }

  function rememberEntry() {
    try {
      const mark = session?.getItem(FROM_INDEX);
      if (mark == null) return;
      session.removeItem(FROM_INDEX);
      const timestamp = Number(mark);
      const age = Date.now() - timestamp;
      if (!Number.isSafeInteger(timestamp) || String(timestamp) !== mark || age < 0 || age > FROM_INDEX_MAX_AGE_MS) return;
      history.replaceState({ ...history.state, fromIndex: true }, '');
    } catch { /* 儲存空間可能停用，仍可依機台返回。 */ }
  }

  function onBack() {
    const now = Date.now();
    if (loginBusy || leavingDetail || now < backGuardUntil) return;
    backGuardUntil = now + BACK_GUARD_MS;
    if (navigation.target === 'list') {
      leaveDetail();
    } else if (history.state?.fromIndex) {
      history.back();
    } else {
      const machine = normalizeMachine(new URLSearchParams(location.search).get('m'));
      location.replace(machine ? 'index.html?m=' + encodeURIComponent(machine) : 'index.html');
    }
  }

  function isChecked(id) {
    return $(id).getAttribute('aria-checked') === 'true';
  }

  function setChecked(id, checked) {
    $(id).setAttribute('aria-checked', String(checked));
  }

  async function send(body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.requestTimeoutMs);
    try {
      const response = await fetch(config.viewerUrl, {
        method: 'POST', headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify(body), signal: controller.signal, cache: 'no-store', credentials: 'omit'
      });
      if (!response.ok) return null;
      const result = await response.json();
      return typeof result?.ok === 'boolean' ? result : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function authorized(body, isCurrent) {
    if (!hasCurrentPass()) return { current: false };
    const result = await Core.requestWithAuth(send, body, isCurrent);
    if (!isCurrent()) return { current: false };
    if (result?.code === 'AUTH') {
      logout('請重新輸入查閱密碼');
      return { current: false };
    }
    return { current: true, result };
  }

  function hasCurrentPass() {
    if (Core.isTokenCurrent(pass)) return true;
    logout('請重新輸入查閱密碼');
    return false;
  }

  function logout(notice = '') {
    Core.clearToken(local, session);
    pass = null;
    ++listSequence;
    cancelSearch();
    detail = null;
    listBody = null;
    listRetry = null;
    $('rows').replaceChildren();
    $('rows').hidden = true;
    $('detail-rows').replaceChildren();
    $('detail-footer').replaceChildren();
    hideRefresh();
    $('sync').textContent = '';
    $('count').textContent = '';
    $('meta').hidden = true;
    $('stale').hidden = true;
    options($('machine'), []);
    $('query').value = '';
    committedQuery = '';
    $('password').value = '';
    setChecked('remember', false);
    $('login-retry').hidden = true;
    message('login-error', notice);
    if (history.state?.view === 'detail') leaveDetail();
    show('login');
    window.scrollTo(0, 0);
  }

  function updateThrottle() {
    const remaining = throttleUntil - Date.now();
    const throttled = remaining > 0;
    $('nav-back').disabled = loginBusy;
    $('login-submit').disabled = loginBusy || throttled;
    if (throttled) {
      const minutes = Core.retryMinutes(remaining / 1000);
      message('login-error', `嘗試太多次，請 ${minutes} 分鐘後再試`);
      throttleTimer = setTimeout(updateThrottle, remaining - (minutes - 1) * 60000);
    } else if (throttleUntil) {
      throttleUntil = 0;
      message('login-error', '');
    }
  }

  async function login(event) {
    event?.preventDefault();
    if (loginBusy || Date.now() < throttleUntil || !$('login').reportValidity()) return;
    const remember = isChecked('remember');
    loginBusy = true;
    updateThrottle();
    $('login-retry').hidden = true;
    resetFilters();
    const criteria = filters();
    const firstPage = Core.listRequest(undefined, criteria, null);
    const { filter, limit } = firstPage;
    const result = await send({ action: 'login', password: $('password').value, remember, list: { filter, limit } });
    loginBusy = false;
    if (result) $('password').value = '';
    if (result?.ok) {
      Core.saveToken(local, session, result, remember);
      pass = { token: result.token, expiresAt: result.expiresAt };
      show('list');
      showFirstPage(criteria, { ...firstPage, token: pass.token }, result.list);
    } else if (result?.retryAfterSec > 0) {
      clearTimeout(throttleTimer);
      throttleUntil = Date.now() + result.retryAfterSec * 1000;
    } else {
      message('login-error', result ? result.error || '登入失敗，請再試一次' : NETWORK_ERROR);
      $('login-retry').hidden = !!result;
    }
    updateThrottle();
  }

  function options(select, values) {
    const selected = select.value;
    select.replaceChildren();
    for (const value of ['', ...values]) {
      const option = el('option', '', value || '全部');
      option.value = value;
      select.append(option);
    }
    select.value = values.includes(selected) ? selected : '';
  }

  function filters() {
    if (!composing) committedQuery = $('query').value;
    return {
      days: $('date').value, machine: $('machine').value, category: $('category').value,
      ngOnly: isChecked('ng'), q: Core.searchText(committedQuery)
    };
  }

  function resetFilters() {
    $('date').value = '7';
    $('machine').value = '';
    $('category').value = '';
    setChecked('ng', false);
    $('query').value = '';
    committedQuery = '';
    composing = false;
  }

  function setListBusy(busy) {
    listBusy = busy;
    $('more').hidden = nextCursor === null;
    $('more').disabled = busy;
    $('more').textContent = lastPageEmpty ? '繼續找' : '載入更多';
    $('list-retry').hidden = !listRetry || busy;
    if (busy) status('list-status', '讀取中');
  }

  function cancelSearch() {
    clearTimeout(searchTimer);
    searchTimer = undefined;
  }

  function hideRefresh() {
    clearTimeout(refreshTimer);
    $('refresh').hidden = true;
  }

  function queueSearch() {
    cancelSearch();
    ++listSequence; // 等候輸入結束時，已發出的舊查詢也不得更新畫面。
    setListBusy(true);
    searchTimer = setTimeout(startList, 400);
  }

  function startList() {
    if (!pass) return;
    const criteria = filters();
    return showFirstPage(criteria, Core.listRequest(pass.token, criteria, null));
  }

  function showFirstPage(criteria, body, initialPage) {
    cancelSearch();
    const summary = [$('date').selectedOptions[0].textContent, criteria.machine || '全部機台'];
    if (criteria.category) summary.push(criteria.category);
    if (criteria.ngOnly) summary.push('只看 NG');
    if (criteria.q) summary.push(criteria.q);
    $('summary').textContent = summary.join('・');
    hideRefresh();
    listBody = body;
    return loadList(null, false, initialPage);
  }

  function renderMeta(meta) {
    $('sync').textContent = '資料更新：' + Core.formatTime(meta.lastSync);
    $('count').textContent = `共 ${meta.count} 筆`;
    $('meta').hidden = false;
    $('stale').hidden = meta.stale !== true;
    options($('machine'), meta.machines);
  }

  function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }

  function hasDetailFields(row) {
    return isRecord(row) && RECORD_HEADERS.every((field) => Object.prototype.hasOwnProperty.call(row, field));
  }

  function validListPage({ meta, rows, nextCursor }) {
    return isRecord(meta) && Array.isArray(meta.machines) && meta.machines.every((machine) => typeof machine === 'string') &&
      Number.isInteger(meta.count) && meta.count >= 0 && typeof meta.stale === 'boolean' &&
      (meta.lastSync === null || typeof meta.lastSync === 'string') &&
      Array.isArray(rows) && rows.every(isRecord) &&
      (nextCursor === null || typeof nextCursor === 'string');
  }

  async function loadList(cursor, refreshed = false, initialPage) {
    const sequence = ++listSequence;
    const isCurrent = () => sequence === listSequence;
    const retry = () => loadList(cursor, refreshed);
    const body = cursor === null ? listBody : { ...listBody, cursor };
    if (cursor === null) {
      nextCursor = null;
      rowCount = 0;
      lastPageEmpty = false;
      $('rows').replaceChildren();
      $('rows').hidden = true;
    }
    listRetry = null;
    try {
      let result = initialPage;
      if (result?.ok !== true || !validListPage(result)) {
        setListBusy(true);
        const response = await authorized(body, isCurrent);
        if (!response.current) return;
        result = response.result;
        if (!result?.ok) {
          status('list-status', result ? result.error : NETWORK_ERROR, true);
          if (!result) listRetry = retry;
          return;
        }
        if (!validListPage(result)) throw new TypeError(FORMAT_ERROR);
      } else if (!hasCurrentPass()) {
        return;
      }
      if (result.reset === true && cursor !== null) return loadList(null, true);

      const rows = result.rows.map(listRow);
      renderMeta(result.meta);
      $('rows').append(...rows);
      rowCount += rows.length;
      $('rows').hidden = rowCount === 0;
      nextCursor = result.nextCursor;
      lastPageEmpty = rows.length === 0;
      let text = '';
      if (lastPageEmpty && nextCursor !== null) text = '這段期間沒找到，繼續往前找';
      else if (!rowCount && nextCursor === null) text = '沒有符合條件的紀錄';
      status('list-status', text);
      if (refreshed) {
        hideRefresh();
        $('refresh').hidden = false;
        refreshTimer = setTimeout(hideRefresh, REFRESH_TOAST_MS);
      }
    } catch {
      if (isCurrent()) {
        status('list-status', FORMAT_ERROR, true);
        listRetry = retry;
      }
    } finally {
      if (isCurrent()) setListBusy(false);
    }
  }

  function displayValue(field, value) {
    if (TIME_FIELDS.includes(field)) return Core.formatTime(value);
    return Core.isBlank(value) ? '—' : String(value);
  }

  function listRow(row) {
    const item = el('li');
    const button = el('button', 'mgr-row');
    button.type = 'button';
    const labels = el('span', 'view-row');
    const headline = el('strong');
    headline.append(el('span', 'mono', displayValue('伺服器時間', row['伺服器時間'])));
    for (const field of ['機台', '模號']) {
      const label = el('span', '', `・${field} `);
      label.append(el('span', 'mono', displayValue(field, row[field])));
      headline.append(label);
    }
    const meta = el('span', 'view-row-meta');
    for (const field of ['品名', '檢驗類別', '檢查人員']) {
      meta.append(el('span', '', `${field} ${displayValue(field, row[field])}`));
    }
    meta.append(el('span', row['判定'] === 'NG' ? 'mark mark-ng' : '', '判定 ' + displayValue('判定', row['判定'])));
    if (Core.outOfSpec(row).length) meta.append(el('span', 'mark mark-warn', '超出規格'));
    labels.append(headline, meta);
    const chevron = el('span', 'mgr-chev', '›');
    chevron.setAttribute('aria-hidden', 'true');
    button.append(labels, chevron);
    button.addEventListener('click', () => {
      detail = { row, button, scrollY: window.scrollY };
      const state = { view: 'detail' };
      if (history.state?.fromIndex) state.fromIndex = true;
      history.pushState(state, '');
      showDetail();
    });
    item.append(button);
    return item;
  }

  function renderDetail(row) {
    const rows = $('detail-rows');
    const footer = $('detail-footer');
    rows.replaceChildren();
    footer.replaceChildren();
    const flags = Core.outOfSpec(row);
    const hasMembrane = MEMBRANE_FIELDS.some((field) => !Core.isBlank(row[field]));
    for (const field of RECORD_HEADERS) {
      if (!hasMembrane && MEMBRANE_FIELDS.includes(field)) continue;
      if (DETAIL_FOOTER.includes(field)) continue;
      const label = el('th', '', field);
      label.scope = 'row';
      const value = el('td', field === '判定' && row[field] === 'NG' ? 'ng' : '');
      const text = displayValue(field, row[field]);
      if (MONO_FIELDS.has(field)) value.append(el('span', 'mono', text));
      else value.textContent = text;
      if (flags.includes(field)) value.append(el('span', 'mark mark-warn', '超出規格'));
      const line = el('tr');
      line.append(label, value);
      rows.append(line);
    }
    for (const field of DETAIL_FOOTER) {
      const item = el('p', 'hint', `${field}：`);
      item.append(el('span', 'mono', displayValue(field, row[field])));
      footer.append(item);
    }
    $('detail-content').hidden = false;
  }

  async function showDetail(forceReload = false) {
    if (!hasCurrentPass()) return;
    const selected = detail;
    const sequence = ++detailSequence;
    const isCurrent = () => detail === selected && sequence === detailSequence && !$('detail').hidden && !leavingDetail;
    show('detail', selected.row);
    $('nav-back').focus({ preventScroll: true });
    window.scrollTo(0, 0);
    $('detail-retry').hidden = true;
    $('detail-content').hidden = true;
    try {
      if (!forceReload && hasDetailFields(selected.row)) {
        renderDetail(selected.row);
      } else {
        status('detail-status', '讀取中');
        const body = { action: 'detail', token: pass.token, recordId: selected.row['紀錄ID'] };
        const { current, result } = await authorized(body, isCurrent);
        if (!current) return;
        if (!result?.ok) {
          status('detail-status', result ? result.error : NETWORK_ERROR, true);
          $('detail-retry').hidden = !!result;
          return;
        }
        if (!hasDetailFields(result.row)) throw new TypeError(FORMAT_ERROR);
        renderDetail(result.row);
        selected.row = result.row;
        setNavigation('detail', result.row);
      }
      status('detail-status', '');
    } catch {
      if (isCurrent()) {
        status('detail-status', FORMAT_ERROR, true);
        $('detail-retry').hidden = false;
      }
    }
  }

  function leaveDetail() {
    if (leavingDetail) return;
    leavingDetail = true;
    history.back();
  }

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  rememberEntry();
  $('nav-back').addEventListener('click', onBack);
  window.addEventListener('online', updateOffline);
  window.addEventListener('offline', updateOffline);
  updateOffline();
  window.addEventListener('popstate', (event) => {
    leavingDetail = false;
    if (loginBusy) return;
    if (event.state?.view === 'detail') {
      if (pass && detail) showDetail();
      else leaveDetail();
    } else if (pass && detail) {
      show('list');
      detail.button.focus({ preventScroll: true });
      window.scrollTo(0, detail.scrollY);
    }
  });

  if (!config.viewerUrl) {
    show('closed');
    if (history.state?.view === 'detail') leaveDetail();
    return;
  }
  pass = Core.loadToken(local, session);

  $('login').addEventListener('submit', login);
  $('login-retry').addEventListener('click', login);
  $('logout').addEventListener('click', () => logout());
  $('remember').addEventListener('click', () => setChecked('remember', !isChecked('remember')));
  $('ng').addEventListener('click', () => {
    setChecked('ng', !isChecked('ng'));
    startList();
  });
  $('detail-retry').addEventListener('click', () => showDetail(true));
  $('clear').addEventListener('click', () => {
    resetFilters();
    startList();
  });
  $('list-retry').addEventListener('click', () => listRetry?.());
  $('more').addEventListener('click', () => {
    if (!listBusy && nextCursor !== null) loadList(nextCursor);
  });
  for (const id of ['date', 'machine', 'category']) $(id).addEventListener('change', startList);
  $('filters').addEventListener('submit', (event) => {
    event.preventDefault();
    committedQuery = $('query').value;
    startList();
  });
  $('query').addEventListener('compositionstart', () => {
    composing = true;
    if (searchTimer !== undefined) {
      cancelSearch();
      status('list-status', '');
      setListBusy(false);
    }
  });
  $('query').addEventListener('compositionend', () => {
    composing = false;
    queueSearch();
  });
  $('query').addEventListener('blur', () => {
    composing = false;
  });
  $('query').addEventListener('input', (event) => {
    if (!composing && !event.isComposing) queueSearch();
  });

  options($('category'), CATEGORIES);
  history.scrollRestoration = 'manual';
  if (history.state?.view === 'detail') leaveDetail();
  if (pass) {
    show('list');
    startList();
  } else {
    show('login');
    if (navigator.onLine === false) {
      message('login-error', NETWORK_ERROR);
      $('login-retry').hidden = false;
    }
  }
})();
