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
 * 「品名規格」分頁欄位：時間戳記、品名、下限、上限、登錄人員、狀態、防爆膜下限、防爆膜上限（第 5～8 欄由本系統寫入；表單寫入的列留空）。
 * 防爆膜下限、上限（3.7 期，選填）：兩格都空白＝這個品名沒有防爆膜規格。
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
var SPEC_COLUMNS = 8;
var SPEC_STATUS_COL = 6;
var SPEC_STATUS_HEADER = '狀態';
var SHEET_CORRECTIONS = '品名更正紀錄'; // 3.6 期：更正品名的別名表與紀錄（ensure 自動建立）
var SHEET_CORRECTION_DETAIL = '品名更正明細'; // 3.6 期：被改到的紀錄ID，一筆一列（隱藏分頁）
var REWRITE_BATCH = 500; // 改寫檢查紀錄品名欄時，每批最多幾格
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

// 「人員」分頁第 3 欄「可更正」：整欄空白＝所有人都可以更正（回 null）；有任何填值時只有填 Y 的人
function readCorrectors_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PEOPLE);
  if (!sheet) throw new Error('找不到「人員」分頁，請先執行 setupSheets');
  return InspectionLogic.correctorSet(dataRows_(sheet));
}

// 「品名更正紀錄」的資料列；分頁不存在回 []
function readCorrections_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CORRECTIONS);
  return sheet ? dataRows_(sheet) : [];
}

function aliasTable_() {
  return InspectionLogic.buildAliasTable(readCorrections_());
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
  var width = Math.min(InspectionLogic.RECORD_HEADERS.length, sheet.getMaxColumns());
  return sheet.getRange(first, 1, last - first + 1, width).getValues();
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
  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    setupSheetsLocked_();
  } finally {
    try { lock.releaseLock(); } catch (relErr) { /* ignore */ }
  }
}

// 3.7 期欄位延伸的計畫：檢查「檢查紀錄」「品名更正紀錄」「品名規格」三個分頁第 1 列，回傳要寫的標題格；
// 任何一個分頁不符就丟錯（呼叫端在寫入任何東西之前呼叫，所以三個分頁都不會被改）。
// 回傳 [{ sheet, startCol（1 起算）, headers: [要寫的新標題], total（延伸後總欄數） }]
function planHeaderExtension_(ss) {
  var plans = [];
  function plan(sheet, label, oldHeaders, allHeaders, compareOld) {
    if (!sheet || sheet.getLastRow() < 1) return; // 不存在或完全空白：不在這裡處理（新建時直接用新標題）
    var n = oldHeaders.length;
    var cols = Math.min(allHeaders.length, sheet.getMaxColumns());
    var row = sheet.getRange(1, 1, 1, cols).getValues()[0];
    var cell = function (i) { var v = row[i]; return v === null || v === undefined ? '' : String(v); };
    if (compareOld) {
      for (var i = 0; i < n; i++) {
        if (cell(i) !== oldHeaders[i]) throw new Error('「' + label + '」第 1 列標題不是預期的版本，未做任何修改');
      }
    }
    var toWrite = false;
    for (var j = n; j < allHeaders.length; j++) {
      var v = cell(j);
      if (v === '') toWrite = true;
      else if (v !== allHeaders[j]) throw new Error('「' + label + '」第 ' + (j + 1) + ' 欄標題已有其他內容，未做任何修改');
    }
    if (toWrite) plans.push({ sheet: sheet, label: label, headers: allHeaders, total: allHeaders.length, from: n });
  }
  var L = InspectionLogic;
  plan(ss.getSheetByName(SHEET_RECORDS), SHEET_RECORDS, L.LEGACY_RECORD_HEADERS_37, L.RECORD_HEADERS, true);
  plan(ss.getSheetByName(SHEET_CORRECTIONS), SHEET_CORRECTIONS, L.LEGACY_CORRECTION_HEADERS_37, L.CORRECTION_HEADERS, true);
  var specName = prop_('SPEC_SHEET_NAME', DEFAULT_SPEC_SHEET_NAME);
  var specAll = new Array(L.SPEC_LEGACY_COLUMNS).fill('').concat(L.SPEC_NEW_HEADERS);
  plan(ss.getSheetByName(specName), specName, new Array(L.SPEC_LEGACY_COLUMNS).fill(''), specAll, false);
  return plans;
}

// 只寫第 1 列的新標題格（空白格才寫；欄數不夠先插欄）。不改寫任何資料列
function applyHeaderExtension_(plans) {
  plans.forEach(function (p) {
    var sheet = p.sheet;
    if (sheet.getMaxColumns() < p.total) sheet.insertColumnsAfter(sheet.getMaxColumns(), p.total - sheet.getMaxColumns());
    var row = sheet.getRange(1, 1, 1, p.total).getValues()[0];
    for (var j = p.from; j < p.total; j++) {
      var v = row[j];
      if (v === '' || v === null || v === undefined) sheet.getRange(1, j + 1, 1, 1).setValues([[p.headers[j]]]);
    }
  });
}

function setupSheetsLocked_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  applyHeaderExtension_(planHeaderExtension_(ss)); // 先檢查完三個分頁才寫；有問題就丟錯，什麼都不改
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
  ensure(SHEET_PEOPLE, ['姓名', '啟用', '可更正'], false);
  ensureCorrectionSheets_(ss);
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
    var headers = readRecordHeaders_(sheet, InspectionLogic.LEGACY_RECORD_HEADERS_37.length);
    if (InspectionLogic.sameHeaders(headers, InspectionLogic.LEGACY_RECORD_HEADERS_37)) {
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
    // 3.7 期起：搬到 3.2 期的 21 欄標題；防爆膜四欄由 setupSheets 延伸
    sheet.getRange(1, 1, 1, InspectionLogic.LEGACY_RECORD_HEADERS_37.length).setValues([InspectionLogic.LEGACY_RECORD_HEADERS_37]);
    textColumns_().forEach(function (c) {
      sheet.getRange(1, c, sheet.getMaxRows(), 1).setNumberFormat('@');
    });
    SpreadsheetApp.flush();
    console.log('搬移完成：已改為 ' + InspectionLogic.LEGACY_RECORD_HEADERS_37.length + ' 欄，請接著執行 setupSheets 補防爆膜欄位');
    return { ok: true, migrated: true, message: '搬移完成' };
  } finally {
    try { lock.releaseLock(); } catch (relErr) { /* ignore */ }
  }
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (p.action === 'specList') {
      // 3.4 期：品名規格管理畫面用，完整清單（含停用）與變更紀錄。3.6 期：已更正的品名不列出，舊名歷史併入正確品名
      var corrRows = readCorrections_();
      return jsonOut_({
        ok: true,
        specs: InspectionLogic.specCatalog(dataRows_(specSheet_()), corrRows),
        incomplete: InspectionLogic.incompleteCorrections(InspectionLogic.buildAliasTable(corrRows))
      });
    }
    if (p.action === 'correctPreview') return correctPreview_(p);
    if (p.action !== 'init') return fail_('未知的操作');
    var machine = InspectionLogic.normalizeMachine(p.m);
    if (machine === null || !readMachines_().has(machine)) {
      return fail_('機台號碼無效或不在機台清單');
    }
    var inspectors = Array.from(readInspectors_());
    var recentInfo = readRecentInfo_(machine);
    var specResult = readSpecs_();
    var specs = specResult.specs;
    var aliases = aliasTable_();
    // 停用、已併入、已更正的品名不出現在填表的品名清單與「最近用過」（最近用過的舊名換成正確品名）
    var list = InspectionLogic.listableSpecs(specs, aliases);
    var recentProducts = InspectionLogic.filterRecentProducts(recentInfo.recentProducts, specs, aliases);
    return jsonOut_({
      ok: true,
      machine: machine,
      inspectors: inspectors,
      specs: list,
      skipped: specResult.skipped,
      formUrl: prop_('FORM_URL', ''),
      recent: recentInfo.recent,
      recentProducts: recentProducts,
      productAliases: InspectionLogic.aliasMapForInit(aliases)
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
  var result = InspectionLogic.validateSpecAdd(body, { inspectors: readInspectors_(), specs: specsNow, aliases: aliasTable_() });
  if (!result.ok) {
    var msg = result.errors.map(function (x) { return x.message; }).join('；');
    var out = { ok: false, error: msg, errors: result.errors };
    var corrected = correctedToOf_(result.errors);
    if (corrected !== '') out.correctedTo = corrected;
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
      registrant: result.value.registrant,
      membrane: result.value.membrane || null
    }
  };
  if (result.warnings.length > 0) resp.warnings = result.warnings;
  return jsonOut_(resp);
}

// 3.4 期：修改／停用／重新啟用。在 doPost 的鎖內執行。流程同 addSpec_（先去重、再驗證、追加一列、記錄 requestId）。
function specAction_(body) {
  if (body && body.op === 'correct') return correct_(body); // 3.6 期：更正品名
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var reqSheet = ss.getSheetByName(SHEET_SPEC_REQUESTS);
  var specsNow = readSpecs_().specs;
  var dup = findSpecRequest_(reqSheet, body.requestId);
  if (dup !== null) {
    return jsonOut_({ ok: true, duplicate: true, spec: specsNow[InspectionLogic.normalizeText(dup)] || null });
  }
  var result = InspectionLogic.validateSpecAction(body, { inspectors: readInspectors_(), specs: specsNow, aliases: aliasTable_() });
  if (!result.ok) {
    var msg = result.errors.map(function (x) { return x.message; }).join('；');
    var out = { ok: false, error: msg, errors: result.errors };
    var corrected = correctedToOf_(result.errors);
    if (corrected !== '') out.correctedTo = corrected;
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
      registrant: v.registrant,
      membrane: v.membrane || null
    }
  };
  if (result.warnings.length > 0) resp.warnings = result.warnings;
  return jsonOut_(resp);
}

// ======================= 3.6 期：更正品名 =======================
function correctedToOf_(errors) {
  var list = Array.isArray(errors) ? errors : [];
  for (var i = 0; i < list.length; i++) {
    if (list[i] && typeof list[i].correctedTo === 'string' && list[i].correctedTo !== '') return list[i].correctedTo;
  }
  return '';
}

// 建立（不存在才建）「品名更正紀錄」與隱藏的「品名更正明細」分頁。已存在的分頁不動內容
function ensureCorrectionSheets_(ss) {
  function make(name, headers, textCols) {
    var sheet = ss.getSheetByName(name);
    if (sheet) return sheet;
    sheet = ss.insertSheet(name);
    textCols.forEach(function (c) { sheet.getRange(1, c, sheet.getMaxRows(), 1).setNumberFormat('@'); });
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    sheet.setFrozenRows(1);
    return sheet;
  }
  var corr = make(SHEET_CORRECTIONS, InspectionLogic.CORRECTION_HEADERS, InspectionLogic.CORRECTION_TEXT_COLUMNS);
  var detailExisted = ss.getSheetByName(SHEET_CORRECTION_DETAIL) !== null;
  var det = make(SHEET_CORRECTION_DETAIL, InspectionLogic.CORRECTION_DETAIL_HEADERS, [1, 2]);
  if (!detailExisted) det.hideSheet();
  return { corr: corr, det: det };
}

// 追加一列（先設文字欄為純文字再寫入），回傳列號
function appendFormatted_(sheet, textCols, values) {
  var row = sheet.getLastRow() + 1;
  if (row > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), row - sheet.getMaxRows());
  sheet.getRangeList(textCols.map(function (c) { return String.fromCharCode(64 + c) + row; })).setNumberFormat('@');
  sheet.getRange(row, 1, 1, values.length).setValues([values]);
  return row;
}

// 讀「檢查紀錄」資料列的前幾欄（紀錄ID、伺服器時間、機台、品名都在這個範圍內）。欄位索引由標題名稱推導
function readRecordBlock_(sheet) {
  if (!sheet) return [];
  var last = sheet.getLastRow();
  if (last < 2) return [];
  var C = InspectionLogic.COL;
  var width = Math.max(C.recordId, C.serverTime, C.machine, C.product) + 1;
  return sheet.getRange(2, 1, last - 1, width).getValues();
}

function recordsSheetChecked_() {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECORDS);
  if (!sheet) return { error: '找不到「檢查紀錄」分頁，請先執行 setupSheets' };
  if (!InspectionLogic.sameHeaders(readRecordHeaders_(sheet, InspectionLogic.RECORD_HEADERS.length), InspectionLogic.RECORD_HEADERS)) {
    return { error: HEADER_MISMATCH_ERROR };
  }
  return { sheet: sheet };
}

// 依更正ID 找「品名更正紀錄」的一列：{ row（試算表列號）, c }；找不到回 null
function findCorrection_(rid) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CORRECTIONS);
  if (!sheet || rid === null) return null;
  var rows = dataRows_(sheet);
  for (var i = 0; i < rows.length; i++) {
    var c = InspectionLogic.parseCorrectionRow(rows[i], i);
    if (!c.skip && c.id === rid) return { row: i + 2, c: c };
  }
  return null;
}

// 「進行中」且品名與正確品名都相同的更正（前端斷線後換了 requestId 要接著做完時用）
function findIncompleteByPair_(product, target) {
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_CORRECTIONS);
  if (!sheet) return null;
  var p = InspectionLogic.normalizeText(String(product === undefined || product === null ? '' : product));
  var t = InspectionLogic.normalizeText(String(target === undefined || target === null ? '' : target));
  var rows = dataRows_(sheet);
  for (var i = 0; i < rows.length; i++) {
    var c = InspectionLogic.parseCorrectionRow(rows[i], i);
    if (!c.skip && c.status === InspectionLogic.CORR_RUNNING && c.wrongKey === p && c.targetKey === t) return { row: i + 2, c: c };
  }
  return null;
}

// 這次更正已記錄的紀錄ID：{ 小寫紀錄ID: true }
function detailIds_(det, cid) {
  var ids = {};
  dataRows_(det).forEach(function (r) {
    if (String(r[0]).toLowerCase() === cid) ids[String(r[1]).toLowerCase()] = true;
  });
  return ids;
}

// 把還沒記錄的紀錄ID 追加到明細（冪等）；回傳這次更正全部已記錄的紀錄ID
function appendDetail_(det, cid, newIds) {
  var ids = detailIds_(det, cid);
  var add = newIds.filter(function (id) { return !Object.prototype.hasOwnProperty.call(ids, id.toLowerCase()); });
  if (add.length > 0) {
    var row = det.getLastRow() + 1;
    var need = row + add.length - 1;
    if (need > det.getMaxRows()) det.insertRowsAfter(det.getMaxRows(), need - det.getMaxRows());
    det.getRange(row, 1, add.length, 2).setNumberFormat('@');
    det.getRange(row, 1, add.length, 2).setValues(add.map(function (id) { return [cid, id]; }));
    add.forEach(function (id) { ids[id.toLowerCase()] = true; });
  }
  return ids;
}

// 只改品名欄：分批用 RangeList 一次設同一個值，寫完重讀核對（紀錄ID 仍是原來那筆、品名已是 toKey）。回傳 { ok, bad }
function rewriteProducts_(sheet, plan, toName, toKey) {
  if (plan.length === 0) return { ok: true, bad: [] };
  var col = String.fromCharCode(64 + InspectionLogic.COL.product + 1);
  for (var i = 0; i < plan.length; i += REWRITE_BATCH) {
    var batch = plan.slice(i, i + REWRITE_BATCH);
    // 每一批寫入前重讀紀錄ID：列順序變了就在寫入前中止（已寫的批次都已記在明細）
    var pre = InspectionLogic.verifyRowIds(readRecordBlock_(sheet), batch);
    if (!pre.ok) return { ok: false, bad: pre.bad, before: true };
    sheet.getRangeList(batch.map(function (p) { return col + p.row; })).setValue(toName);
  }
  SpreadsheetApp.flush();
  return InspectionLogic.verifyRewrite(readRecordBlock_(sheet), plan, toKey);
}

function correctRejection_(errors, extra) {
  var out = { ok: false, error: errors.map(function (x) { return x.message; }).join('；'), errors: errors };
  Object.keys(extra || {}).forEach(function (k) { out[k] = extra[k]; });
  return jsonOut_(out);
}

// GET correctPreview：不寫入。回傳方式、兩邊規格、受影響筆數與依機台的分佈
function correctPreview_(p) {
  var specs = readSpecs_().specs;
  var rows = readRecordBlock_(SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECORDS));
  var r = InspectionLogic.buildCorrectPreview({ product: p.product, target: p.target }, { specs: specs, aliases: aliasTable_() }, rows);
  if (!r.ok) return correctRejection_(r.errors);
  return jsonOut_(r);
}

// specAction op:'correct'（在 doPost 的鎖內）。順序：驗證 → 寫更正紀錄（進行中）→ 追加規格列 → 記明細並改寫檢查紀錄 → 改「完成」。
// 每步冪等：同一個更正ID 重送，狀態為「進行中」就從頭重跑剩下的步驟；「完成」回 duplicate。
function correct_(body) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var rid = InspectionLogic.requestIdOf(body.requestId);
  var found = null;
  if (body.resume === true) {
    // 前端重新整理後換了 requestId：依錯誤品名與正確品名找「進行中」的那一筆接著做完（人員仍要通過檢查）
    var regErr = InspectionLogic.registrantError(body.registrant, { inspectors: readInspectors_(), correctors: readCorrectors_() });
    if (regErr !== '') return correctRejection_([{ field: 'registrant', message: regErr }]);
    found = findIncompleteByPair_(body.product, body.target);
    if (found === null) return correctRejection_([{ field: 'product', message: '找不到未完成的更正' }]);
  } else if (rid !== null) {
    found = findCorrection_(rid);
  }
  var c;
  var row;
  if (found !== null) {
    c = found.c;
    row = found.row;
    if (c.status === InspectionLogic.CORR_DONE) {
      return jsonOut_({ ok: true, duplicate: true, mode: c.mode === InspectionLogic.MODE_RENAME ? 'rename' : 'merge', count: c.count === null ? 0 : c.count, byMachine: [], spec: readSpecs_().specs[c.targetKey] || null });
    }
    if (c.status !== InspectionLogic.CORR_RUNNING) {
      return correctRejection_([{ field: 'requestId', message: '這個更正已復原，請重新操作' }]);
    }
    if (body.resume !== true &&
        (InspectionLogic.normalizeText(String(body.product)) !== c.wrongKey || InspectionLogic.normalizeText(String(body.target)) !== c.targetKey)) {
      return correctRejection_([{ field: 'requestId', message: '要求ID 已用於其他更正' }]);
    }
  } else {
    var v = InspectionLogic.validateCorrection(body, {
      inspectors: readInspectors_(),
      correctors: readCorrectors_(),
      specs: readSpecs_().specs,
      aliases: aliasTable_()
    });
    if (!v.ok) return correctRejection_(v.errors, v.current ? { current: v.current } : {});
    var chk = recordsSheetChecked_(); // 寫任何東西之前先確認「檢查紀錄」的欄位版本
    if (chk.error) return fail_(chk.error);
    var sheets0 = ensureCorrectionSheets_(ss);
    var rowValues = InspectionLogic.buildCorrectionRow(v.value, new Date());
    row = appendFormatted_(sheets0.corr, InspectionLogic.CORRECTION_TEXT_COLUMNS, rowValues);
    c = InspectionLogic.parseCorrectionRow(rowValues, row - 2);
  }
  return runCorrection_(ss, c, row);
}

// 更正紀錄已寫好（進行中）之後的步驟。c：更正紀錄（parseCorrectionRow）；row：它在「品名更正紀錄」的列號
function runCorrection_(ss, c, row) {
  var sheets = ensureCorrectionSheets_(ss);
  var chk = recordsSheetChecked_();
  if (chk.error) return fail_(chk.error);
  // 追加「品名規格」列（已追加過的不再追加）
  var specSh = specSheet_();
  InspectionLogic.planCorrectionSpecRows(c, dataRows_(specSh)).forEach(function (r) { appendSpecRow_(specSh, r); });
  // 找出要改的紀錄，先把紀錄ID 記到明細（中途斷線也不會漏掉），再改寫品名欄
  var rows = readRecordBlock_(chk.sheet);
  var plan = InspectionLogic.planRewrite(rows, c.wrongKey, null);
  var ids = appendDetail_(sheets.det, c.id, plan.map(function (p) { return p.id; }));
  var verify = rewriteProducts_(chk.sheet, plan, c.targetKey, c.targetKey);
  if (!verify.ok && verify.before) {
    return fail_('更正中止：檢查紀錄的列順序有變動（可能被排序過），這一批尚未寫入，狀態保持「進行中」。請確認紀錄表沒有人在排序後重試（可從清單按「繼續完成」）');
  }
  if (!verify.ok) {
    return fail_('更正中止：寫入後核對不符（檢查紀錄的列可能被排序過），狀態保持「進行中」，請通知管理者');
  }
  var count = Object.keys(ids).length;
  sheets.corr.getRange(row, InspectionLogic.CORR.count + 1, 1, 2).setValues([[count, InspectionLogic.CORR_DONE]]);
  SpreadsheetApp.flush(); // 在釋放鎖之前確保寫入已生效
  var C = InspectionLogic.COL;
  var by = InspectionLogic.summarizeByMachine(rows, function (r) {
    return Object.prototype.hasOwnProperty.call(ids, String(r[C.recordId]).toLowerCase());
  });
  return jsonOut_({
    ok: true,
    mode: c.mode === InspectionLogic.MODE_RENAME ? 'rename' : 'merge',
    count: count,
    byMachine: by,
    spec: readSpecs_().specs[c.targetKey] || null
  });
}

/**
 * 3.6 期管理函式：復原一次更正。在 Apps Script 編輯器執行 revertCorrection('更正ID')（更正ID 見「品名更正紀錄」第 1 欄）。
 * 依「品名更正明細」把那些紀錄的品名改回錯誤品名；錯誤品名追加一列，狀態、上下限與防爆膜沿用更正前最新一列（停用的仍是停用）；更正紀錄標「已復原」。
 * 更正之後經別名換名寫入的新紀錄不還原。有多次連續更正時，要由新到舊依序復原。可重複執行。
 */
function revertCorrection(correctionId) {
  var lock = LockService.getScriptLock();
  lock.waitLock(LOCK_WAIT_MS);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var rid = InspectionLogic.requestIdOf(correctionId);
    var found = findCorrection_(rid);
    if (found === null) throw new Error('找不到更正ID：' + correctionId);
    var c = found.c;
    if (c.status === InspectionLogic.CORR_REVERTED) return { ok: true, already: true, restored: 0 };
    if (c.wrongSpec === null) throw new Error('更正紀錄缺少錯誤品名的規格，無法復原');
    var sheets = ensureCorrectionSheets_(ss);
    var blocker = InspectionLogic.blockingCorrection(c, dataRows_(sheets.corr));
    if (blocker !== '') {
      var why = '請先復原 更正ID ' + blocker + '（它把「' + c.target + '」又更正掉了），再復原這一筆';
      console.log('復原拒絕：' + why);
      throw new Error(why);
    }
    var chk = recordsSheetChecked_();
    if (chk.error) throw new Error(chk.error);
    var ids = detailIds_(sheets.det, c.id);
    var plan = InspectionLogic.planRewrite(readRecordBlock_(chk.sheet), c.targetKey, ids);
    var verify = rewriteProducts_(chk.sheet, plan, c.wrongKey, c.wrongKey);
    if (!verify.ok) throw new Error('復原中止：' + (verify.before ? '檢查紀錄的列順序有變動' : '寫入後核對不符') + '（檢查紀錄的列可能被排序過），可重新執行');
    appendSpecRow_(specSheet_(), InspectionLogic.buildRevertSpecRow(c, new Date(), '管理者復原', dataRows_(specSheet_())));
    sheets.corr.getRange(found.row, InspectionLogic.CORR.status + 1, 1, 1).setValues([[InspectionLogic.CORR_REVERTED]]);
    SpreadsheetApp.flush();
    var planned = {};
    plan.forEach(function (p) { planned[p.id.toLowerCase()] = true; });
    var skippedIds = Object.keys(ids).filter(function (id) { return !planned[id]; });
    var out = { ok: true, restored: plan.length, skipped: skippedIds.length, skippedIds: skippedIds };
    if (skippedIds.length > 0) console.log('復原略過（這些紀錄已不是「' + c.target + '」，請管理者處理）：' + skippedIds.join(', '));
    console.log('復原完成：' + JSON.stringify(out));
    return out;
  } finally {
    try { lock.releaseLock(); } catch (relErr) { /* ignore */ }
  }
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
      specs: specs,
      aliases: aliasTable_()
    });
    if (!result.ok && result.retry === true) return fail_('品名更正尚未完成，請稍後重試'); // 沒有 errors：前端留在佇列重試
    if (!result.ok) {
      var msg = result.errors.map(function (x) { return x.message; }).join('；');
      var rejected = { ok: false, error: msg, errors: result.errors };
      if (result.membraneRequired === true) {
        // 3.7 期：品名有防爆膜規格但沒填。帶目前的規格，前端不必等 init 重新讀取
        rejected.membraneRequired = true;
        var ms = Object.prototype.hasOwnProperty.call(specs, result.membraneProduct) ? specs[result.membraneProduct] : null;
        if (ms !== null) rejected.currentSpec = ms;
      }
      var correctedTo = correctedToOf_(result.errors);
      if (correctedTo !== '') {
        // 3.6 期：品名已更正，前端自動換名。同時帶正確品名目前的規格與完整別名表，前端不必等 init 重新讀取
        rejected.correctedTo = correctedTo;
        var ck = InspectionLogic.normalizeText(correctedTo);
        var cs = Object.prototype.hasOwnProperty.call(specs, ck) ? specs[ck] : null;
        if (cs !== null && cs.disabled !== true && cs.merged !== true) rejected.correctedSpec = cs;
        rejected.productAliases = InspectionLogic.aliasMapForInit(aliasTable_());
      }
      return jsonOut_(rejected);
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
