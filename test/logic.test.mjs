import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const L = createRequire(import.meta.url)('../shared/logic.js');
import { uid } from './fakes/env.mjs';

const UUID = uid();
const ctx = () => ({
  machines: new Set(['H2', 'G1']),
  inspectors: new Set(['測試甲']),
  specs: L.latestSpecs([[new Date('2026-12-01T00:00:00Z'), 'abc-1', 1.5, 2.0]]).specs,
});
const input = (extra = {}) => ({
  recordId: UUID, machine: 'H2', inspector: '測試甲', category: '巡檢', product: 'ABC-1',
  mold: 'M1', tempUpper: '150', tempLower1: '148', tempLower2: '149', tempLower3: '150.5',
  thicknessMin: '1.8', thicknessMax: '1.9', defects: [], judgment: 'OK',
  clientTime: '2026-12-04T09:30:00+08:00', ...extra,
});
const fieldsOf = (r) => r.errors.map((e) => e.field);

test('常數：21 項外觀、25 欄標題', () => {
  assert.equal(L.DEFECTS.length, 21);
  assert.equal(new Set(L.DEFECTS).size, 21);
  assert.equal(L.RECORD_HEADERS.length, 25);
  assert.deepEqual(L.RECORD_HEADERS.slice(21), ['防爆膜最小值', '防爆膜最大值', '防爆膜下限', '防爆膜上限']);
  assert.deepEqual(L.LEGACY_RECORD_HEADERS_37, L.RECORD_HEADERS.slice(0, 21));
  assert.deepEqual(L.RECORD_HEADERS.slice(7, 15), ['上模溫度', '下模溫度1', '下模溫度2', '下模溫度3', '厚度最小值', '厚度最大值', '厚度下限', '厚度上限']);
  assert.equal(L.COL.judgment, 17);
  assert.equal(L.COL.serverTime, 1);
  assert.deepEqual(L.textColumns(), [1, 3, 4, 5, 6, 7, 17, 18, 19, 20, 21]);
  assert.deepEqual(L.CATEGORIES, ['首模', '巡檢']);
  assert.deepEqual(L.JUDGMENTS, ['OK', 'NG']);
  assert.equal(L.MAX_TEXT, 500);
});

// normalizeText
test('normalizeText：大小寫轉大寫', () => assert.equal(L.normalizeText('twg-10g'), 'TWG-10G'));
test('normalizeText：全形英數與符號轉半形', () => assert.equal(L.normalizeText('ＴＷＧ－１０Ｇ５ＢＹ１１－６'), 'TWG-10G5BY11-6'));
test('normalizeText：全形空白與前後空白', () => assert.equal(L.normalizeText('　 ab 　'), 'AB'));
test('normalizeText：非字串回傳空字串', () => {
  for (const v of [null, undefined, 5, {}, []]) assert.equal(L.normalizeText(v), '');
});
test('normalizeText：中文不變', () => assert.equal(L.normalizeText(' 品名 '), '品名'));

// A3 模號正規化
test('A3：三種模號寫法正規化後相同', () => {
  for (const s of ['twg-10g5by11-6', 'ＴＷＧ-10G5BY11-6', ' TWG-10G5BY11-6 ']) {
    const r = L.validateSubmission(input({ mold: s }), ctx());
    assert.equal(r.ok, true);
    assert.equal(r.value.mold, 'TWG-10G5BY11-6');
  }
});

// normalizeMachine
test('normalizeMachine：合法', () => {
  assert.equal(L.normalizeMachine(' h2 '), 'H2');
  assert.equal(L.normalizeMachine('Ｇ１'), 'G1');
  assert.equal(L.normalizeMachine('61'), '61');
});
test('normalizeMachine：非法回傳 null', () => {
  for (const s of ['', 'G1上', 'A-1', 'ABCDEFGHI', null, 5]) assert.equal(L.normalizeMachine(s), null);
});

// parseNumber
test('parseNumber：合法字串與數字', () => {
  assert.equal(L.parseNumber('1.80'), 1.8);
  assert.equal(L.parseNumber('１.８'), 1.8);
  assert.equal(L.parseNumber(' 2 '), 2);
  assert.equal(L.parseNumber(-5), -5);
  assert.equal(L.parseNumber('-5'), -5);
  assert.equal(L.parseNumber('－5'), -5);
  assert.equal(L.parseNumber(0), 0);
});
test('parseNumber：非法回傳 null', () => {
  for (const v of ['', '   ', '1e3', 'abc', NaN, Infinity, -Infinity, '1,5', '.5', '5.', '1.2.3', '+3', '0x10', null, undefined, true, 'Infinity', 'NaN']) {
    assert.equal(L.parseNumber(v), null, String(v));
  }
});

// latestSpecs
test('latestSpecs：同品名取時間戳記最新（亂序列）', () => {
  const r = L.latestSpecs([
    [new Date('2026-12-03T00:00:00Z'), 'A', 2, 3],
    [new Date('2026-12-01T00:00:00Z'), 'A', 1, 2],
    [new Date('2026-12-05T00:00:00Z'), 'A', 4, 5],
    [new Date('2026-12-02T00:00:00Z'), 'A', 9, 10],
  ]);
  assert.equal(r.specs.A.lower, 4);
  assert.equal(r.specs.A.upper, 5);
});
test('latestSpecs：時間相同取較後列', () => {
  const t = new Date('2026-12-01T00:00:00Z');
  const r = L.latestSpecs([[t, 'A', 1, 2], [t, 'A', 3, 4]]);
  assert.equal(r.specs.A.lower, 3);
});
test('latestSpecs：時間相同且最新者在前仍取後列（不被較舊列覆蓋）', () => {
  const r = L.latestSpecs([
    [new Date('2026-12-05T00:00:00Z'), 'A', 1, 2],
    [new Date('2026-12-01T00:00:00Z'), 'A', 3, 4],
  ]);
  assert.equal(r.specs.A.lower, 1);
});
test('latestSpecs：品名大小寫與全形視為同一品名', () => {
  const r = L.latestSpecs([
    [new Date('2026-12-01T00:00:00Z'), 'abc-1', 1, 2],
    [new Date('2026-12-02T00:00:00Z'), 'ＡＢＣ-1 ', 3, 4],
  ]);
  assert.deepEqual(Object.keys(r.specs), ['ABC-1']);
  assert.equal(r.specs['ABC-1'].lower, 3);
});
test('latestSpecs：略過壞列並回報列號與原因', () => {
  const d = new Date('2026-12-01T00:00:00Z');
  const r = L.latestSpecs([
    [d, '', 1, 2],
    [d, 'B', 'x', 2],
    [d, 'C', 1, ''],
    ['不是日期', 'D', 1, 2],
    [null, 'E', 1, 2],
    [d, 'OK1', 1, 2],
  ]);
  assert.deepEqual(Object.keys(r.specs), ['OK1']);
  assert.deepEqual(r.skipped.map((s) => s.row), [2, 3, 4, 5, 6]);
  assert.ok(r.skipped.every((s) => typeof s.reason === 'string' && s.reason.length > 0));
});
test('latestSpecs：壞的新列不蓋過好的舊列', () => {
  const r = L.latestSpecs([
    [new Date('2026-12-01T00:00:00Z'), 'A', 1, 2],
    [new Date('2026-12-09T00:00:00Z'), 'A', 'bad', 2],
  ]);
  assert.equal(r.specs.A.lower, 1);
  assert.equal(r.skipped.length, 1);
});
test('latestSpecs：下限 >= 上限標 invalid 但保留', () => {
  const d = new Date('2026-12-01T00:00:00Z');
  const r = L.latestSpecs([[d, 'A', 2, 2], [d, 'B', 3, 1], [d, 'C', 1, 2]]);
  assert.equal(r.specs.A.invalid, true);
  assert.equal(r.specs.B.invalid, true);
  assert.equal(r.specs.C.invalid, false);
  assert.equal(r.skipped.length, 0);
});
test('latestSpecs：Date 與字串時間戳記混用', () => {
  const r = L.latestSpecs([
    [new Date('2026-12-01T00:00:00Z'), 'A', 1, 2],
    ['2026-12-02T00:00:00Z', 'A', 3, 4],
    [new Date('2026-12-01T12:00:00Z'), 'A', 5, 6],
  ]);
  assert.equal(r.specs.A.lower, 3);
  assert.equal(r.specs.A.timestamp, '2026-12-02T00:00:00.000Z');
});
test('latestSpecs：上下限可為數字字串；空輸入', () => {
  const r = L.latestSpecs([[new Date('2026-12-01T00:00:00Z'), 'A', '1.5', '２.０']]);
  assert.equal(r.specs.A.lower, 1.5);
  assert.equal(r.specs.A.upper, 2);
  assert.deepEqual(L.latestSpecs([]), { specs: {}, skipped: [] });
});

// validateSubmission
test('validateSubmission：完整合法輸入', () => {
  const r = L.validateSubmission(input({ defects: ['塞孔', '針孔拉傷'] }), ctx());
  assert.equal(r.ok, true);
  assert.deepEqual(r.errors, []);
  assert.equal(r.value.product, 'ABC-1');
  assert.equal(r.value.thicknessMin, 1.8);
  assert.equal(r.value.thicknessMax, 1.9);
  assert.equal(r.value.tempLower2, 149);
  assert.deepEqual(r.value.defects, ['針孔拉傷', '塞孔']); // 依 DEFECTS 順序
});
test('A4：品名不在規格 → 拒絕', () => {
  const r = L.validateSubmission(input({ product: 'NOPE' }), ctx());
  assert.equal(r.ok, false);
  assert.deepEqual(fieldsOf(r), ['product']);
});
test('A4：人員不在啟用名單 → 拒絕（不正規化）', () => {
  for (const name of ['測試乙', '', ' 測試甲', undefined]) {
    const r = L.validateSubmission(input({ inspector: name }), ctx());
    assert.deepEqual(fieldsOf(r), ['inspector']);
  }
});
test('A4：機台不在清單 → 拒絕', () => {
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ machine: 'Z9' }), ctx())), ['machine']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ machine: undefined }), ctx())), ['machine']);
});
test('A4：品名為 constructor / __proto__ 不可繞過', () => {
  for (const p of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.deepEqual(fieldsOf(L.validateSubmission(input({ product: p }), ctx())), ['product']);
  }
});
test('A5：必填未填 → 錯誤指出欄位', () => {
  const r = L.validateSubmission({}, ctx());
  assert.equal(r.ok, false);
  for (const f of ['recordId', 'machine', 'inspector', 'category', 'product', 'mold', 'tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax', 'judgment', 'clientTime']) {
    assert.ok(fieldsOf(r).includes(f), f);
  }
  assert.ok(r.errors.every((e) => /[一-鿿]/.test(e.message)));
});
test('A5：數字欄非數字 → 錯誤', () => {
  for (const f of ['tempUpper', 'tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']) {
    for (const bad of ['abc', '', '1e3', NaN, null]) {
      assert.deepEqual(fieldsOf(L.validateSubmission(input({ [f]: bad }), ctx())), [f], f + String(bad));
    }
  }
});
test('A5：厚度須 > 0；溫度可為 0 或負', () => {
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ thicknessMin: 0 }), ctx())), ['thicknessMin']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ thicknessMax: '-1' }), ctx())), ['thicknessMax']);
  assert.equal(L.validateSubmission(input({ tempUpper: 0, tempLower1: '-3', tempLower2: 0, tempLower3: '-0.5' }), ctx()).ok, true);
});
test('A5：各必填檢查獨立（recordId、category、judgment、mold、clientTime）', () => {
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ recordId: 'abc' }), ctx())), ['recordId']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ recordId: uid('123e4567', '12d3') }), ctx())), ['recordId']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ category: '其他' }), ctx())), ['category']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ judgment: 'ok' }), ctx())), ['judgment']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ mold: '   ' }), ctx())), ['mold']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ mold: 'A'.repeat(51) }), ctx())), ['mold']);
  assert.equal(L.validateSubmission(input({ mold: 'A'.repeat(50) }), ctx()).ok, true);
  for (const t of ['昨天', '2026-12-04', '2026-13-45T00:00:00Z', 5, undefined]) {
    assert.deepEqual(fieldsOf(L.validateSubmission(input({ clientTime: t }), ctx())), ['clientTime'], String(t));
  }
});
test('A6：異常內容與處置措施可空白或省略（OK 與 NG）', () => {
  for (const j of ['OK', 'NG']) {
    const a = L.validateSubmission(input({ judgment: j, abnormal: '', measure: '' }), ctx());
    assert.equal(a.ok, true);
    const b = L.validateSubmission(input({ judgment: j }), ctx());
    assert.equal(b.ok, true);
    assert.equal(b.value.abnormal, '');
    assert.equal(b.value.measure, '');
  }
});
test('A6：異常內容去前後空白、超過 500 字拒絕', () => {
  assert.equal(L.validateSubmission(input({ abnormal: '  x  ' }), ctx()).value.abnormal, 'x');
  assert.equal(L.validateSubmission(input({ abnormal: 'a'.repeat(500) }), ctx()).ok, true);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ abnormal: 'a'.repeat(501) }), ctx())), ['abnormal']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ measure: 'a'.repeat(501) }), ctx())), ['measure']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ abnormal: 5 }), ctx())), ['abnormal']);
});
test('A7：外觀檢查可空、可複選、不可重複或不存在', () => {
  assert.deepEqual(L.validateSubmission(input({ defects: [] }), ctx()).value.defects, []);
  assert.deepEqual(L.validateSubmission(input({ defects: undefined }), ctx()).value.defects, []);
  assert.deepEqual(L.validateSubmission(input({ defects: ['壓料', '塞孔'] }), ctx()).value.defects, ['塞孔', '壓料']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ defects: ['塞孔', '塞孔'] }), ctx())), ['defects']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ defects: ['不存在'] }), ctx())), ['defects']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ defects: '塞孔' }), ctx())), ['defects']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ defects: [1] }), ctx())), ['defects']);
});
test('validateSubmission：非物件輸入', () => {
  for (const v of [null, undefined, 'x', 5, []]) assert.equal(L.validateSubmission(v, ctx()).ok, false);
});

// buildRecordRow
const spec = { lower: 1.5, upper: 2, timestamp: '2026-12-01T00:00:00.000Z' };
test('A7/A10：buildRecordRow 欄位順序、外觀以「、」連接、含規格快照', () => {
  const v = L.validateSubmission(input({ defects: ['塞孔', '針孔拉傷'], abnormal: '有', measure: '無' }), ctx()).value;
  const t = new Date('2026-12-04T02:00:00Z');
  const row = L.buildRecordRow(v, spec, t);
  assert.equal(row.length, L.RECORD_HEADERS.length);
  assert.deepEqual(row, [UUID, t, 'H2', '測試甲', '巡檢', 'M1', 'ABC-1', 150, 148, 149, 150.5, 1.8, 1.9, 1.5, 2,
    new Date('2026-12-01T00:00:00.000Z'), '針孔拉傷、塞孔', 'OK', '有', '無', '2026-12-04 09:30:00', '', '', '', '']);
});
test('A7：buildRecordRow 無外觀 → 空字串', () => {
  const v = L.validateSubmission(input(), ctx()).value;
  assert.equal(L.buildRecordRow(v, spec, new Date())[16], '');
});
test('公式注入：以 = + - @ 開頭的字串加 \'', () => {
  const v = L.validateSubmission(input({ mold: '=HYPERLINK("http://x")', abnormal: '+1', measure: '-2', }), ctx()).value;
  const row = L.buildRecordRow(v, spec, new Date());
  assert.equal(row[5], "'=HYPERLINK(\"HTTP://X\")"); // 模號已正規化為大寫
  assert.equal(row[18], "'+1");
  assert.equal(row[19], "'-2");
  const v2 = L.validateSubmission(input({ abnormal: '@SUM(1)' }), ctx()).value;
  assert.equal(L.buildRecordRow(v2, spec, new Date())[18], "'@SUM(1)");
});
test('公式注入：一般文字與數字不加 \'，負數保持數字', () => {
  const v = L.validateSubmission(input({ abnormal: 'a=b', tempLower1: '-5' }), ctx()).value;
  const row = L.buildRecordRow(v, spec, new Date());
  assert.equal(row[18], 'a=b');
  assert.equal(row[8], -5);
});

// zh-TW 時間戳記（視為 Asia/Taipei）
const tsOf = (s) => L.latestSpecs([[s, 'A', 1, 2]]).specs.A?.timestamp;
test('latestSpecs：zh-TW 下午／上午時間戳記', () => {
  assert.equal(tsOf('2026/12/4 下午 1:54:05'), '2026-12-04T05:54:05.000Z');
  assert.equal(tsOf('2026/12/04 上午 09:05:00'), '2026-12-04T01:05:00.000Z');
  assert.equal(tsOf('２０２６/12/04 上午 9:05'), '2026-12-04T01:05:00.000Z');
});
test('latestSpecs：上午 12 點為 0 點、下午 12 點為正午', () => {
  assert.equal(tsOf('2026/12/04 上午 12:00:00'), '2026-12-03T16:00:00.000Z');
  assert.equal(tsOf('2026/12/04 下午 12:30:00'), '2026-12-04T04:30:00.000Z');
  assert.equal(tsOf('2026/12/04 下午 11:59:59'), '2026-12-04T15:59:59.000Z');
});
test('latestSpecs：24 小時制字串視為台北時間；ISO 仍照 Date.parse', () => {
  assert.equal(tsOf('2026/12/04 13:54:05'), '2026-12-04T05:54:05.000Z');
  assert.equal(tsOf('2026-12-04T01:00:00Z'), '2026-12-04T01:00:00.000Z');
});
test('latestSpecs：zh-TW 無效時間略過（2/30、上午 13 點、分鐘 60）', () => {
  for (const s of ['2026/02/30 上午 1:00:00', '2026/12/04 上午 13:00:00', '2026/12/04 上午 0:30:00', '2026/12/04 上午 1:60:00']) {
    const r = L.latestSpecs([[s, 'A', 1, 2]]);
    assert.deepEqual(Object.keys(r.specs), [], s);
    assert.equal(r.skipped.length, 1);
  }
});
test('latestSpecs：zh-TW 字串與 Date 混用比較新舊', () => {
  const r = L.latestSpecs([
    ['2026/12/4 下午 1:54:05', 'A', 1, 2],
    [new Date('2026-12-04T05:54:04Z'), 'A', 3, 4],
    ['2026/12/04 上午 09:05:00', 'A', 5, 6],
  ]);
  assert.equal(r.specs.A.lower, 1);
});

// 控制字元
test('控制字元：模號拒絕 C0/C1、零寬、雙向控制字元、換行', () => {
  for (const c of ['\u0000', '\u0007', '\t', '\n', '\u007F', '\u0085', '​', '‌', '‍', '﻿', '‪', '‮', '⁦', '⁩']) {
    assert.deepEqual(fieldsOf(L.validateSubmission(input({ mold: 'AB' + c + 'C' }), ctx())), ['mold'], JSON.stringify(c));
    assert.deepEqual(fieldsOf(L.validateSubmission(input({ mold: 'ABC' + c }), ctx())), ['mold'], JSON.stringify(c));
  }
});
test('控制字元：異常內容與處置措施拒絕控制／不可見字元，但允許 \\n 與 \\r\\n', () => {
  for (const f of ['abnormal', 'measure']) {
    for (const c of ['\u0000', '\u0007', '\t', '\u000B', '\u007F', '\u009F', '​', '‍', '﻿', '‪', '‮', '⁦', '⁩']) {
      assert.deepEqual(fieldsOf(L.validateSubmission(input({ [f]: 'a' + c + 'b' }), ctx())), [f], f + JSON.stringify(c));
    }
    assert.equal(L.validateSubmission(input({ [f]: '第一行\n第二行' }), ctx()).value[f], '第一行\n第二行');
    assert.equal(L.validateSubmission(input({ [f]: '第一行\r\n第二行' }), ctx()).value[f], '第一行\r\n第二行');
  }
});
test('控制字元：正常中文、全形空白與一般符號不受影響', () => {
  assert.equal(L.validateSubmission(input({ mold: 'A　B', abnormal: '針孔「異常」（2處）' }), ctx()).ok, true);
});
test('A3：模號中間的全形空白轉半形空白', () => {
  assert.equal(L.validateSubmission(input({ mold: 'ab　cd' }), ctx()).value.mold, 'AB CD');
});
test('buildRecordRow：規格時間戳記 ISO 字串轉為 Date', () => {
  const v = L.validateSubmission(input(), ctx()).value;
  const row = L.buildRecordRow(v, { lower: 1, upper: 2, timestamp: '2026-12-03T01:00:00.000Z' }, new Date());
  assert.equal(Object.prototype.toString.call(row[15]), '[object Date]');
  assert.equal(row[15].toISOString(), '2026-12-03T01:00:00.000Z');
});

test('latestSpecs：zh-TW 日期與上午／下午之間接受任何空白（含 U+00A0、U+202F）與前後空白', () => {
  const want = '2026-12-04T05:54:05.000Z';
  for (const sp of [' ', '  ', ' ', ' ', '　', '\t']) {
    assert.equal(tsOf('2026/12/4' + sp + '下午 1:54:05'), want, JSON.stringify(sp));
    assert.equal(tsOf('2026/12/4' + sp + '下午' + sp + '1:54:05'), want, JSON.stringify(sp));
  }
  assert.equal(tsOf('  2026/12/4 下午 1:54:05  '), want);
  assert.equal(tsOf('  2026/12/04 13:54:05  '), want);
});

// ---------- findRecent（2.1 期） ----------
const NOW_MS = Date.parse('2026-12-05T02:00:00Z');
const recRow = (over = {}) => {
  const o = { ageMs: 3 * 60000, machine: 'H2', inspector: '測試甲', category: '巡檢', mold: 'M1', product: 'ABC-1', judgment: 'OK', time: undefined, ...over };
  const row = new Array(21).fill('');
  row[1] = o.time !== undefined ? o.time : new Date(NOW_MS - o.ageMs);
  row[2] = o.machine; row[3] = o.inspector; row[4] = o.category; row[5] = o.mold; row[6] = o.product; row[17] = o.judgment;
  return row;
};
const FR = (rows, m = 'H2') => L.findRecent(rows, m, NOW_MS, L.RECENT_MINUTES);

test('RECENT_MINUTES 為 5', () => { assert.equal(L.RECENT_MINUTES, 5); });
test('findRecent：空陣列與非陣列回 []', () => {
  assert.deepEqual(FR([]), []);
  assert.deepEqual(FR(undefined), []);
  assert.deepEqual(FR(null), []);
});
test('findRecent：5 分鐘內回傳完整欄位，minutesAgo 無條件捨去', () => {
  const r = FR([recRow({ ageMs: 3 * 60000 + 59000 })]);
  assert.deepEqual(r, [{ minutesAgo: 3, category: '巡檢', inspector: '測試甲', mold: 'M1', product: 'ABC-1', judgment: 'OK' }]);
});
test('findRecent：剛好 5 分鐘（含）算，超過 1 毫秒不算', () => {
  assert.equal(FR([recRow({ ageMs: 5 * 60000 })]).length, 1);
  assert.equal(FR([recRow({ ageMs: 5 * 60000 })])[0].minutesAgo, 5);
  assert.equal(FR([recRow({ ageMs: 5 * 60000 + 1 })]).length, 0);
  assert.equal(FR([recRow({ ageMs: 6 * 60000 })]).length, 0);
});
test('findRecent：未來時間 ≤ 1 分鐘算（minutesAgo 0），> 1 分鐘不算', () => {
  const r = FR([recRow({ ageMs: -30000 })]);
  assert.equal(r.length, 1);
  assert.equal(r[0].minutesAgo, 0);
  assert.equal(FR([recRow({ ageMs: -60000 })]).length, 1);
  assert.equal(FR([recRow({ ageMs: -60001 })]).length, 0);
});
test('findRecent：伺服器時間不是 Date（字串、數字、空白、無效 Date）一律略過', () => {
  const t = new Date(NOW_MS - 60000);
  assert.equal(FR([recRow({ time: t.toISOString() }), recRow({ time: t.getTime() }), recRow({ time: '' }), recRow({ time: new Date('x') })]).length, 0);
});
test('findRecent：別台機台不算；機台大小寫與全形視為同台；數字機台', () => {
  assert.equal(FR([recRow({ machine: 'G1' })]).length, 0);
  assert.equal(FR([recRow({ machine: 'h2' })]).length, 1);
  assert.equal(FR([recRow({ machine: 'Ｈ２' })]).length, 1);
  assert.equal(FR([recRow({ machine: 61 })], '61').length, 1);
});
test('findRecent：同模號多筆只取最新一筆（大小寫、全形視為同模號）', () => {
  const r = FR([recRow({ ageMs: 4 * 60000, mold: 'M1', judgment: 'NG' }), recRow({ ageMs: 1 * 60000, mold: 'ｍ1', judgment: 'OK' }), recRow({ ageMs: 2 * 60000, mold: 'M1' })]);
  assert.equal(r.length, 1);
  assert.equal(r[0].minutesAgo, 1);
  assert.equal(r[0].judgment, 'OK');
});
test('findRecent：3 個模號只回 2 筆，新到舊', () => {
  const r = FR([recRow({ ageMs: 4 * 60000, mold: 'A' }), recRow({ ageMs: 1 * 60000, mold: 'B' }), recRow({ ageMs: 2 * 60000, mold: 'C' })]);
  assert.deepEqual(r.map((x) => x.mold), ['B', 'C']);
});
test('findRecent：同一時間以較後的列為準', () => {
  const r = FR([recRow({ mold: 'A', inspector: '先' }), recRow({ mold: 'A', inspector: '後' })]);
  assert.equal(r[0].inspector, '後');
});
test('findRecent：還原 escapeCell 的前導 \'', () => {
  const r = FR([recRow({ mold: "'-12", inspector: "'=甲", product: "'+X", category: "'@y", judgment: 'OK' })]);
  assert.equal(r[0].mold, '-12');
  assert.equal(r[0].inspector, '=甲');
  assert.equal(r[0].product, '+X');
  assert.equal(r[0].category, '@y');
  assert.equal(FR([recRow({ mold: "'ABC" })])[0].mold, "'ABC"); // 不是 escapeCell 造成的 ' 不動
});
test('findRecent：與 buildRecordRow 往返（escapeCell 後再還原）', () => {
  const v = L.validateSubmission(input({ mold: '-5' }), ctx()).value;
  const row = L.buildRecordRow(v, { lower: 1, upper: 2, timestamp: '2026-12-03T01:00:00.000Z' }, new Date(NOW_MS - 60000));
  assert.equal(row[5], "'-5");
  assert.equal(FR([row])[0].mold, '-5');
});

// ---------- 2.2 期：clientTimeText ----------
test('clientTimeText：UTC 加 8 小時、補零', () => {
  assert.equal(L.clientTimeText('2026-12-05T01:42:22.118Z'), '2026-12-05 09:42:22');
  assert.equal(L.clientTimeText('2026-01-02T00:03:04Z'), '2026-01-02 08:03:04');
});
test('clientTimeText：跨日、跨月、跨年', () => {
  assert.equal(L.clientTimeText('2026-12-05T16:30:00Z'), '2026-12-06 00:30:00');
  assert.equal(L.clientTimeText('2026-12-31T16:00:00Z'), '2027-01-01 00:00:00');
  assert.equal(L.clientTimeText('2026-02-28T23:59:59Z'), '2026-03-01 07:59:59');
});
test('clientTimeText：帶 +08:00 的輸入（同一時刻）、其他時區', () => {
  assert.equal(L.clientTimeText('2026-12-05T09:42:22+08:00'), '2026-12-05 09:42:22');
  assert.equal(L.clientTimeText('2026-12-05T00:00:00+09:00'), '2026-12-04 23:00:00');
});
test('clientTimeText：無法解析或非字串回原值', () => {
  assert.equal(L.clientTimeText('不是時間'), '不是時間');
  assert.equal(L.clientTimeText(''), '');
  assert.equal(L.clientTimeText(undefined), undefined);
});
test('buildRecordRow：最後一欄是台灣時間文字，不是 ISO', () => {
  const v = L.validateSubmission(input({ clientTime: '2026-12-05T01:42:22.118Z' }), ctx()).value;
  const row = L.buildRecordRow(v, spec, new Date());
  assert.equal(row[20], '2026-12-05 09:42:22');
  assert.ok(!/Z$/.test(row[20]));
});
test('validateSubmission：clientTime 仍要求 ISO 8601', () => {
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ clientTime: '2026-12-05 09:42:22' }), ctx())), ['clientTime']);
  assert.equal(L.validateSubmission(input({ clientTime: '2026-12-05T01:42:22Z' }), ctx()).ok, true);
});

// ---------- 2.2 期：validateSpecAdd ----------
const RID = uid('323e4567');
const specCtx = (extraSpecs = [], inspectors = ['測試甲']) => ({
  inspectors: new Set(inspectors),
  specs: L.latestSpecs([
    [new Date('2026-12-04T00:00:00Z'), 'TEST-A100', 1.75, 1.95],
    [new Date('2026-12-01T00:00:00Z'), '舊品名 中文', 1, 2],
    [new Date('2026-12-01T00:00:00Z'), 'OLD PRODUCT', 1, 2],
    ...extraSpecs,
  ]).specs,
});
const specIn = (extra = {}) => ({
  action: 'addSpec', requestId: RID, product: 'NEW-1', lower: '1.1', upper: '1.3', registrant: '測試甲', confirmUpdate: false, ...extra,
});
test('validateSpecAdd：新品名通過，value 正規化、updated=false', () => {
  const r = L.validateSpecAdd(specIn({ product: ' ｎｅｗ-1 ' }), specCtx());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value, { requestId: RID, product: 'NEW-1', lower: 1.1, upper: 1.3, membrane: null, registrant: '測試甲', updated: false, reenabled: false });
  assert.equal(r.existing, null);
  assert.deepEqual(r.warnings, []);
});
test('validateSpecAdd：requestId 格式', () => {
  for (const bad of [undefined, '', 'abc', 123, RID.slice(1)]) {
    assert.deepEqual(fieldsOf(L.validateSpecAdd(specIn({ requestId: bad }), specCtx())), ['requestId'], String(bad));
  }
  assert.equal(L.validateSpecAdd(specIn({ requestId: RID.toUpperCase() }), specCtx()).value.requestId, RID);
});
test('validateSpecAdd：PRODUCT_RE 允許與拒絕', () => {
  for (const ok of ['A', '0', 'AB-1_2.3/4(5)', 'A'.repeat(40), 'twg-12h8']) {
    assert.equal(L.validateSpecAdd(specIn({ product: ok }), specCtx()).ok, true, ok);
  }
  for (const bad of ['', '   ', '-A', '_A', 'A B', 'A'.repeat(41), '中文', 'A+B', '=1+1', '<img onerror=x>', 'A,B', 'A​B', 'A\nB', null, 5]) {
    const r = L.validateSpecAdd(specIn({ product: bad }), specCtx());
    assert.deepEqual(fieldsOf(r), ['product'], JSON.stringify(bad));
    assert.match(r.errors[0].message, /品名只能用英數字/);
  }
});
test('validateSpecAdd：全形與小寫正規化後套規則（全形英數可通過）', () => {
  const r = L.validateSpecAdd(specIn({ product: 'ＴＷＧ－１２ｈ８' }), specCtx());
  assert.equal(r.ok, true);
  assert.equal(r.value.product, 'TWG-12H8');
});
test('validateSpecAdd：既有中文或含空白的舊品名可更新（需確認）；同字串當新品名被拒', () => {
  const upd = L.validateSpecAdd(specIn({ product: '舊品名 中文', confirmUpdate: true }), specCtx());
  assert.equal(upd.ok, true);
  assert.equal(upd.value.product, '舊品名 中文');
  assert.equal(upd.value.updated, true);
  assert.equal(L.validateSpecAdd(specIn({ product: 'old product', confirmUpdate: true }), specCtx()).ok, true);
  const fresh = L.validateSpecAdd(specIn({ product: '另一個 中文' }), specCtx());
  assert.deepEqual(fieldsOf(fresh), ['product']);
});
test('validateSpecAdd：既有品名例外只放寬 PRODUCT_RE，仍擋控制字元與超過 60 字', () => {
  const longName = 'L'.repeat(61);
  const bad = L.validateSpecAdd(specIn({ product: 'X​Y', confirmUpdate: true }), specCtx([[new Date('2026-12-01T00:00:00Z'), 'X​Y', 1, 2]]));
  assert.ok(fieldsOf(bad).includes('product'));
  const lg = L.validateSpecAdd(specIn({ product: longName, confirmUpdate: true }), specCtx([[new Date('2026-12-01T00:00:00Z'), longName, 1, 2]]));
  assert.ok(fieldsOf(lg).includes('product'));
  const ok60 = 'L'.repeat(60);
  assert.equal(L.validateSpecAdd(specIn({ product: ok60, confirmUpdate: true }), specCtx([[new Date('2026-12-01T00:00:00Z'), ok60, 1, 2]])).ok, true);
});
test('validateSpecAdd：已存在且未確認 → confirmUpdate 錯誤並附 existing（最新規格）', () => {
  const r = L.validateSpecAdd(specIn({ product: 'test-a100' }), specCtx());
  assert.equal(r.ok, false);
  assert.deepEqual(fieldsOf(r), ['confirmUpdate']);
  assert.equal(r.value, null);
  assert.equal(r.existing.product, 'TEST-A100');
  assert.equal(r.existing.lower, 1.75);
  assert.equal(r.existing.upper, 1.95);
  assert.equal(r.existing.timestamp, '2026-12-04T00:00:00.000Z');
  for (const c of [false, undefined, 'true', 1, null]) {
    assert.deepEqual(fieldsOf(L.validateSpecAdd(specIn({ product: 'TEST-A100', confirmUpdate: c }), specCtx())), ['confirmUpdate'], String(c));
  }
});
test('validateSpecAdd：已存在且 confirmUpdate=true → 通過，updated=true', () => {
  const r = L.validateSpecAdd(specIn({ product: 'TEST-A100', lower: 1.8, upper: 2, confirmUpdate: true }), specCtx());
  assert.equal(r.ok, true);
  assert.equal(r.value.updated, true);
  assert.deepEqual(r.warnings, []);
});
test('validateSpecAdd：變動超過 20% 附 warnings（上下限任一、邊界不含 20%）', () => {
  const w = (lower, upper) => L.validateSpecAdd(specIn({ product: 'TEST-A100', lower, upper, confirmUpdate: true }), specCtx());
  assert.deepEqual(w(1.75, 2.5).warnings, ['厚度規格變動超過 20%']); // 上限 +28%
  assert.deepEqual(w(1.2, 1.95).warnings, ['厚度規格變動超過 20%']); // 下限 -31%
  assert.deepEqual(w(1.8, 2).warnings, []);
  assert.equal(w(1.75, 2.34).warnings.length, 0); // 上限 +20%（不含）
  assert.equal(w(1.75, 2.35).warnings.length, 1);
  assert.equal(L.validateSpecAdd(specIn({ product: 'NEW-1' }), specCtx()).warnings.length, 0);
  assert.equal(L.SPEC_CHANGE_WARN_RATIO, 0.2);
});
test('validateSpecAdd：上下限規則', () => {
  const f = (lower, upper) => fieldsOf(L.validateSpecAdd(specIn({ lower, upper }), specCtx()));
  assert.deepEqual(f('abc', '2'), ['lower']);
  assert.deepEqual(f('1', ''), ['upper']);
  assert.deepEqual(f('0', '2'), ['lower']);
  assert.deepEqual(f('-1', '2'), ['lower']);
  assert.deepEqual(f('2', '2'), ['lower', 'upper']); // 下限必須小於上限（等於也不行）
  assert.deepEqual(f('3', '2'), ['lower', 'upper']);
  assert.deepEqual(f('1', '50.001'), ['upper']);
  assert.deepEqual(f('1.2345', '2'), ['lower']);
  assert.deepEqual(f('1', '2.0001'), ['upper']);
  assert.deepEqual(f('1', '50'), []);
  assert.deepEqual(f('0.001', '50'), []);
  assert.deepEqual(f('１．２５', '２．５'), []); // 全形
  assert.deepEqual(f(1.1, 1.3), []);
  assert.deepEqual(f('1e1', '20'), ['lower']);
  assert.deepEqual(f(NaN, Infinity), ['lower', 'upper']);
});
test('validateSpecAdd：登錄人員必須啟用', () => {
  assert.deepEqual(fieldsOf(L.validateSpecAdd(specIn({ registrant: '測試乙' }), specCtx())), ['registrant']);
  assert.deepEqual(fieldsOf(L.validateSpecAdd(specIn({ registrant: '' }), specCtx())), ['registrant']);
  assert.deepEqual(fieldsOf(L.validateSpecAdd(specIn({ registrant: undefined }), specCtx())), ['registrant']);
  assert.deepEqual(fieldsOf(L.validateSpecAdd(specIn(), { specs: {} })), ['registrant']);
});
test('validateSpecAdd：非物件輸入、同時多項錯誤', () => {
  for (const bad of [null, undefined, 'x', [], 5]) assert.equal(L.validateSpecAdd(bad, specCtx()).ok, false);
  const r = L.validateSpecAdd({}, specCtx());
  assert.deepEqual(fieldsOf(r).sort(), ['lower', 'product', 'registrant', 'requestId', 'upper']);
});
test('buildSpecRow：8 欄（狀態留空、防爆膜空白）、Date、escapeCell', () => {
  const t = new Date('2026-12-05T01:00:00Z');
  const row = L.buildSpecRow({ product: 'NEW-1', lower: 1.1, upper: 1.3, registrant: '測試甲' }, t);
  assert.equal(row.length, 8);
  assert.equal(row[0], t);
  assert.deepEqual(row.slice(1), ['NEW-1', 1.1, 1.3, '測試甲', '', '', '']);
  const inj = L.buildSpecRow({ product: '=1+1', lower: 1, upper: 2, registrant: '+x' }, t);
  assert.equal(inj[1], "'=1+1");
  assert.equal(inj[4], "'+x");
});
test('latestSpecs：第 5 欄（登錄人員）不影響；表單的 Twg-12h8 與本系統 TWG-12H8 合併取較新', () => {
  const r = L.latestSpecs([
    [new Date('2026-12-01T00:00:00Z'), 'Twg-12h8', 1, 2],
    [new Date('2026-12-05T00:00:00Z'), 'TWG-12H8', 1.1, 1.3, '測試甲'],
  ]);
  assert.deepEqual(Object.keys(r.specs), ['TWG-12H8']);
  assert.equal(r.specs['TWG-12H8'].lower, 1.1);
  assert.equal(r.skipped.length, 0);
});

// ---------- 2.3 期：naturalCompare、recentProducts ----------
const sortNat = (a) => [...a].sort(L.naturalCompare);
test('naturalCompare：A20 在 A100 前；TEST 在 TEST-A100 前；大小寫不影響；純字母', () => {
  assert.ok(L.naturalCompare('A20', 'A100') < 0);
  assert.ok(L.naturalCompare('A100', 'A20') > 0);
  assert.ok(L.naturalCompare('TEST', 'TEST-A100') < 0);
  assert.ok(L.naturalCompare('test-a20', 'TEST-A100') < 0);
  assert.equal(L.naturalCompare('abc', 'ABC') === 0 || Math.abs(L.naturalCompare('abc', 'ABC')) === 1, true);
  assert.ok(L.naturalCompare('ABC', 'ABD') < 0);
  assert.ok(L.naturalCompare('B', 'a') > 0);
  assert.equal(L.naturalCompare('X1', 'X1'), 0);
  assert.deepEqual(sortNat(['A100', 'A3', 'A20', 'B1', 'A3-2', 'a1']), ['a1', 'A3', 'A3-2', 'A20', 'A100', 'B1']);
});
test('naturalCompare：前導 0、全形數字、多段數字、非字串', () => {
  assert.ok(L.naturalCompare('A02', 'A10') < 0);
  assert.ok(L.naturalCompare('A１０', 'A9') > 0); // 全形先正規化
  assert.ok(L.naturalCompare('X1-20', 'X1-100') < 0);
  assert.ok(L.naturalCompare('X2-1', 'X10-1') < 0);
  assert.doesNotThrow(() => L.naturalCompare(undefined, null));
});

function rpRow(over = {}) {
  const row = new Array(21).fill('');
  row[1] = over.time === undefined ? new Date('2026-12-05T01:00:00Z') : over.time;
  row[2] = over.machine === undefined ? 'H2' : over.machine;
  row[6] = over.product === undefined ? 'ABC-1' : over.product;
  return row;
}
test('recentProducts：只取該機台，新到舊，不重複，限制筆數，不限時間窗', () => {
  const rows = [
    rpRow({ time: new Date('2026-01-01T00:00:00Z'), product: 'OLD-1' }),
    rpRow({ time: new Date('2026-12-05T01:00:00Z'), product: 'P-1' }),
    rpRow({ time: new Date('2026-12-05T02:00:00Z'), product: 'OTHER', machine: 'G1' }),
    rpRow({ time: new Date('2026-12-05T03:00:00Z'), product: 'P-2' }),
    rpRow({ time: new Date('2026-12-05T04:00:00Z'), product: 'p-1' }),
    rpRow({ time: new Date('2026-12-05T05:00:00Z'), product: 'P-3' }),
  ];
  const r = L.recentProducts(rows, 'H2', 3);
  assert.deepEqual(r.map((x) => x.product), ['P-3', 'p-1', 'P-2']);
  assert.equal(r[0].timestamp, '2026-12-05T05:00:00.000Z');
  assert.deepEqual(L.recentProducts(rows, 'H2', 10).map((x) => x.product), ['P-3', 'p-1', 'P-2', 'OLD-1']);
  assert.deepEqual(L.recentProducts(rows, 'G1', 3).map((x) => x.product), ['OTHER']);
  assert.equal(L.recentProducts(rows, 'H2', 1).length, 1);
});
test('recentProducts：機台大小寫與全形正規化；同一時間以較後的列為新', () => {
  const t = new Date('2026-12-05T01:00:00Z');
  const rows = [rpRow({ time: t, machine: 'ｈ２', product: 'A' }), rpRow({ time: t, machine: 'h2', product: 'B' })];
  assert.deepEqual(L.recentProducts(rows, 'H2', 3).map((x) => x.product), ['B', 'A']);
  assert.deepEqual(L.recentProducts(rows, 'ｈ２', 3).map((x) => x.product), ['B', 'A']);
});
test('recentProducts：空資料、壞列、無效時間、空品名、無效機台、公式跳脫還原', () => {
  assert.deepEqual(L.recentProducts([], 'H2', 3), []);
  assert.deepEqual(L.recentProducts(undefined, 'H2', 3), []);
  assert.deepEqual(L.recentProducts([null, 'x', [], rpRow({ time: 'not-date' }), rpRow({ time: new Date('x') }), rpRow({ product: '  ' })], 'H2', 3), []);
  assert.deepEqual(L.recentProducts([rpRow()], '???', 3), []);
  assert.deepEqual(L.recentProducts([rpRow()], 'H2', 0), []);
  assert.deepEqual(L.recentProducts([rpRow({ product: "'=1+1" })], 'H2', 3).map((x) => x.product), ['=1+1']);
});

// ---------- 3.2 期：下模溫度 3 點、厚度最小值／最大值 ----------
const V = (extra) => L.validateSubmission(input(extra), ctx());
const msgOf = (r, f) => (r.errors.find((e) => e.field === f) || {}).message;

test('3.2 下模溫度 1/2/3：各自必填，錯誤鍵為各自欄位名（缺任何一點都不能通過）', () => {
  for (const f of ['tempLower1', 'tempLower2', 'tempLower3']) {
    for (const bad of [undefined, '', null, 'abc']) {
      const r = V({ [f]: bad });
      assert.equal(r.ok, false, f + String(bad));
      assert.deepEqual(fieldsOf(r), [f]);
    }
  }
  assert.deepEqual(fieldsOf(V({ tempLower1: '', tempLower2: '', tempLower3: '' })), ['tempLower1', 'tempLower2', 'tempLower3']);
});
test('3.2 下模溫度：數字規則同上模（0、負數、全形、小數可）', () => {
  const r = V({ tempLower1: '０', tempLower2: '-3', tempLower3: '150.25' });
  assert.equal(r.ok, true);
  assert.deepEqual([r.value.tempLower1, r.value.tempLower2, r.value.tempLower3], [0, -3, 150.25]);
});
test('3.2 厚度：邊界 0、負數、50、50.001', () => {
  assert.deepEqual(fieldsOf(V({ thicknessMin: 0 })), ['thicknessMin']);
  assert.deepEqual(fieldsOf(V({ thicknessMin: '-1' })), ['thicknessMin']);
  assert.deepEqual(fieldsOf(V({ thicknessMax: 0 })), ['thicknessMax']);
  assert.equal(V({ thicknessMin: 50, thicknessMax: 50 }).ok, true);
  const over = V({ thicknessMin: 1, thicknessMax: '50.001' });
  assert.deepEqual(fieldsOf(over), ['thicknessMax']);
  assert.equal(msgOf(over, 'thicknessMax'), '厚度不得超過 50 mm，請確認小數點');
  const overMin = V({ thicknessMin: '60', thicknessMax: '61' });
  assert.deepEqual(fieldsOf(overMin).sort(), ['thicknessMax', 'thicknessMin']);
  assert.equal(msgOf(overMin, 'thicknessMin'), '厚度不得超過 50 mm，請確認小數點');
});
test('3.2 厚度：小數位數最多 3 位（最小值與最大值都檢查）', () => {
  assert.equal(V({ thicknessMin: '1.234', thicknessMax: '1.235' }).ok, true);
  assert.deepEqual(fieldsOf(V({ thicknessMin: '1.2345' })), ['thicknessMin']);
  assert.deepEqual(fieldsOf(V({ thicknessMax: '1.9999' })), ['thicknessMax']);
});
test('3.2 厚度：最小值 ≤ 最大值（相等可；大於時錯誤鍵為 thicknessMax）', () => {
  assert.equal(V({ thicknessMin: '1.8', thicknessMax: '1.8' }).ok, true);
  const r = V({ thicknessMin: '2.0', thicknessMax: '1.9' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, [{ field: 'thicknessMax', message: '最小值不能大於最大值' }]);
  assert.equal(L.MIN_GT_MAX_MESSAGE, '最小值不能大於最大值');
});
test('3.2 厚度：min、max 任一缺少只報缺的那一格，不另報大小關係', () => {
  assert.deepEqual(fieldsOf(V({ thicknessMin: '' })), ['thicknessMin']);
  assert.deepEqual(fieldsOf(V({ thicknessMax: undefined })), ['thicknessMax']);
});
test('3.2 新格式 payload 的 value 與 buildRecordRow：長度 25、順序正確、不含舊鍵', () => {
  const r = V();
  assert.equal(r.value.tempLower, undefined);
  assert.equal(r.value.thickness, undefined);
  const row = L.buildRecordRow(r.value, spec, new Date('2026-12-04T02:00:00Z'));
  assert.equal(row.length, 25);
  assert.deepEqual(row.slice(7, 15), [150, 148, 149, 150.5, 1.8, 1.9, 1.5, 2]);
});

// 舊格式相容
const legacyInput = (extra = {}) => {
  const o = input({ tempLower: '148', thickness: '1.8', ...extra });
  for (const k of ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']) delete o[k];
  return o;
};
test('3.2 舊格式（5 個新鍵都不存在）：tempLower → 下模溫度1、thickness → 厚度最小值，其餘留空，不捏造最大值', () => {
  const r = L.validateSubmission(legacyInput(), ctx());
  assert.equal(r.ok, true);
  assert.equal(r.value.tempLower1, 148);
  assert.equal(r.value.thicknessMin, 1.8);
  assert.equal(r.value.thicknessMax, undefined);
  assert.equal(r.value.tempLower2, undefined);
  const row = L.buildRecordRow(r.value, spec, new Date());
  assert.equal(row.length, 25);
  assert.deepEqual(row.slice(7, 15), [150, 148, '', '', 1.8, '', 1.5, 2]);
});
test('3.2 舊格式只有 tempLower 或只有 thickness 也算舊格式（缺的那個報舊鍵錯誤）', () => {
  const a = legacyInput(); delete a.thickness;
  assert.deepEqual(fieldsOf(L.validateSubmission(a, ctx())), ['thickness']);
  const b = legacyInput(); delete b.tempLower;
  assert.deepEqual(fieldsOf(L.validateSubmission(b, ctx())), ['tempLower']);
});
test('3.2 舊格式仍驗證原規則：數字、厚度 > 0；不套用 ≤50、小數位數、min/max', () => {
  assert.deepEqual(fieldsOf(L.validateSubmission(legacyInput({ tempLower: 'x' }), ctx())), ['tempLower']);
  assert.deepEqual(fieldsOf(L.validateSubmission(legacyInput({ thickness: 0 }), ctx())), ['thickness']);
  assert.deepEqual(fieldsOf(L.validateSubmission(legacyInput({ thickness: '-2' }), ctx())), ['thickness']);
  assert.equal(L.validateSubmission(legacyInput({ thickness: '60.12345' }), ctx()).ok, true);
});
test('3.2 新舊混雜（有任何新欄位）：以新格式驗證，舊鍵忽略', () => {
  for (const k of ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']) {
    const o = legacyInput();
    o[k] = k.startsWith('temp') ? '150' : '1.8';
    const r = L.validateSubmission(o, ctx());
    assert.equal(r.ok, false, k);
    assert.ok(!fieldsOf(r).includes('tempLower') && !fieldsOf(r).includes('thickness'), k);
    assert.ok(fieldsOf(r).length >= 4, k); // 其餘新欄位都缺
  }
  const full = input({ tempLower: 'abc', thickness: '-9' }); // 新欄位齊全、舊鍵是垃圾 → 忽略
  assert.equal(L.validateSubmission(full, ctx()).ok, true);
});
test('3.2 完全沒有新舊任一欄位 → 以新格式驗證（5 個欄位都報缺）', () => {
  const o = input();
  for (const k of ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']) delete o[k];
  assert.deepEqual(fieldsOf(L.validateSubmission(o, ctx())), ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']);
});

// 欄位索引由標題推導
test('3.2 findRecent／recentProducts：用新版列資料，判定等欄位讀對（不依賴寫死欄號）', () => {
  const row = new Array(21).fill('');
  row[1] = new Date(NOW_MS - 60000);
  row[2] = 'H2'; row[3] = '測試甲'; row[4] = '首模'; row[5] = 'M9'; row[6] = 'ABC-1';
  row[13] = 1.5; row[14] = 2.1; // 厚度下限／上限：舊版 r[14] 是判定，不可誤讀
  row[17] = 'NG';
  const r = FR([row]);
  assert.equal(r.length, 1);
  assert.deepEqual(r[0], { minutesAgo: 1, category: '首模', inspector: '測試甲', mold: 'M9', product: 'ABC-1', judgment: 'NG' });
  const rp = L.recentProducts([row], 'H2', 3);
  assert.equal(rp[0].product, 'ABC-1');
});
test('3.2 COL 與 textColumns 完全由標題推導', () => {
  for (const [k, name] of [['recordId', '紀錄ID'], ['serverTime', '伺服器時間'], ['machine', '機台'], ['inspector', '檢查人員'],
    ['category', '檢驗類別'], ['mold', '模號'], ['product', '品名'], ['judgment', '判定']]) {
    assert.equal(L.RECORD_HEADERS[L.COL[k]], name);
  }
  assert.deepEqual(L.textColumns().map((c) => L.RECORD_HEADERS[c - 1]), L.TEXT_COLUMN_NAMES);
  assert.deepEqual(L.TEXT_COLUMN_NAMES, ['紀錄ID', '機台', '檢查人員', '檢驗類別', '模號', '品名', '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間']);
});

// 3.3 期：邏輯層驗證自己的 fromQueue 閘（與 Code.gs 的閘各自獨立）
test('3.3 validateSubmission：allInspectors 含停用人員時，只有布林 true 放行', () => {
  const c = { ...ctx(), allInspectors: new Set(['測試甲', '測試乙']) };
  const base = input({ inspector: '測試乙' });
  assert.equal(L.validateSubmission({ ...base, fromQueue: true }, c).ok, true);
  for (const v of [undefined, false, 'true', 1, '1', {}, [true], null]) {
    const r = L.validateSubmission({ ...base, fromQueue: v }, c);
    assert.equal(r.ok, false, JSON.stringify(v));
    assert.ok(r.errors.some((e) => e.field === 'inspector'));
  }
  // 不在全部名單的人，即使旗標為 true 也拒絕
  assert.equal(L.validateSubmission({ ...base, inspector: '路人', fromQueue: true }, c).ok, false);
});
