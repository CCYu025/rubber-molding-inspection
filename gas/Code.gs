/**
 * 橡膠成型檢查紀錄表：Apps Script Web App 後端。
 * 綁定在「紀錄 Sheet」。邏輯來自 Logic.gs（InspectionLogic）。
 *
 * 品名規格預設放在同一份試算表的「品名規格」分頁（Google 表單「新增品名與規格」的回覆目的地）。
 *
 * Script Properties：
 *   SPEC_SHEET_ID    選填；有值才改讀另一份試算表（過渡期相容）。沒值就讀綁定的這份試算表
 *   SPEC_SHEET_NAME  選填；規格分頁名稱，預設「品名規格」
 *   FORM_URL         選填；「新增品名與規格」表單連結
 */

var SHEET_RECORDS = '檢查紀錄';
var SHEET_MACHINES = '機台清單';
var SHEET_PEOPLE = '人員';
var DEFAULT_SPEC_SHEET_NAME = '品名規格';
var RECENT_SCAN_ROWS = 300; // 最近紀錄只讀「檢查紀錄」最後這麼多列
var LOCK_WAIT_MS = 10000;
// 「檢查紀錄」的文字欄（1 起算）：紀錄ID、機台、檢查人員、檢驗類別、模號、品名、外觀檢查、判定、異常內容、改善處置措施、用戶端時間
var TEXT_COLUMNS = [1, 3, 4, 5, 6, 7, 14, 15, 16, 17, 18];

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
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_PEOPLE);
  if (!sheet) throw new Error('找不到「人員」分頁，請先執行 setupSheets');
  var set = new Set();
  dataRows_(sheet).forEach(function (r) {
    var name = String(r[0] === null || r[0] === undefined ? '' : r[0]).trim();
    if (name !== '' && InspectionLogic.normalizeText(String(r[1] === null || r[1] === undefined ? '' : r[1])) === 'Y') {
      set.add(name);
    }
  });
  return set;
}

function readSpecs_() {
  var id = prop_('SPEC_SHEET_ID', '');
  var ss = id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  var name = prop_('SPEC_SHEET_NAME', DEFAULT_SPEC_SHEET_NAME);
  var sheet = ss.getSheetByName(name);
  if (!sheet) throw new Error('找不到規格分頁「' + name + '」');
  return InspectionLogic.latestSpecs(dataRows_(sheet));
}

// 最近 5 分鐘內的紀錄提醒。任何失敗都回空陣列，不影響 init。
function readRecent_(machine) {
  try {
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECORDS);
    if (!sheet) return [];
    var last = sheet.getLastRow();
    if (last < 2) return [];
    var first = Math.max(2, last - RECENT_SCAN_ROWS + 1);
    var rows = sheet.getRange(first, 1, last - first + 1, InspectionLogic.RECORD_HEADERS.length).getValues();
    return InspectionLogic.findRecent(rows, machine, Date.now(), InspectionLogic.RECENT_MINUTES);
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
    return [];
  }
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
  TEXT_COLUMNS.forEach(function (c) {
    records.getRange(1, c, records.getMaxRows(), 1).setNumberFormat('@');
  });
  var machinesSheet = ensure(SHEET_MACHINES, ['機台號碼', '區域'], false);
  // 機台號碼整欄純文字，避免 001、1E5 被轉型。只設格式，不動資料。
  machinesSheet.getRange(1, 1, machinesSheet.getMaxRows(), 1).setNumberFormat('@');
  ensure(SHEET_PEOPLE, ['姓名', '啟用'], false);
}

function doGet(e) {
  try {
    var p = (e && e.parameter) || {};
    if (p.action !== 'init') return fail_('未知的操作');
    var machine = InspectionLogic.normalizeMachine(p.m);
    if (machine === null || !readMachines_().has(machine)) {
      return fail_('機台號碼無效或不在機台清單');
    }
    var inspectors = Array.from(readInspectors_());
    var specResult = readSpecs_();
    var specs = specResult.specs;
    var list = Object.keys(specs).map(function (k) { return specs[k]; });
    return jsonOut_({
      ok: true,
      machine: machine,
      inspectors: inspectors,
      specs: list,
      skipped: specResult.skipped,
      formUrl: prop_('FORM_URL', ''),
      recent: readRecent_(machine)
    });
  } catch (err) {
    console.error(String(err && err.stack ? err.stack : err));
    return fail_('伺服器錯誤，請稍後再試');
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
    if (body === null || typeof body !== 'object' || body.action !== 'submit') {
      return fail_('未知的操作');
    }

    lock = LockService.getScriptLock();
    try {
      lock.waitLock(LOCK_WAIT_MS);
      locked = true;
    } catch (lockErr) {
      return fail_('系統忙碌中，請稍後再試');
    }

    var machines = readMachines_();
    var inspectors = readInspectors_();
    var specs = readSpecs_().specs;
    var result = InspectionLogic.validateSubmission(body, {
      machines: machines,
      inspectors: inspectors,
      specs: specs
    });
    if (!result.ok) {
      var msg = result.errors.map(function (x) { return x.message; }).join('；');
      return jsonOut_({ ok: false, error: msg, errors: result.errors });
    }

    var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_RECORDS);
    if (!sheet) return fail_('找不到「檢查紀錄」分頁，請先執行 setupSheets');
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
    sheet.getRangeList(TEXT_COLUMNS.map(function (c) {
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
