// 4.0 期：正式紀錄表單向同步到查閱副本。正式表只讀。
var SYNC_LOCK_MS = 3000;
var COPY_MARKER_SHEET = '_副本標記';
var COPY_MARKER = 'RUBBER_INSPECTION_COPY_V1';
var COPY_META_LABELS = ['最後同步時間', '筆數', '簽章', '最後檢查時間', '最後錯誤', '最後錯誤時間'];

function syncCopy() {
  return runSync_(false);
}

function syncCopyDaily() {
  return runSync_(true);
}

function syncNow() {
  var result = runSync_(true);
  SpreadsheetApp.getUi().alert(result.message);
  return result;
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('查閱副本').addItem('立即同步', 'syncNow').addToUi();
}

function markCopyDirty(e) {
  PropertiesService.getScriptProperties().setProperty('SYNC_DIRTY_AT', String(Date.now()));
}

function installSyncTriggers() {
  var handlers = ['syncCopy', 'syncCopyDaily', 'markCopyDirty'];
  ScriptApp.getProjectTriggers().forEach(function (trigger) {
    if (handlers.indexOf(trigger.getHandlerFunction()) !== -1) ScriptApp.deleteTrigger(trigger);
  });
  ScriptApp.newTrigger('syncCopy').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('syncCopyDaily').timeBased().everyDays(1).atHour(3).create();
  ScriptApp.newTrigger('markCopyDirty').forSpreadsheet(SpreadsheetApp.getActiveSpreadsheet()).onChange().create();
}

function openCopy_(source) {
  var id = prop_('COPY_SHEET_ID', '').trim();
  if (!id) throw new Error('尚未設定 COPY_SHEET_ID');
  if (id === source.getId()) throw new Error('副本 ID 不可等於正式表');
  return SpreadsheetApp.openById(id);
}

function isCopyMarked_(marker) {
  return marker !== null && marker.getRange(1, 1).getValues()[0][0] === COPY_MARKER;
}

function alignCopyTimeZone_(source, copy) {
  var timeZone = source.getSpreadsheetTimeZone();
  if (copy.getSpreadsheetTimeZone() !== timeZone) copy.setSpreadsheetTimeZone(timeZone);
}

function prepareCopy() {
  var source = SpreadsheetApp.getActiveSpreadsheet();
  var copy = openCopy_(source);
  var marker = copy.getSheetByName(COPY_MARKER_SHEET);
  var marked = isCopyMarked_(marker);
  if (!marked) {
    var sheets = copy.getSheets();
    if (sheets.length !== 1 || sheets[0].getLastRow() !== 0 || sheets[0].getName() === COPY_MARKER_SHEET) {
      throw new Error('副本必須只有一個空白分頁，且不得已有不正確的副本標記');
    }
  }
  alignCopyTimeZone_(source, copy);
  if (marked) {
    console.log('查閱副本已就緒');
    return '查閱副本已就緒';
  }
  marker = copy.insertSheet(COPY_MARKER_SHEET);
  marker.getRange(1, 1, 7, 2).setValues([[COPY_MARKER, '']].concat(
    COPY_META_LABELS.map(function (label) { return [label, '']; })
  ));
  console.log('查閱副本標記已建立');
  return '查閱副本標記已建立';
}

function runSync_(force) {
  var marker = null;
  try {
    var props = PropertiesService.getScriptProperties();
    var source = SpreadsheetApp.getActiveSpreadsheet();
    var copy = openCopy_(source);
    var candidate = copy.getSheetByName(COPY_MARKER_SHEET);
    if (!isCopyMarked_(candidate)) throw new Error('副本標記缺少或不正確，請確認副本設定');
    marker = candidate;

    // 只記下讀取快照前的 dirty 時間，保留同步途中收到的手動修改。
    var dirtyAt = props.getProperty('SYNC_DIRTY_AT') || '0';
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(SYNC_LOCK_MS)) return recordCopyCheck_(marker, '忙碌，跳過');

    var records, machines, corrections;
    try {
      records = readCopySheet_(source, SHEET_RECORDS);
      if (!InspectionLogic.sameHeaders(records[0], InspectionLogic.RECORD_HEADERS)) {
        throw new Error(HEADER_MISMATCH_ERROR);
      }
      machines = readCopySheet_(source, SHEET_MACHINES);
      corrections = readCorrections_();
    } finally {
      lock.releaseLock();
    }
    if (InspectionLogic.hasRunningCorrection(corrections)) {
      return recordCopyCheck_(marker, '品名更正進行中，跳過');
    }

    var signature = Utilities.base64EncodeWebSafe(Utilities.computeDigest(
      Utilities.DigestAlgorithm.SHA_256,
      InspectionLogic.copySignatureInput(records, machines, corrections),
      Utilities.Charset.UTF_8
    ));
    var doneDirtyAt = Number(props.getProperty('SYNC_DONE_DIRTY_AT') || 0);
    if (!force && signature === props.getProperty('SYNC_SIG') && Number(dirtyAt) <= doneDirtyAt) {
      // 重新設定副本或上一輪寫入失敗時，即使來源簽章相同也要補做完整同步。
      var meta = marker.getRange(4, 2, 3, 1).getValues();
      if (meta[0][0] === signature && meta[2][0] === '') return recordCopyCheck_(marker, '無變更');
    }

    alignCopyTimeZone_(source, copy);
    writeCopySheet_(copy, SHEET_RECORDS, records, InspectionLogic.textColumns());
    writeCopySheet_(copy, SHEET_MACHINES, machines, null);
    SpreadsheetApp.flush();
    var now = new Date();
    var count = records.length - 1;
    var values = [now, count, signature, now, '', ''];
    marker.getRange(2, 1, values.length, 2).setValues(COPY_META_LABELS.map(function (label, i) {
      return [label, values[i]];
    }));
    props.setProperties({ SYNC_SIG: signature, SYNC_DONE_DIRTY_AT: dirtyAt });
    return { synced: true, count: count, message: '已同步 ' + count + ' 筆檢查紀錄' };
  } catch (err) {
    if (marker !== null) {
      try {
        var message = InspectionLogic.escapeCell(String(err && err.message ? err.message : err));
        marker.getRange(6, 1, 2, 2).setValues([
          [COPY_META_LABELS[4], message], [COPY_META_LABELS[5], new Date()]
        ]);
      } catch (metaErr) {
        console.error('無法寫入副本錯誤資訊：' + metaErr);
      }
    }
    throw err;
  }
}

function recordCopyCheck_(marker, reason) {
  marker.getRange(5, 2).setValues([[new Date()]]);
  var message = '最後檢查：' + reason;
  console.log(message);
  return { synced: false, message: message };
}

function readCopySheet_(source, name) {
  var sheet = source.getSheetByName(name);
  if (!sheet) throw new Error('找不到「' + name + '」分頁，請先執行 setupSheets');
  return sheet.getLastRow() === 0 ? [] : sheet.getDataRange().getValues();
}

// textCols 為 null 表示整份資料分頁的欄均為文字欄。
function writeCopySheet_(copy, name, rows, textCols) {
  var sheet = copy.getSheetByName(name) || copy.insertSheet(name);
  var height = Math.max(rows.length, sheet.getLastRow());
  var width = Math.max(rows.length === 0 ? 0 : rows[0].length, sheet.getLastColumn());
  if (height === 0 || width === 0) return;
  var maxRows = sheet.getMaxRows();
  var maxCols = sheet.getMaxColumns();
  if (height > maxRows) sheet.insertRowsAfter(maxRows, height - maxRows);
  if (width > maxCols) sheet.insertColumnsAfter(maxCols, width - maxCols);

  if (height > 1) {
    if (textCols === null) {
      sheet.getRange(2, 1, height - 1, width).setNumberFormat('@');
    } else {
      sheet.getRangeList(textCols.map(function (c) {
        var col = String.fromCharCode(64 + c);
        return col + '2:' + col + height;
      })).setNumberFormat('@');
    }
  }
  sheet.getRange(1, 1, height, width).setValues(InspectionLogic.copyWriteRows(rows, height, width));
}
