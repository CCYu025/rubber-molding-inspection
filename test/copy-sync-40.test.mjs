import test from 'node:test';
import assert from 'node:assert/strict';
import { FakeSheet, FakeSpreadsheet, createFakeGlobals } from './fakes/google.mjs';
import { loadGas, NEW_HEADERS, V37_OLD_CORRECTION_HEADERS } from './fakes/env.mjs';

const RECORDS = '檢查紀錄';
const MACHINES = '機台清單';
const CORRECTIONS = '品名更正紀錄';
const MARKER = '_副本標記';
const MAGIC = 'RUBBER_INSPECTION_COPY_V1';
const COPY_ID = 'fake-copy';
const SOURCE_ID = 'fake-source';

function record(id = 'row-1') {
  const cells = { 紀錄ID: id, 機台: 'H2', 伺服器時間: new Date(1000), 上模溫度: 150 };
  return NEW_HEADERS.map((header) => cells[header] ?? '');
}

function correction(status) {
  return V37_OLD_CORRECTION_HEADERS.map((header) => header === '狀態' ? status : '');
}

function setup({ recordRows = [NEW_HEADERS, record()], copySheets = [new FakeSheet(MARKER, [[MAGIC]])],
  correctionRows, copyId = COPY_ID, sourceTimeZone, copyTimeZone, lockFails } = {}) {
  const records = new FakeSheet(RECORDS, recordRows);
  const machines = new FakeSheet(MACHINES, [['機台號碼', '區域'], ['001', 'TRUE'], [61, '1E5']]);
  const source = new FakeSpreadsheet([records, machines], SOURCE_ID, sourceTimeZone);
  if (correctionRows) {
    source.sheets.push(new FakeSheet(CORRECTIONS, [V37_OLD_CORRECTION_HEADERS, ...correctionRows]));
  }
  const copy = new FakeSpreadsheet(copySheets, COPY_ID, copyTimeZone);
  const props = { COPY_SHEET_ID: copyId };
  const fake = createFakeGlobals({ active: source, byId: { [COPY_ID]: copy, [SOURCE_ID]: source }, props, lockFails });
  const ctx = loadGas(fake.globals);
  const events = fake.log.guard.events;
  let now = 2000;
  ctx.Date = class extends Date {
    constructor(...args) { super(...(args.length === 0 ? [now] : args)); }
    static now() { return now; }
  };
  return { ...fake, ctx, source, copy, records, machines, props, events, setTime: (value) => { now = value; } };
}

function writes(env, spreadsheet = env.copy, sheet) {
  return env.events.filter((e) => e.write && e.spreadsheet === spreadsheet && (!sheet || e.sheet === sheet));
}

function metadata(env) {
  return env.copy.getSheetByName(MARKER).getRange(2, 2, 6, 1).getValues().flat();
}

test('副本 ID 等於正式表時，在開啟前拒絕同步與準備', () => {
  const env = setup({ copyId: SOURCE_ID });
  assert.throws(() => env.ctx.syncCopy(), /副本 ID 不可等於正式表/);
  assert.throws(() => env.ctx.prepareCopy(), /副本 ID 不可等於正式表/);
  assert.deepEqual(env.log.openById, []);
  assert.equal(env.events.some((e) => e.write), false);
});

test('未設定副本 ID 時給出設定錯誤', () => {
  const env = setup({ copyId: '' });
  assert.throws(() => env.ctx.syncCopy(), /尚未設定 COPY_SHEET_ID/);
  assert.deepEqual(env.log.openById, []);
  assert.equal(env.events.some((e) => e.write), false);
});

test('副本缺標記分頁或 A1 不正確時不寫入任何試算表', () => {
  for (const copySheets of [[new FakeSheet('工作表1')], [new FakeSheet(MARKER, [['錯誤標記']])]]) {
    const env = setup({ copySheets });
    assert.throws(() => env.ctx.syncCopy(), /副本標記缺少或不正確/);
    assert.equal(env.events.some((e) => e.write), false);
    assert.equal(env.log.lockAcquired, 0);
  }
});

test('prepareCopy 先對齊空白副本的時區再初始化，重跑回報已就緒', () => {
  const blank = new FakeSheet('工作表1');
  const env = setup({ copySheets: [blank], copyTimeZone: 'Etc/UTC' });
  assert.match(env.ctx.prepareCopy(), /已建立/);
  assert.deepEqual(writes(env).map((e) => e.op), ['setSpreadsheetTimeZone', 'insertSheet', 'setValues']);
  assert.equal(env.copy.getSpreadsheetTimeZone(), 'Asia/Taipei');
  assert.deepEqual(writes(env, env.source), []);
  assert.deepEqual(env.copy.getSheets().map((s) => s.name), [blank.name, MARKER]);
  assert.deepEqual(env.copy.getSheetByName(MARKER).rows, [
    [MAGIC, ''], ['最後同步時間', ''], ['筆數', ''], ['簽章', ''],
    ['最後檢查時間', ''], ['最後錯誤', ''], ['最後錯誤時間', ''],
  ]);
  env.events.length = 0;
  assert.match(env.ctx.prepareCopy(), /已就緒/);
  assert.equal(env.events.some((e) => e.write), false);
});

test('prepareCopy 也會對齊已標記副本的時區', () => {
  const env = setup({ sourceTimeZone: 'Asia/Tokyo', copyTimeZone: 'Etc/UTC' });
  assert.match(env.ctx.prepareCopy(), /已就緒/);
  assert.equal(env.copy.getSpreadsheetTimeZone(), 'Asia/Tokyo');
  assert.deepEqual(writes(env).map((e) => e.op), ['setSpreadsheetTimeZone']);
  assert.deepEqual(writes(env, env.source), []);
});

test('prepareCopy 拒絕已有資料或含多個分頁的未標記副本', () => {
  const cases = [
    [new FakeSheet('工作表1', [['既有資料']])],
    [new FakeSheet('工作表1'), new FakeSheet('工作表2')],
    [new FakeSheet(MARKER, [['錯誤標記']])],
  ];
  for (const copySheets of cases) {
    const env = setup({ copySheets, copyTimeZone: 'Etc/UTC' });
    assert.throws(() => env.ctx.prepareCopy(), /副本必須只有一個空白分頁/);
    assert.equal(env.events.some((e) => e.write), false);
  }
});

test('tryLock 逾時只更新最後檢查時間，不讀正式表或釋放未取得的鎖', () => {
  const env = setup({ lockFails: true });
  assert.match(env.ctx.syncCopy().message, /忙碌，跳過/);
  assert.equal(env.events.find((e) => e.op === 'tryLock').ms, 3000);
  assert.equal(env.events.some((e) => e.spreadsheet === env.source), false);
  assert.deepEqual(writes(env).map((e) => [e.sheet, e.op, e.range]), [[MARKER, 'setValues', [5, 2, 1, 1]]]);
  assert.equal(Number(metadata(env)[3]), 2000);
  assert.equal(env.log.lockReleased, 0);
  assert.equal(env.log.guard.held, false);
});

test('任何一列更正進行中，即使強制同步也先解鎖再登記跳過', () => {
  const env = setup({ correctionRows: [correction('完成'), correction('進行中')] });
  assert.match(env.ctx.syncCopyDaily().message, /品名更正進行中，跳過/);
  assert.equal(env.log.lockReleased, 1);
  assert.equal(env.log.guard.held, false);
  assert.deepEqual(writes(env).map((e) => [e.sheet, e.op, e.range, e.locked]), [[MARKER, 'setValues', [5, 2, 1, 1], false]]);
});

test('沒有變更時只更新副本 B5，保留上次同步資訊和確認過的 dirty 時間', () => {
  const env = setup();
  env.ctx.syncCopy();
  const before = metadata(env);
  env.setTime(3000);
  env.events.length = 0;
  assert.match(env.ctx.syncCopy().message, /無變更/);
  assert.deepEqual(writes(env).map((e) => [e.sheet, e.op, e.range]), [[MARKER, 'setValues', [5, 2, 1, 1]]]);
  assert.deepEqual(metadata(env), [before[0], before[1], before[2], new env.ctx.Date(), '', '']);
  assert.equal(env.events.some((e) => e.op === 'setProperties'), false);
});

test('每日與選單入口強制同步，選單顯示筆數或跳過原因', () => {
  const env = setup();
  env.ctx.syncCopy();
  assert.equal(env.ctx.syncCopyDaily().synced, true);
  assert.equal(env.ctx.syncNow().synced, true);
  assert.deepEqual(env.log.alerts, ['已同步 1 筆檢查紀錄']);
  env.state.lockFails = true;
  assert.equal(env.ctx.syncNow().synced, false);
  assert.match(env.log.alerts[1], /忙碌，跳過/);
});

test('同一筆資料手動修改後，較新的 SYNC_DIRTY_AT 會觸發同步', () => {
  const env = setup();
  env.ctx.syncCopy();
  const product = NEW_HEADERS.indexOf('品名');
  env.records.rows[1][product] = '手動修改';
  env.setTime(3000);
  env.ctx.markCopyDirty({ changeType: 'EDIT' });
  assert.equal(env.props.SYNC_DIRTY_AT, '3000');
  assert.equal(env.ctx.syncCopy().synced, true);
  assert.equal(env.copy.getSheetByName(RECORDS).rows[1][product], '手動修改');
  assert.equal(env.props.SYNC_DONE_DIRTY_AT, '3000');
});

test('在讀取快照途中收到 dirty 更新，仍保留至下一輪同步', () => {
  const env = setup();
  env.props.SYNC_DIRTY_AT = '1000';
  const read = env.machines.getDataRange.bind(env.machines);
  env.machines.getDataRange = () => {
    env.ctx.markCopyDirty({ changeType: 'EDIT' });
    return read();
  };
  assert.equal(env.ctx.syncCopy().synced, true);
  assert.equal(env.props.SYNC_DIRTY_AT, '2000');
  assert.equal(env.props.SYNC_DONE_DIRTY_AT, '1000');
  env.machines.getDataRange = read;
  assert.equal(env.ctx.syncCopy().synced, true);
  assert.equal(env.props.SYNC_DONE_DIRTY_AT, '2000');
  assert.equal(env.ctx.syncCopy().synced, false);
});

test('縮小副本範圍用單次資料寫入補空白列與欄', () => {
  const copyRecords = new FakeSheet(RECORDS, [
    [...NEW_HEADERS, '舊欄'], [...record(), '舊值'], record('old-2'), record('old-3'),
  ]);
  const copyMachines = new FakeSheet(MACHINES, [
    ['機台號碼', '區域'], ['H2', ''], ['G1', ''], ['舊機台 1', ''], ['舊機台 2', ''],
  ]);
  const env = setup({ copySheets: [new FakeSheet(MARKER, [[MAGIC]]), copyRecords, copyMachines] });
  env.ctx.syncCopy();
  assert.equal(copyRecords.getLastRow(), 2);
  assert.equal(copyRecords.getLastColumn(), NEW_HEADERS.length);
  assert.deepEqual(copyRecords.rows.slice(2), Array.from({ length: 2 }, () => Array(NEW_HEADERS.length + 1).fill('')));
  const actions = writes(env, env.copy, RECORDS);
  assert.deepEqual(actions.filter((e) => e.op === 'setValues').map((e) => e.range), [[1, 1, 4, NEW_HEADERS.length + 1]]);
  assert.ok(actions.every((e) => e.op !== 'clear' && e.op !== 'deleteRows'));

  const recordTextRanges = Array.from(env.ctx.InspectionLogic.textColumns(), (column) => {
    const letter = String.fromCharCode(64 + column);
    return letter + '2:' + letter + '4';
  });
  assert.deepEqual(
    actions.filter((e) => e.op === 'setNumberFormat').map((e) => [e.format, Array.from(e.a1s)]),
    [['@', recordTextRanges]],
    '檢查紀錄的文字欄格式應涵蓋補空白的第 4 列',
  );

  assert.deepEqual(copyMachines.rows.slice(3), [['', ''], ['', '']]);
  assert.deepEqual(
    writes(env, env.copy, MACHINES).filter((e) => e.op === 'setNumberFormat').map((e) => [e.format, e.range]),
    [['@', [2, 1, 4, 2]]],
    '機台清單的文字欄格式應涵蓋補空白的第 5 列',
  );
});

test('擴充副本的列和欄後才寫入完整資料', () => {
  const copyRecords = new FakeSheet(RECORDS, [['之前']]);
  copyRecords.maxRows = 1;
  copyRecords.maxCols = 1;
  const env = setup({ copySheets: [new FakeSheet(MARKER, [[MAGIC]]), copyRecords] });
  env.ctx.syncCopy();
  assert.equal(copyRecords.getMaxRows(), 2);
  assert.equal(copyRecords.getMaxColumns(), NEW_HEADERS.length);
  assert.deepEqual(copyRecords.rows, [NEW_HEADERS, record()]);
});

test('文字欄先設純文字並跳脫公式，數字與日期保留型別', () => {
  const row = record();
  for (const [header, value] of Object.entries({ 模號: '001', 品名: '1E5', 異常內容: 'TRUE', 改善處置措施: '=1+1' })) {
    row[NEW_HEADERS.indexOf(header)] = value;
  }
  const env = setup({ recordRows: [NEW_HEADERS, row] });
  env.machines.rows[1][1] = '=1+1';
  env.ctx.syncCopy();
  const copied = env.copy.getSheetByName(RECORDS);
  const expected = row.slice();
  expected[NEW_HEADERS.indexOf('改善處置措施')] = "'=1+1";
  assert.deepEqual(copied.rows[1], expected);
  assert.equal(copied.cellFormats['2,' + (NEW_HEADERS.indexOf('上模溫度') + 1)], undefined);
  const machineCopy = env.copy.getSheetByName(MACHINES);
  assert.deepEqual(machineCopy.rows, [['機台號碼', '區域'], ['001', "'=1+1"], [61, '1E5']]);
  for (const name of [RECORDS, MACHINES]) {
    const ops = writes(env, env.copy, name).filter((e) => e.op === 'setValues' || e.op === 'setNumberFormat');
    assert.deepEqual(ops.map((e) => e.op), ['setNumberFormat', 'setValues']);
    assert.equal(ops[0].format, '@');
  }
});

test('標題不符會記錄最後錯誤、釋放鎖並重新丟出', () => {
  const env = setup({ recordRows: [['錯誤標題']] });
  assert.throws(() => env.ctx.syncCopy(), /試算表欄位版本不符/);
  assert.deepEqual(writes(env).map((e) => e.sheet), [MARKER]);
  assert.deepEqual(metadata(env), ['', '', '', '', '試算表欄位版本不符，請通知管理者', new env.ctx.Date()]);
  assert.equal(env.log.lockReleased, 1);
  assert.equal(env.log.guard.held, false);
});

test('資料寫入失敗後下一輪重試，成功才清空錯誤', () => {
  const env = setup();
  env.ctx.syncCopy();
  const machineCopy = env.copy.getSheetByName(MACHINES);
  const range = machineCopy.getRange.bind(machineCopy);
  const failure = new Error('副本寫入失敗');
  machineCopy.getRange = (...args) => ({ ...range(...args), setValues() { throw failure; } });
  env.setTime(3000);
  assert.throws(() => env.ctx.syncCopyDaily(), (error) => error === failure);
  const meta = metadata(env);
  assert.equal(Number(meta[0]), 2000);
  assert.equal(meta[4], failure.message);
  machineCopy.getRange = range;
  assert.equal(env.ctx.syncCopy().synced, true);
  assert.deepEqual(metadata(env).slice(4), ['', '']);
});

test('錯誤資訊寫入也失敗時，保留原始例外並記錄寫入錯誤', () => {
  const env = setup({ recordRows: [['錯誤標題']] });
  const marker = env.copy.getSheetByName(MARKER);
  const range = marker.getRange.bind(marker);
  marker.getRange = (...args) => ({ ...range(...args), setValues() { throw new Error('標記分頁唯讀'); } });
  assert.throws(() => env.ctx.syncCopy(), /試算表欄位版本不符/);
  assert.match(env.log.errors[0], /標記分頁唯讀/);
});

test('兩張資料分頁各寫一次，flush 之後才寫中繼資料和指令碼屬性', () => {
  const env = setup();
  env.ctx.syncCopy();
  const order = env.events
    .filter((e) => ['setValues', 'flush', 'setProperties'].includes(e.op))
    .map((e) => e.sheet || e.op);
  assert.deepEqual(order, [RECORDS, MACHINES, 'flush', MARKER, 'setProperties']);
  const [syncedAt, count, sig, checkedAt, error, errorAt] = metadata(env);
  assert.equal(Number(syncedAt), 2000);
  assert.equal(count, 1);
  assert.match(sig, /^[A-Za-z0-9_-]{43}=$/);
  assert.equal(env.props.SYNC_SIG, sig);
  assert.equal(Number(checkedAt), 2000);
  assert.equal(error, '');
  assert.equal(errorAt, '');
});

test('每次同步寫資料前先對齊不同的副本時區', () => {
  const env = setup({ sourceTimeZone: 'Asia/Taipei', copyTimeZone: 'Etc/UTC' });
  for (const sync of [env.ctx.syncCopy, env.ctx.syncCopyDaily]) {
    env.copy.setSpreadsheetTimeZone('Etc/UTC'); // 模擬同步之間變更副本時區
    env.events.length = 0;
    assert.equal(sync().synced, true);
    const actions = writes(env).filter((e) => e.op === 'setSpreadsheetTimeZone' || e.op === 'setValues');
    assert.deepEqual(actions.map((e) => e.sheet || e.op), ['setSpreadsheetTimeZone', RECORDS, MACHINES, MARKER]);
    assert.equal(actions[0].timeZone, 'Asia/Taipei');
    assert.equal(env.copy.getSpreadsheetTimeZone(), 'Asia/Taipei');
    assert.deepEqual(writes(env, env.source), []);
    assert.equal(env.source.getSpreadsheetTimeZone(), 'Asia/Taipei');
  }
});

test('試算表時區相同時照常同步，無須設定時區', () => {
  const env = setup({ sourceTimeZone: 'Asia/Tokyo', copyTimeZone: 'Asia/Tokyo' });
  assert.equal(env.ctx.syncCopy().synced, true);
  assert.equal(env.events.some((e) => e.op === 'setSpreadsheetTimeZone'), false);
});

test('正式表只有讀取呼叫，來源資料全在鎖內讀取，副本全在鎖外寫入', () => {
  const env = setup({ correctionRows: [correction('完成')] });
  env.ctx.syncCopy();
  assert.deepEqual(writes(env, env.source), []);
  const reads = env.events.filter((e) => e.spreadsheet === env.source && e.op === 'read');
  assert.deepEqual(reads.map((e) => e.sheet), [RECORDS, MACHINES, CORRECTIONS]);
  assert.ok(reads.every((e) => e.locked));
  assert.ok(writes(env).every((e) => !e.locked));
  assert.equal(env.log.guard.held, false);
});

test('重裝同步觸發器兩次只留下三個同步觸發器，保留其他觸發器', () => {
  const env = setup();
  const script = env.globals.ScriptApp;
  env.ctx.installSyncTriggers();
  env.ctx.installSyncTriggers();
  const triggers = script.getProjectTriggers();
  assert.deepEqual(triggers.map(({ getHandlerFunction, ...trigger }) => trigger), [
    { handler: 'syncCopy', event: 'time', minutes: 5 },
    { handler: 'syncCopyDaily', event: 'time', days: 1, hour: 3 },
    { handler: 'markCopyDirty', event: 'change', spreadsheet: env.source },
  ]);
  const other = script.newTrigger('otherHandler').timeBased().everyMinutes(10).create();
  env.ctx.installSyncTriggers();
  assert.equal(script.getProjectTriggers().length, 4);
  assert.ok(script.getProjectTriggers().includes(other));
});

test('onOpen 建立查閱副本選單並接上 syncNow', () => {
  const env = setup();
  env.ctx.onOpen();
  assert.deepEqual(env.log.menus, [{ name: '查閱副本', items: [{ label: '立即同步', handler: 'syncNow' }] }]);
  assert.equal(env.events.some((e) => e.write), false);
});

test('正式表只有標題、初次同步的副本原本為空時，成功寫入零筆', () => {
  const env = setup({ recordRows: [NEW_HEADERS], copySheets: [new FakeSheet('工作表1')] });
  env.ctx.prepareCopy();
  assert.equal(env.ctx.syncCopy().count, 0);
  assert.deepEqual(env.copy.getSheetByName(RECORDS).rows, [NEW_HEADERS]);
  assert.equal(metadata(env)[1], 0);
  assert.ok(writes(env, env.copy, RECORDS).every((e) => e.op !== 'setNumberFormat'));
});

test('紀錄未變而機台清單變動時重新同步', () => {
  const env = setup();
  env.ctx.syncCopy();
  const signature = env.props.SYNC_SIG;
  env.machines.rows[1][1] = '新區域';
  assert.equal(env.ctx.syncCopy().synced, true);
  assert.notEqual(env.props.SYNC_SIG, signature);
  assert.equal(env.copy.getSheetByName(MACHINES).rows[1][1], '新區域');
});

test('新增紀錄或最後一列的紀錄 ID 變動都會重新同步', () => {
  const env = setup();
  env.ctx.syncCopy();
  env.records.rows.push(record('row-2'));
  assert.equal(env.ctx.syncCopy().count, 2);
  env.records.rows[2][0] = 'reordered-id';
  assert.equal(env.ctx.syncCopy().synced, true);
});

test('更正紀錄列數或狀態變動時，即使檢查紀錄最後一列未變也會同步', () => {
  const env = setup({ correctionRows: [] });
  const corrections = env.source.getSheetByName(CORRECTIONS);
  env.ctx.syncCopy();
  corrections.rows.push(correction('完成'));
  assert.equal(env.ctx.syncCopy().synced, true);
  corrections.rows[1] = correction('已復原');
  assert.equal(env.ctx.syncCopy().synced, true);
  assert.equal(env.ctx.syncCopy().synced, false);
});
