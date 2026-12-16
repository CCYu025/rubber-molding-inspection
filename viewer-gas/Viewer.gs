// 4.1 副本查閱後端。只有驗過標記的副本可以進入資料與管理流程。
const VIEWER_SETTINGS = '查閱設定';
const VIEWER_STATE = 'viewer.credentials';
const VIEWER_KEY = 'viewer.signing';
const VIEWER_FAILURES = 'viewer.failures';
const VIEWER_KEY_TTL = 600;
const VIEWER_FAILURE_TTL = 21600;
const VIEWER_LOCK_MS = 1000;
const VIEWER_BUSY = '系統忙碌，請稍後再試';
const VIEWER_COPY_REQUIRED = '這個專案必須綁在紀錄副本';
const VIEWER_QUERY_ERROR = '查詢條件不正確';
const VIEWER_WRONG_PASSWORD = '密碼不對，請再試一次';
const VIEWER_NO_PASSWORD = '管理者尚未設定查閱密碼';
const VIEWER_HASH_ALGORITHM = 'PBKDF2-HMAC-SHA256';
var VIEWER_HASH_ITERATIONS = 600;

function viewerCopy_() {
  // Web App 執行若沒有容器情境，一律拒絕。選單與觸發器可取得綁定試算表。
  const sheet = SpreadsheetApp.getActiveSpreadsheet();
  const marker = sheet && sheet.getSheetByName('_副本標記');
  if (!marker || marker.getRange(1, 1).getValues()[0][0] !== 'RUBBER_INSPECTION_COPY_V1') return null;
  return { sheet, marker };
}

function viewerReply_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function viewerFail_(error, extra = {}) {
  return { ok: false, error, ...extra };
}

function doGet() {
  return viewerReply_(viewerFail_('請用查閱網頁開啟'));
}

function doPost(event) {
  try {
    const copy = viewerCopy_();
    if (!copy) return viewerReply_(viewerFail_(VIEWER_COPY_REQUIRED));
    const post = event && event.postData;
    const query = event && event.parameter;
    if (!post || typeof post.type !== 'string' || !/^text\/plain(?:\s*;|$)/i.test(post.type) ||
        typeof post.contents !== 'string' ||
        (query && ['password', 'token'].some(name => Object.prototype.hasOwnProperty.call(query, name)))) {
      return viewerReply_(viewerFail_('請使用純文字 JSON 內文'));
    }
    let input;
    try {
      input = JSON.parse(post.contents);
    } catch {
      return viewerReply_(viewerFail_('請使用純文字 JSON 內文'));
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return viewerReply_(viewerFail_('請使用純文字 JSON 內文'));
    }
    if (input.action === 'login') {
      const startedAt = Date.now();
      const result = viewerLogin_(copy, input);
      const loginMs = Date.now() - startedAt;
      let listMs = 0;
      if (result.ok && viewerFirstPage_(input.list)) {
        const listStartedAt = Date.now();
        let authorized;
        try {
          authorized = viewerAuthorized_(result.token);
        } catch { /* 無法驗證通行證時省略附帶清單。 */ }
        if (authorized) {
          try {
            const { filter, limit } = input.list;
            const page = viewerList_(copy, { filter, limit });
            result.list = page.ok ? page : viewerFail_(page.error);
          } catch {
            result.list = viewerFail_(VIEWER_BUSY);
          }
        }
        listMs = Date.now() - listStartedAt;
      }
      console.log(`login ${loginMs} ${listMs}`);
      return viewerReply_(result);
    }
    if (!['meta', 'list', 'detail'].includes(input.action)) {
      return viewerReply_(viewerFail_('不支援的查閱操作'));
    }
    if (!viewerAuthorized_(input.token)) {
      return viewerReply_(viewerFail_('請重新輸入查閱密碼', { code: 'AUTH' }));
    }
    const readStartedAt = Date.now();
    let result;
    try {
      if (input.action === 'meta') {
        const meta = viewerMeta_(copy);
        viewerRefreshDataStatus_(copy);
        result = { ok: true, ...meta };
      } else {
        result = input.action === 'list' ? viewerList_(copy, input) : viewerDetail_(copy, input.recordId);
      }
    } finally {
      console.log(`${input.action} ${Date.now() - readStartedAt}`);
    }
    return viewerReply_(result);
  } catch {
    return viewerReply_(viewerFail_(VIEWER_BUSY));
  }
}

function viewerFirstPage_(input) {
  return input && typeof input === 'object' && !Array.isArray(input) &&
    Object.keys(input).length === 2 &&
    input.filter && typeof input.filter === 'object' && !Array.isArray(input.filter) &&
    Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 100;
}

function viewerAuthorized_(token) {
  const signing = typeof token === 'string' && viewerSigning_();
  return signing && ViewerLogic.verifyToken(token, signing.key, signing.gen, Date.now(), viewerCodec_());
}

function viewerLocked_(whenBusy, work) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(VIEWER_LOCK_MS)) return whenBusy;
  try {
    return work();
  } finally {
    lock.releaseLock();
  }
}

function viewerCredentials_() {
  const value = PropertiesService.getScriptProperties().getProperty(VIEWER_STATE);
  return value === null ? null : JSON.parse(value);
}

function viewerCacheSigning_(cache, credentials) {
  const signing = { key: credentials.key, gen: credentials.gen };
  cache.put(VIEWER_KEY, JSON.stringify(signing), VIEWER_KEY_TTL);
  return signing;
}

function viewerSigning_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get(VIEWER_KEY);
  if (cached !== null) return JSON.parse(cached);
  return viewerLocked_(null, () => {
    const latest = cache.get(VIEWER_KEY);
    if (latest !== null) return JSON.parse(latest);
    const credentials = viewerCredentials_();
    return credentials && viewerCacheSigning_(cache, credentials);
  });
}

function viewerFailures_(cache, now) {
  const raw = cache.get(VIEWER_FAILURES);
  const state = raw === null ? { times: [], writtenAt: null } : JSON.parse(raw);
  state.times = ViewerLogic.recentFailures(state.times, now);
  return state;
}

function viewerThrottled_(retryAfterSec) {
  return viewerFail_('嘗試太多次，請 1 分鐘後再試', { retryAfterSec });
}

function viewerLogin_(copy, input) {
  return viewerLocked_(viewerThrottled_(1), () => {
    const cache = CacheService.getScriptCache();
    const now = Date.now();
    const failures = viewerFailures_(cache, now);
    const retry = ViewerLogic.retryAfter(failures.times, now);
    if (retry) return viewerThrottled_(retry);
    const credentials = viewerCredentials_();
    if (!credentials) return viewerFail_(VIEWER_NO_PASSWORD);

    const password = ViewerLogic.normalizePassword(input.password);
    if (password && password.length <= 1024 &&
        ViewerLogic.equalsFixed(credentials.hash, viewerHash_(password, credentials))) {
      if (cache.get(VIEWER_KEY) === null) viewerCacheSigning_(cache, credentials);
      return {
        ok: true,
        ...ViewerLogic.issueToken(credentials.key, credentials.gen, Date.now(), input.remember, viewerCodec_()),
      };
    }
    viewerRecordFailure_(copy, cache, failures, Date.now());
    return viewerFail_(VIEWER_WRONG_PASSWORD);
  });
}

function viewerRecordFailure_(copy, cache, failures, now) {
  const sheet = copy.sheet.getSheetByName(VIEWER_SETTINGS);
  const write = sheet && (failures.writtenAt === null || now - failures.writtenAt >= 60000);
  failures.times.push(now);
  if (write) failures.writtenAt = now;
  cache.put(VIEWER_FAILURES, JSON.stringify(failures), VIEWER_FAILURE_TTL);
  if (write) {
    sheet.getRange(3, 2).setValue(failures.times.length);
    SpreadsheetApp.flush();
  }
}

function viewerEncode_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, '');
}

function viewerBytes_(value) {
  return Utilities.base64DecodeWebSafe(value + '='.repeat((4 - value.length % 4) % 4));
}

function viewerCodec_() {
  return {
    encode: text => viewerEncode_(Utilities.newBlob(text).getBytes()),
    decode: encoded => Utilities.newBlob(viewerBytes_(encoded)).getDataAsString('UTF-8'),
    sign: (encoded, key) => viewerEncode_(Utilities.computeHmacSha256Signature(
      Utilities.newBlob(encoded).getBytes(), viewerBytes_(key))),
  };
}

function viewerRandomBytes_() {
  const seed = [Utilities.getUuid(), Utilities.getUuid(), Utilities.getUuid(), Utilities.getUuid()].join(':');
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, seed, Utilities.Charset.UTF_8);
}

function viewerRandomPassword_() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ' + 'abcdefghijkmnopqrstuvwxyz' + '23456789';
  let password;
  do {
    password = '';
    while (password.length < 10) {
      for (const byte of viewerRandomBytes_()) {
        const candidate = byte & 255;
        if (candidate >= alphabet.length) continue;
        password += alphabet[candidate];
        if (password.length === 10) break;
      }
    }
  } while (!ViewerLogic.isStrong(password));
  return password;
}

function viewerHash_(password, { algorithm, iterations, salt }) {
  if (algorithm !== VIEWER_HASH_ALGORITHM || !Number.isSafeInteger(iterations) || iterations < 2) {
    throw new Error('密碼雜湊格式不正確');
  }
  // PBKDF2 的第一個區塊為 32 bytes，U1 包含鹽與大端序區塊編號。
  const key = Utilities.newBlob(password).getBytes();
  const block = viewerBytes_(salt).concat([0, 0, 0, 1]);
  let digest = Utilities.computeHmacSha256Signature(block, key);
  const hash = digest.slice();
  for (let round = 1; round < iterations; round++) {
    digest = Utilities.computeHmacSha256Signature(digest, key);
    for (let i = 0; i < hash.length; i++) hash[i] ^= digest[i];
  }
  return viewerEncode_(hash);
}

function viewerRotate_(credentials) {
  const next = { ...credentials, key: viewerEncode_(viewerRandomBytes_()), gen: (credentials.gen || 0) + 1 };
  // 快取未命中時也在同一把鎖內讀屬性，避免換密碼途中重新填入舊金鑰。
  const cache = CacheService.getScriptCache();
  cache.remove(VIEWER_KEY);
  PropertiesService.getScriptProperties().setProperty(VIEWER_STATE, JSON.stringify(next));
  return next;
}

function viewerMarkerData_(marker) {
  const values = marker.getRange(2, 2, 4, 1).getValues();
  const count = values[1][0];
  const lastCheck = ViewerLogic.isoTime(values[3][0]);
  return {
    lastSync: ViewerLogic.isoTime(values[0][0]),
    lastCheck,
    count: Number.isSafeInteger(count) && count >= 0 ? count : 0,
    stale: ViewerLogic.isStale(lastCheck, Date.now()),
  };
}

function viewerMeta_(copy) {
  const sheet = copy.sheet.getSheetByName('機台清單');
  const last = sheet ? sheet.getLastRow() : 0;
  const rows = last > 1 ? sheet.getRange(2, 1, last - 1, 1).getValues() : [];
  const machines = [...new Set(rows.map(row => ViewerLogic.machineName(row[0])).filter(Boolean))];
  return { ...viewerMarkerData_(copy.marker), machines };
}

function viewerRecords_(copy) {
  const sheet = copy.sheet.getSheetByName('檢查紀錄');
  const last = sheet ? sheet.getLastRow() : 0;
  const width = ViewerLogic.HEADERS.length;
  if (last && !sheet.getRange(1, 1, 1, width).getValues()[0].every((name, i) => name === ViewerLogic.HEADERS[i])) {
    throw new Error('副本的紀錄欄位不相符');
  }
  return { sheet, last, width };
}

function viewerList_(copy, input) {
  const filter = ViewerLogic.parseFilter(input.filter);
  if (!filter) return viewerFail_(VIEWER_QUERY_ERROR);
  const limit = Number.isInteger(input.limit) && input.limit >= 1 && input.limit <= 100 ? input.limit : 30;
  const { sheet, last, width } = viewerRecords_(copy);
  let start = last;
  let reset = false;
  let anchor;
  if (input.cursor !== undefined && input.cursor !== null) {
    const cursor = ViewerLogic.parseCursor(input.cursor, last);
    if (cursor === null) return viewerFail_(VIEWER_QUERY_ERROR);
    const idCol = ViewerLogic.COL['紀錄ID'] + 1;
    if (cursor.anchor > last || ViewerLogic.recordId(sheet.getRange(cursor.anchor, idCol).getValues()[0][0]) !== cursor.id) {
      reset = true;
    } else {
      start = cursor.next;
      anchor = { row: cursor.anchor, id: cursor.id };
    }
  }
  const page = ViewerLogic.scanPage((first, size) => sheet.getRange(first, 1, size, width).getValues(),
    start, filter, limit, anchor);
  return { ok: true, ...page, meta: viewerMeta_(copy), ...(reset ? { reset: true } : {}) };
}

function viewerDetail_(copy, id) {
  const notFound = viewerFail_('找不到這筆紀錄');
  if (typeof id !== 'string' || !id.trim() || id.length > 256) return notFound;
  const { sheet, last, width } = viewerRecords_(copy);
  if (last < 2) return notFound;
  const col = ViewerLogic.COL['紀錄ID'] + 1;
  const found = sheet.getRange(2, col, last - 1, 1).createTextFinder(id)
    .matchEntireCell(true).matchCase(true).useRegularExpression(false).findNext();
  if (!found) return notFound;
  const row = sheet.getRange(found.getRow(), 1, 1, width).getValues()[0];
  return String(row[col - 1]) === id ? { ok: true, row: ViewerLogic.rowObject(row) } : notFound;
}

function viewerLocalTime_(time) {
  return Utilities.formatDate(new Date(time), 'Asia/Taipei', 'yyyy-MM-dd HH:mm');
}

function viewerDataStatus_(meta) {
  const checked = meta.lastCheck === null ? '尚未檢查' : viewerLocalTime_(meta.lastCheck);
  return checked + '，' + meta.count + ' 筆';
}

function viewerRefreshDataStatus_(copy) {
  viewerLocked_(null, () => {
    const sheet = copy.sheet.getSheetByName(VIEWER_SETTINGS);
    if (!sheet) return;
    const value = viewerDataStatus_(viewerMarkerData_(copy.marker));
    const cell = sheet.getRange(4, 2);
    if (cell.getValues()[0][0] !== value) {
      cell.setValue(value);
      SpreadsheetApp.flush();
    }
  });
}

// 由驗過標記的選單、在持有指令碼鎖時呼叫。
function setupViewerSheet(copy, credentials) {
  const sheet = copy.sheet.getSheetByName(VIEWER_SETTINGS) || copy.sheet.insertSheet(VIEWER_SETTINGS);
  const state = credentials ? '已設定（' + viewerLocalTime_(credentials.setAt) + '），所有裝置需重新輸入' : '尚未設定';
  const strength = credentials ? (credentials.weak ? '目前密碼太弱，請盡快更換' : '符合規則') : '';
  sheet.getRange(1, 1, 2, 2).setValues([['狀態', state], ['密碼強度', strength]]);
  sheet.getRange(2, 2).setFontColor(credentials && credentials.weak ? '#ff0000' : '#000000');
  sheet.getRange(3, 1).setValue('近 24 小時輸入錯誤');
  const cache = CacheService.getScriptCache();
  const now = Date.now();
  const failures = viewerFailures_(cache, now);
  const countCell = sheet.getRange(3, 2);
  if (failures.writtenAt === null || now - failures.writtenAt >= 60000) {
    if (countCell.getValues()[0][0] !== failures.times.length) {
      failures.writtenAt = now;
      cache.put(VIEWER_FAILURES, JSON.stringify(failures), VIEWER_FAILURE_TTL);
      countCell.setValue(failures.times.length);
    }
  }
  sheet.getRange(4, 1, 1, 2).setValues([['資料更新', viewerDataStatus_(viewerMarkerData_(copy.marker))]]);
  sheet.getRange(6, 1).setValue('換密碼請用上方選單『查閱設定』。這個分頁看不到密碼。');
  SpreadsheetApp.flush();
}

function onOpen() {
  try {
    const copy = viewerCopy_();
    if (!copy) return;
    SpreadsheetApp.getUi().createMenu(VIEWER_SETTINGS)
      .addItem('設定查閱密碼', 'setViewerPassword')
      .addItem('產生隨機密碼', 'generateViewerPassword')
      .addItem('讓所有裝置登出', 'logoutViewerDevices')
      .addItem('更新狀態', 'updateViewerStatus')
      .addToUi();
    viewerRefreshDataStatus_(copy);
  } catch {
    // 簡單觸發器沒有可安全回傳的輸出。
  }
}

function viewerMenu_(work) {
  const copy = viewerCopy_();
  const ui = SpreadsheetApp.getUi();
  if (!copy) return ui.alert(VIEWER_COPY_REQUIRED);
  try {
    work(copy, ui);
  } catch {
    ui.alert(VIEWER_BUSY);
  }
}

function viewerSavePassword_(ui, password, weak, successMessage) {
  // 對話框會暫停指令碼並使鎖失效，所以在對話框關閉後重新驗證並取鎖。
  const copy = viewerCopy_();
  if (!copy) return ui.alert(VIEWER_COPY_REQUIRED);
  const message = viewerLocked_(VIEWER_BUSY, () => {
    const settings = { algorithm: VIEWER_HASH_ALGORITHM, iterations: VIEWER_HASH_ITERATIONS,
      salt: viewerEncode_(viewerRandomBytes_()), weak };
    settings.hash = viewerHash_(password, settings);
    const current = viewerCredentials_();
    const next = viewerRotate_({ ...settings, gen: current ? current.gen : 0, setAt: Date.now() });
    try {
      setupViewerSheet(copy, next);
    } catch {
      // 密碼已更換，即使分頁更新失敗也要向管理者顯示隨機密碼。
      return successMessage + '\n查閱設定分頁更新失敗，請用「更新狀態」重試。';
    }
    return successMessage;
  });
  ui.alert(message);
}

function setViewerPassword() {
  viewerMenu_((_copy, ui) => {
    const first = ui.prompt('設定查閱密碼', '請輸入查閱密碼。輸入文字不會遮罩。', ui.ButtonSet.OK_CANCEL);
    if (first.getSelectedButton() !== ui.Button.OK) return;
    const second = ui.prompt('設定查閱密碼', '請再輸入一次查閱密碼。', ui.ButtonSet.OK_CANCEL);
    if (second.getSelectedButton() !== ui.Button.OK) return;
    const password = ViewerLogic.normalizePassword(first.getResponseText());
    if (password !== ViewerLogic.normalizePassword(second.getResponseText())) return ui.alert('兩次輸入的密碼不一致');
    if (!password.trim() || password.length > 1024) return ui.alert('密碼須含非空白字元，且最多 1024 字');
    const weak = !ViewerLogic.isStrong(password);
    if (weak && ui.alert('這組密碼太弱', '選擇「是」仍要使用，選擇「否」取消。', ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
    viewerSavePassword_(ui, password, weak, '已設定查閱密碼，所有裝置需重新輸入');
  });
}

function generateViewerPassword() {
  viewerMenu_((_copy, ui) => {
    const confirm = ui.alert('產生隨機密碼', '將產生新的查閱密碼並取代目前密碼，所有裝置需重新輸入，確定？', ui.ButtonSet.YES_NO);
    if (confirm !== ui.Button.YES) return;
    const password = viewerRandomPassword_();
    viewerSavePassword_(ui, password, false, '新的查閱密碼\n' + password + '\n請立即抄下，關閉後無法再看到');
  });
}

function logoutViewerDevices() {
  viewerMenu_((copy, ui) => {
    const message = viewerLocked_(VIEWER_BUSY, () => {
      const current = viewerCredentials_();
      const next = current && viewerRotate_(current);
      setupViewerSheet(copy, next);
      return current ? '所有裝置已登出，需重新輸入查閱密碼' : VIEWER_NO_PASSWORD;
    });
    ui.alert(message);
  });
}

function updateViewerStatus() {
  viewerMenu_((copy, ui) => {
    const updated = viewerLocked_(false, () => {
      setupViewerSheet(copy, viewerCredentials_());
      return true;
    });
    ui.alert(updated ? '查閱狀態已更新' : VIEWER_BUSY);
  });
}
