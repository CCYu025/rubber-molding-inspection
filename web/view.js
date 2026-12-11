/* 查閱頁的登入、列表與詳細畫面。 */
(function () {
  'use strict';

  const Core = window.ViewerCore;
  const { CATEGORIES, RECORD_HEADERS } = window.InspectionLogic;
  const config = window.APP_CONFIG || {};
  const $ = (id) => document.getElementById('view-' + id);
  const NETWORK_ERROR = '連不上，請確認網路後再試';
  const FORMAT_ERROR = '資料格式不正確，請稍後再試';
  const DETAIL_FOOTER = ['紀錄ID', '用戶端時間'];
  const TIME_FIELDS = ['伺服器時間', '規格時間戳記', '用戶端時間'];
  const CARD_FIELDS = ['伺服器時間', '機台', '檢驗類別', '模號', '品名', '檢查人員'];

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (!config.viewerUrl) {
    $('closed').hidden = false;
    return;
  }

  const local = storage('localStorage');
  const session = storage('sessionStorage');
  let pass = Core.loadToken(local, session);
  let loginBusy = false;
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

  function show(screen) {
    for (const id of ['login', 'list', 'detail']) $(id).hidden = id !== screen;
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
    $('fields').replaceChildren();
    $('sync').textContent = '';
    $('count').textContent = '';
    $('stale').hidden = true;
    options($('machine'), []);
    $('query').value = '';
    committedQuery = '';
    $('password').value = '';
    $('remember').checked = false;
    $('login-retry').hidden = true;
    message('login-error', notice);
    if (history.state?.view === 'detail') leaveDetail();
    show('login');
    window.scrollTo(0, 0);
  }

  function updateThrottle() {
    const remaining = throttleUntil - Date.now();
    const throttled = remaining > 0;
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
    const remember = $('remember').checked;
    loginBusy = true;
    updateThrottle();
    $('login-retry').hidden = true;
    const result = await send({ action: 'login', password: $('password').value, remember });
    loginBusy = false;
    if (result) $('password').value = '';
    if (result?.ok) {
      Core.saveToken(local, session, result, remember);
      pass = { token: result.token, expiresAt: result.expiresAt };
      history.replaceState(null, '');
      show('list');
      resetFilters();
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
      ngOnly: $('ng').checked, q: Core.searchText(committedQuery)
    };
  }

  function resetFilters() {
    $('date').value = '7';
    $('machine').value = '';
    $('category').value = '';
    $('ng').checked = false;
    $('query').value = '';
    committedQuery = '';
    composing = false;
    startList();
  }

  function setListBusy(busy) {
    listBusy = busy;
    $('more').hidden = nextCursor === null;
    $('more').disabled = busy;
    $('more').textContent = lastPageEmpty ? '繼續找' : '載入更多';
    $('list-retry').hidden = !listRetry || busy;
    if (busy) message('list-status', '讀取中');
  }

  function cancelSearch() {
    clearTimeout(searchTimer);
    searchTimer = undefined;
  }

  function queueSearch() {
    cancelSearch();
    ++listSequence; // 等候輸入結束時，已發出的舊查詢也不得更新畫面。
    setListBusy(true);
    searchTimer = setTimeout(startList, 400);
  }

  function startList() {
    cancelSearch();
    if (!pass) return;
    const criteria = filters();
    const summary = [$('date').selectedOptions[0].textContent, criteria.machine || '全部機台'];
    if (criteria.category) summary.push(criteria.category);
    if (criteria.ngOnly) summary.push('只看 NG');
    if (criteria.q) summary.push(criteria.q);
    $('summary').textContent = summary.join('・');
    $('refresh').hidden = true;
    listBody = Core.listRequest(pass.token, criteria, null);
    return loadList(null);
  }

  function renderMeta(meta) {
    $('sync').textContent = '資料更新：' + Core.formatTime(meta.lastSync);
    $('count').textContent = `共 ${meta.count} 筆`;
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

  async function loadList(cursor, refreshed = false) {
    const sequence = ++listSequence;
    const isCurrent = () => sequence === listSequence;
    const retry = () => loadList(cursor, refreshed);
    const body = cursor === null ? listBody : { ...listBody, cursor };
    if (cursor === null) {
      nextCursor = null;
      rowCount = 0;
      lastPageEmpty = false;
      $('rows').replaceChildren();
    }
    listRetry = null;
    setListBusy(true);
    try {
      const { current, result } = await authorized(body, isCurrent);
      if (!current) return;
      if (!result?.ok) {
        message('list-status', result ? result.error : NETWORK_ERROR);
        if (!result) listRetry = retry;
        return;
      }
      if (!validListPage(result)) throw new TypeError(FORMAT_ERROR);
      if (result.reset === true && cursor !== null) return loadList(null, true);

      const cards = result.rows.map(card);
      renderMeta(result.meta);
      $('rows').append(...cards);
      rowCount += cards.length;
      nextCursor = result.nextCursor;
      lastPageEmpty = cards.length === 0;
      let status = '';
      if (lastPageEmpty && nextCursor !== null) status = '這段期間沒找到，繼續往前找';
      else if (!rowCount && nextCursor === null) status = '沒有符合條件的紀錄';
      message('list-status', status);
      if (refreshed) $('refresh').hidden = false;
    } catch {
      if (isCurrent()) {
        message('list-status', FORMAT_ERROR);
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

  function card(row) {
    const button = el('button', 'sec view-card');
    button.type = 'button';
    const summary = el('span', 'view-card-summary');
    for (const field of CARD_FIELDS) {
      const value = displayValue(field, row[field]);
      summary.append(el('span', '', field === '伺服器時間' ? value : `${field} ${value}`));
    }
    const marks = el('span', 'view-marks');
    marks.append(el('span', row['判定'] === 'NG' ? 'view-mark view-mark-ng' : 'view-mark', '判定 ' + displayValue('判定', row['判定'])));
    if (Core.outOfSpec(row).length) marks.append(el('span', 'view-mark', '超出規格'));
    button.append(summary, marks);
    button.addEventListener('click', () => {
      detail = { row, button, scrollY: window.scrollY };
      history.pushState({ view: 'detail' }, '');
      showDetail();
    });
    return button;
  }

  function renderDetail(row) {
    const fields = $('fields');
    fields.replaceChildren();
    const flags = Core.outOfSpec(row);
    const membranes = RECORD_HEADERS.filter((field) => field.startsWith('防爆膜'));
    const hasMembrane = membranes.some((field) => !Core.isBlank(row[field]));
    const headers = RECORD_HEADERS.filter((field) => !DETAIL_FOOTER.includes(field)).concat(DETAIL_FOOTER);
    for (const field of headers) {
      if (!hasMembrane && membranes.includes(field)) continue;
      const item = el('div', DETAIL_FOOTER.includes(field) ? 'view-field view-field-foot' : 'view-field');
      const value = el('dd', '', displayValue(field, row[field]));
      if (flags.includes(field)) value.append(el('span', 'view-mark', '超出規格'));
      item.append(el('dt', '', field), value);
      fields.append(item);
    }
    fields.hidden = false;
  }

  async function showDetail(forceReload = false) {
    if (!hasCurrentPass()) return;
    const selected = detail;
    const sequence = ++detailSequence;
    const isCurrent = () => detail === selected && sequence === detailSequence && !$('detail').hidden && !leavingDetail;
    show('detail');
    $('back').disabled = false;
    $('back').focus({ preventScroll: true });
    window.scrollTo(0, 0);
    $('detail-retry').hidden = true;
    $('fields').hidden = true;
    try {
      if (!forceReload && hasDetailFields(selected.row)) {
        renderDetail(selected.row);
      } else {
        message('detail-status', '讀取中');
        const body = { action: 'detail', token: pass.token, recordId: selected.row['紀錄ID'] };
        const { current, result } = await authorized(body, isCurrent);
        if (!current) return;
        if (!result?.ok) {
          message('detail-status', result ? result.error : NETWORK_ERROR);
          $('detail-retry').hidden = !!result;
          return;
        }
        if (!hasDetailFields(result.row)) throw new TypeError(FORMAT_ERROR);
        renderDetail(result.row);
        selected.row = result.row;
      }
      message('detail-status', '');
    } catch {
      if (isCurrent()) {
        message('detail-status', FORMAT_ERROR);
        $('detail-retry').hidden = false;
      }
    }
  }

  function leaveDetail() {
    if (leavingDetail) return;
    leavingDetail = true;
    $('back').disabled = true;
    history.back();
  }

  window.addEventListener('popstate', (event) => {
    leavingDetail = false;
    if (event.state?.view === 'detail') {
      if (pass && detail) showDetail();
      else leaveDetail();
    } else if (pass && detail) {
      show('list');
      detail.button.focus({ preventScroll: true });
      window.scrollTo(0, detail.scrollY);
    }
  });

  $('login').addEventListener('submit', login);
  $('login-retry').addEventListener('click', login);
  $('logout').addEventListener('click', () => logout());
  $('back').addEventListener('click', leaveDetail);
  $('detail-retry').addEventListener('click', () => showDetail(true));
  $('clear').addEventListener('click', resetFilters);
  $('list-retry').addEventListener('click', () => listRetry?.());
  $('more').addEventListener('click', () => {
    if (!listBusy && nextCursor !== null) loadList(nextCursor);
  });
  for (const id of ['date', 'machine', 'category', 'ng']) $(id).addEventListener('change', startList);
  $('filters').addEventListener('submit', (event) => {
    event.preventDefault();
    committedQuery = $('query').value;
    startList();
  });
  $('query').addEventListener('compositionstart', () => {
    composing = true;
    if (searchTimer !== undefined) {
      cancelSearch();
      message('list-status', '');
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
