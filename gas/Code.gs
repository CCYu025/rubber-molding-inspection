/**
 * 橡膠成型檢查紀錄表：Apps Script Web App 後端。
 * 綁定在「紀錄 Sheet」。邏輯來自 Logic.gs（InspectionLogic）。
 *
 * 品名規格預設放在同一份試算表的「品名規格」分頁（Google 表單「新增品名與規格」的回覆目的地）。
 *
 * Script Properties：
 *   SPEC_SHEET_ID    選填；有值才改讀另一份試算表（過渡期相容）。沒值就讀綁定的這份試算表
 *   SPEC_SHEET_NAME  選填；規格分頁名稱，預設「品名規格」
 *   FORM_URL         選填；不再使用（2.2 期起前端不連 Google 表單），後端仍照舊回傳
 *
 * 「品名規格」分頁欄位：時間戳記、品名、下限、上限、登錄人員、狀態（第 5、6 欄由本系統寫入；表單寫入的列留空）。
 * 狀態空白＝使用中；「停用」＝停用（停用列要帶入停用前的上下限）。不刪列、不改舊列：修改、停用、重新啟用都是追加新列。
 */

var SHEET_RECORDS = '檢查紀錄';
var SHEET_MACHINES = '機台清單';
var SHEET_PEOPLE = '人員';
var DEFAULT_SPEC_SHEET_NAME = '品名規格';
var RECENT_PRODUCTS_MAX = 3; // init.recentProducts 最多幾筆
var RECENT_SCAN_ROWS = 300; // 最近紀錄只讀「檢查紀錄」最後這麼多列
var LOCK_WAIT_MS = 10000;
var SHEET_SPEC_REQUESTS = '_specRequests'; // 隱藏分頁：addSpec 的 requestId 去重，第一次使用時自動建立
var SPEC_TEXT_COLUMNS = ['B', 'E', 'F']; // 「品名規格」的文字欄：品名、登錄人員、狀態
var SPEC_COLUMNS = 6;
var SPEC_STATUS_COL = 6;
var SPEC_STATUS_HEADER = '狀態';
var HEADER_MISMATCH_ERROR = '試算表欄位版本不符，請通知管理者';

// 「檢查紀錄」的文字欄（1 起算）：紀錄ID、機台、檢查人員、檢驗類別、模號、品名、外觀檢查、判定、異常內容、改善處置措施、用戶端時間。
// 由標題名稱推導（Logic.gs 的載入順序不保證在本檔之前，所以用函式而不是頂層變數）。
function textColumns_() {
  return InspectionLogic.textColumns();
}

// 讀「檢查紀錄」第 1 列的前 width 欄（不足補空字串）。第 width 欄以後的內容一律忽略（管理者可能在右側自加備註欄）。
function readRecordHeaders_(sheet, width) {
  var cols = Math.min(width, sheet.getMaxColumns());
  var row = cols > 0 ? sheet.getRange(1, 1, 1, cols).getValues()[0] : [];
  var out = [];
  for (var i = 0; i < width; i++) {
    var v = row[i];
    out.push(v === null || v === undefined ? '' : String(v));
  }
  return out;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function fail_(message) {
  return jsonOut_({ ok: false, error: message });
}

function prop_(key, fallback) {
  var v = PropertiesService.getScriptProperties().getProperty(key);
  return (v === null || v === undefined || v === '') ? fallback : v;
}

function dataRows_(sheet) {
  var values = sheet.getDataRange().getValues();
  return values.slice(1);
}

function readMachines_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_MACHINES);
  if (!sheet) throw new Error('找不到「機台清單」分頁，請先執行 setupSheets');
  var set = new Set();
  dataRows_(sheet).forEach(function (r) {
    var m = InspectionLogic.normalizeMachine(String(r[0] === null || r[0] === undefined ? '' : r[0]));
    if (m !== null) set.add(m);
  });
  return set;
}

function readInspectors_() {
  return readPeople_(true);
}

// 「人員」分頁的全部人員（不論啟用與否）。只用於佇列補送的驗證，init 仍只回傳啟用的人員。
function readAllInspectors_() {
  return readPeople_(false);
}

function readPeople_(activeOnly) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PEOPLE);
  if (!sheet) throw new Error('找不到「人員」分頁，請先執行 setupSheets');
  var set = new Set();
  dataRows_(sheet).forEach(function (r) {
    var name = String(r[0] === null || r[0] === undefined ? '' : r[0]).trim();
    if (name === '') return;
    if (!activeOnly || InspectionLogic.normalizeText(String(r[1] === null || r[1] === undefined ? '' : r[1])) === 'Y') {
      set.add(name);
    }
  });
  return set;
}

function specSheet_() {
  var id = prop_('SPEC_SHEET_ID', '');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  var name = prop_('SPEC_SHEET_NAME', DEFAULT_SPEC_SHEET_NAME);
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('找不到規格分頁「' + name + '」');
  return sheet;
}

function readSpecs_() {
  return InspectionLogic.latestSpecs(dataRows_(specSheet_()));
}

// 讀「檢查紀錄」最後 RECENT_SCAN_ROWS 列。分頁不存在或沒有資料列回 []；讀取失敗會丟例外（由呼叫端接住）。
function readRecentRows_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECORDS);
  if (!sheet) return [];
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var first = Math.max(2, last - RECENT_SCAN_ROWS + 1);
  return sheet.getRange(first, 1, last - first + 1, InspectionLogic.RECORD_HEADERS.length).getValues();
}

// 最近 5 分鐘內的紀錄提醒（recent），以及這台機台最近用過的品名（recentProducts，2.3 期）。
// 同一批資料；任何失敗都回空陣列，不影響 init。
function readRecentInfo_(machine) {
  var out = { recent: [], recentProducts: [] };
  var rows;
  try {
    rows = readRecentRows_();
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
    return out;
  }
  try {
    out.recent = InspectionLogic.findRecent(rows, machine, Date.now(), InspectionLogic.RECENT_MINUTES);
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
  }
  try {
    out.recentProducts = InspectionLogic.recentProducts(rows, machine, RECENT_PRODUCTS_MAX);
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
  }
  return out;
}

function setupSheets() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  function ensure(name, headers, freeze) {
    var sheet = ss.getSheetByName(name);
    if (sheet) return sheet; // 已存在的分頁不動內容
    sheet = ss.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    if (freeze) sheet.setFrozenRows(1);
    return sheet;
  }
  var records = ensure(SHEET_RECORDS, InspectionLogic.RECORD_HEADERS, true);
  // 既有但完全空白的紀錄分頁：補標題列並凍結（已有任何資料則不動）
  if (records.getLastRow() === 0) {
    records.getRange(1, 1, 1, InspectionLogic.RECORD_HEADERS.length).setValues([InspectionLogic.RECORD_HEADERS]);
    records.setFrozenRows(1);
  }
  // 文字欄整欄設為純文字，避免 001、1E5、1-2、TRUE 被自動轉型。只設格式，不動資料。
  // 標題不是新版時（例如尚未執行 migrateRecords32 的舊版試算表）不動格式，以免設錯欄。
  if (InspectionLogic.sameHeaders(readRecordHeaders_(records, InspectionLogic.RECORD_HEADERS.length), InspectionLogic.RECORD_HEADERS)) {
    textColumns_().forEach(function (c) {
      records.getRange(1, c, records.getMaxRows(), 1).setNumberFormat('@');
    });
  }
  var machinesSheet = ensure(SHEET_MACHINES, ['機台號碼', '區域'], false);
  // 機台號碼整欄純文字，避免 001、1E5 被轉型。只設格式，不動資料。
  machinesSheet.getRange(1, 1, machinesSheet.getMaxRows(), 1).setNumberFormat('@');
  ensure(SHEET_PEOPLE, ['姓名', '啟用'], false);
  // 3.4 期：已存在的「品名規格」分頁，F1 空白就補「狀態」標題（失敗不影響其他設定）
  var specSheet = ss.getSheetByName(prop_('SPEC_SHEET_NAME', DEFAULT_SPEC_SHEET_NAME));
  if (specSheet) ensureSpecStatusHeader_(specSheet);
}

// 「品名規格」第 1 列有標題（A1 非空）而 F1 空白時，寫入「狀態」。
// 分頁可能是 Google 表單的回覆目的地或套用了「表格」物件，寫在範圍外可能失敗，所以任何錯誤都只記錄、不中斷。
function ensureSpecStatusHeader_(sheet) {
  try {
    if (sheet.getLastRow() < 1) return;
    if (sheet.getMaxColumns() < SPEC_STATUS_COL) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), SPEC_STATUS_COL - sheet.getMaxColumns());
    }
    var head = sheet.getRange(1, 1, 1, SPEC_STATUS_COL).getValues()[0];
    var isBlank = function (v) { return v === '' || v === null || v === undefined; };
    if (!isBlank(head[0]) && isBlank(head[SPEC_STATUS_COL - 1])) {
      sheet.getRange(1, SPEC_STATUS_COL, 1, 1).setValues([[SPEC_STATUS_HEADER]]);
    }
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
  }
}

/**
 * 3.2 期欄位搬移：給管理者在 Apps Script 編輯器手動執行一次（部署新版後端後立刻執行），可重複執行。
 * 舊版 18 欄：在「下模溫度」後插入 2 欄、「產品厚度」後插入 1 欄，並把第 1 列改成新標題。
 * 舊資料隨插入自然位移，不改寫任何資料列。已是新版則不動；其他標題丟出錯誤，不改任何東西。
 */
function migrateRecords32() {
  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECORDS);
    if (!sheet) throw new Error('找不到「檢查紀錄」分頁');
    var headers = readRecordHeaders_(sheet, InspectionLogic.RECORD_HEADERS.length);
    if (InspectionLogic.sameHeaders(headers, InspectionLogic.RECORD_HEADERS)) {
      console.log('已是新版，不需搬移');
      return { ok: true, migrated: false, message: '已是新版' };
    }
    // 舊版只比對前 18 欄；第 19 欄以後（含使用者自加的備註）隨插入位移，不判斷
    if (!InspectionLogic.sameHeaders(headers.slice(0, InspectionLogic.LEGACY_RECORD_HEADERS_32.length), InspectionLogic.LEGACY_RECORD_HEADERS_32)) {
      throw new Error('「檢查紀錄」第 1 列標題不是預期的舊版或新版，未做任何修改');
    }
    var lowerCol = InspectionLogic.LEGACY_RECORD_HEADERS_32.indexOf('下模溫度') + 1;
    sheet.insertColumnsAfter(lowerCol, 2); // 下模溫度2、下模溫度3
    var thickCol = lowerCol + 2 + 1; // 舊「產品厚度」位移後的欄號
    sheet.insertColumnsAfter(thickCol, 1); // 厚度最大值
    sheet.getRange(1, 1, 1, InspectionLogic.RECORD_HEADERS.length).setValues([InspectionLogic.RECORD_HEADERS]);
    textColumns_().forEach(function (c) {
      sheet.getRange(1, c, sheet.getMaxRows(), 1).setNumberFormat('@');
    });
    SpreadsheetApp.flush();
    console.log('搬移完成：已改為新版 ' + InspectionLogic.RECORD_HEADERS.length + ' 欄');
    return { ok: true, migrated: true, message: '搬移完成' };
  } finally {
    try { lock.releaseLock(); } catch (relErr) { /* ignore */ }
  }
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (p.action === 'specList') {
      // 3.4 期：品名規格管理畫面用，完整清單（含停用）與變更紀錄
      return jsonOut_({ ok: true, specs: InspectionLogic.specCatalog(dataRows_(specSheet_())) });
    }
    if (p.action !== 'init') return fail_('未知的操作');
    var machine = InspectionLogic.normalizeMachine(p.m);
    if (machine === null || !readMachines_().has(machine)) {
      return fail_('機台號碼無效或不在機台清單');
    }
    var inspectors = Array.from(readInspectors_());
    var recentInfo = readRecentInfo_(machine);
    var specResult = readSpecs_();
    var specs = specResult.specs;
    // 停用的品名不出現在填表的品名清單與「最近用過」
    var list = Object.keys(specs).map(function (k) { return specs[k]; }).filter(function (s) { return s.disabled !== true; });
    var recentProducts = recentInfo.recentProducts.filter(function (r) {
      var sp = specs[InspectionLogic.normalizeText(String(r && r.product))];
      return !(sp && sp.disabled === true);
    });
    return jsonOut_({
      ok: true,
      machine: machine,
      inspectors: inspectors,
      specs: list,
      skipped: specResult.skipped,
      formUrl: prop_('FORM_URL', ''),
      recent: recentInfo.recent,
      recentProducts: recentProducts
    });
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
    return fail_('伺服器錯誤，請稍後再試');
  }
}

// requestId 已處理過就回該筆的品名（正規化前的原文），否則回 null
function findSpecRequest_(reqSheet, requestId) {
  var rid = typeof requestId === 'string' ? requestId.toLowerCase() : '';
  if (!reqSheet || rid === '') return null;
  var last = reqSheet.getLastRow();
  if (last <= 1) return null;
  var rows = reqSheet.getRange(2, 1, last - 1, 3).getValues();
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i][0]).toLowerCase() === rid) return String(rows[i][2]);
  }
  return null;
}

// 追加一列到「品名規格」。不用 appendRow：先設純文字格式再 setValues
function appendSpecRow_(sheet, rowValues) {
  var row = sheet.getLastRow() + 1;
  if (sheet.getMaxColumns() < SPEC_COLUMNS) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), SPEC_COLUMNS - sheet.getMaxColumns());
  }
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), row - sheet.getMaxRows());
  ensureSpecStatusHeader_(sheet);
  sheet.getRangeList(SPEC_TEXT_COLUMNS.map(function (c) { return c + row; })).setNumberFormat('@');
  sheet.getRange(row, 1, 1, SPEC_COLUMNS).setValues([rowValues]);
}

// 記錄 requestId（去重用）。reqSheet 為 null 時建立隱藏分頁
function logSpecRequest_(ss, reqSheet, requestId, serverTime, product) {
  if (!reqSheet) {
    reqSheet = ss.insertSheet(SHEET_SPEC_REQUESTS);
    reqSheet.getRange(1, 1, 1, 3).setValues([['requestId', '伺服器時間', '品名']]);
    reqSheet.hideSheet();
  }
  var rrow = reqSheet.getLastRow() + 1;
  if (rrow > reqSheet.getMaxRows()) reqSheet.insertRowsAfter(reqSheet.getMaxRows(), rrow - reqSheet.getMaxRows());
  reqSheet.getRangeList(['A' + rrow, 'C' + rrow]).setNumberFormat('@');
  reqSheet.getRange(rrow, 1, 1, 3).setValues([[requestId, serverTime, product]]);
}

// 在 doPost 的鎖內執行。已存在的 requestId 回 duplicate，不重寫（先去重再驗證，重送不會被誤判為「品名已存在」）。
function addSpec_(body) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var reqSheet = ss.getSheetByName(SHEET_SPEC_REQUESTS);
  var specsNow = readSpecs_().specs; // 鎖內重讀（含停用的品名）
  var dup = findSpecRequest_(reqSheet, body.requestId);
  if (dup !== null) {
    return jsonOut_({ ok: true, duplicate: true, spec: specsNow[InspectionLogic.normalizeText(dup)] || null });
  }
  var result = InspectionLogic.validateSpecAdd(body, { inspectors: readInspectors_(), specs: specsNow });
  if (!result.ok) {
    var msg = result.errors.map(function (x) { return x.message; }).join('；');
    var out = { ok: false, error: msg, errors: result.errors };
    if (result.existing) out.existing = result.existing;
    return jsonOut_(out);
  }
  var sheet = specSheet_();
  var serverTime = new Date();
  var rowValues = InspectionLogic.buildSpecRow(result.value, serverTime);
  appendSpecRow_(sheet, rowValues);
  logSpecRequest_(ss, reqSheet, result.value.requestId, serverTime, rowValues[1]);
  SpreadsheetApp.flush(); // 在釋放鎖之前確保寫入已生效
  var resp = {
    ok: true,
    updated: result.value.updated,
    reenabled: result.value.reenabled === true,
    spec: {
      product: result.value.product,
      lower: result.value.lower,
      upper: result.value.upper,
      timestamp: serverTime.toISOString(),
      invalid: false,
      disabled: false,
      registrant: result.value.registrant
    }
  };
  if (result.warnings.length > 0) resp.warnings = result.warnings;
  return jsonOut_(resp);
}

// 3.4 期：修改／停用／重新啟用。在 doPost 的鎖內執行。流程同 addSpec_（先去重、再驗證、追加一列、記錄 requestId）。
function specAction_(body) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var reqSheet = ss.getSheetByName(SHEET_SPEC_REQUESTS);
  var specsNow = readSpecs_().specs;
  var dup = findSpecRequest_(reqSheet, body.requestId);
  if (dup !== null) {
    return jsonOut_({ ok: true, duplicate: true, spec: specsNow[InspectionLogic.normalizeText(dup)] || null });
  }
  var result = InspectionLogic.validateSpecAction(body, { inspectors: readInspectors_(), specs: specsNow });
  if (!result.ok) {
    var msg = result.errors.map(function (x) { return x.message; }).join('；');
    var out = { ok: false, error: msg, errors: result.errors };
    if (result.current) out.current = result.current;
    return jsonOut_(out);
  }
  var v = result.value;
  var sheet = specSheet_();
  var serverTime = new Date();
  var rowValues = InspectionLogic.buildSpecRow(v, serverTime, v.op === 'disable' ? InspectionLogic.STATUS_DISABLED : '');
  appendSpecRow_(sheet, rowValues);
  logSpecRequest_(ss, reqSheet, v.requestId, serverTime, rowValues[1]);
  SpreadsheetApp.flush(); // 在釋放鎖之前確保寫入已生效
  var resp = {
    ok: true,
    op: v.op,
    spec: {
      product: v.product,
      lower: v.lower,
      upper: v.upper,
      timestamp: serverTime.toISOString(),
      invalid: v.lower >= v.upper,
      disabled: v.op === 'disable',
      registrant: v.registrant
    }
  };
  if (result.warnings.length > 0) resp.warnings = result.warnings;
  return jsonOut_(resp);
}

function doPost(e) {
  var lock = null;
  var locked = false;
  try {
    var body;
    try {
      body = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return fail_('資料格式錯誤');
    }
    if (body === null || typeof body !== 'object' || (body.action !== 'submit' && body.action !== 'addSpec' && body.action !== 'specAction')) {
      return fail_('未知的操作');
    }

    lock = LockService.getScriptLock();
    try {
      lock.waitLock(LOCK_WAIT_MS);
      locked = true;
    } catch (lockErr) {
      return fail_('系統忙碌中，請稍後再試');
    }

    if (body.action === 'addSpec') return addSpec_(body);
    if (body.action === 'specAction') return specAction_(body);

    var machines = readMachines_();
    var inspectors = readInspectors_();
    var specs = readSpecs_().specs;
    var result = InspectionLogic.validateSubmission(body, {
      machines: machines,
      inspectors: inspectors,
      allInspectors: body.fromQueue === true ? readAllInspectors_() : null,
      specs: specs
    });
    if (!result.ok) {
      var msg = result.errors.map(function (x) { return x.message; }).join('；');
      return jsonOut_({ ok: false, error: msg, errors: result.errors });
    }

    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECORDS);
    if (!sheet) return fail_('找不到「檢查紀錄」分頁，請先執行 setupSheets');
    // 寫入前確認欄位版本（避免新後端寫進尚未搬移的試算表）
    if (!InspectionLogic.sameHeaders(readRecordHeaders_(sheet, InspectionLogic.RECORD_HEADERS.length), InspectionLogic.RECORD_HEADERS)) {
      return fail_(HEADER_MISMATCH_ERROR);
    }
    var lastRow = sheet.getLastRow();
    if (lastRow > 1) {
      var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < ids.length; i++) {
        if (String(ids[i][0]).toLowerCase() === result.value.recordId) {
          return jsonOut_({ ok: true, duplicate: true });
        }
      }
    }
    // 不用 appendRow：新列可能被 Sheet 自動轉型。改為先設純文字格式，再 setValues。
    var rowValues = InspectionLogic.buildRecordRow(result.value, specs[result.value.product], new Date());
    var row = sheet.getLastRow() + 1;
    if (row > sheet.getMaxRows()) {
      sheet.insertRowsAfter(sheet.getMaxRows(), row - sheet.getMaxRows());
    }
    // 一次呼叫設定該列所有文字欄（只設文字欄，不動數字與時間欄）
    sheet.getRangeList(textColumns_().map(function (c) {
      return String.fromCharCode(64 + c) + row;
    })).setNumberFormat('@');
    sheet.getRange(row, 1, 1, rowValues.length).setValues([rowValues]);
    SpreadsheetApp.flush(); // 在釋放鎖之前確保寫入已生效
    return jsonOut_({ ok: true, recordId: result.value.recordId });
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
    return fail_('伺服器錯誤，請稍後再試');
  } finally {
    if (lock && locked) {
      try { lock.releaseLock(); } catch (relErr) { /* ignore */ }
    }
  }
}
