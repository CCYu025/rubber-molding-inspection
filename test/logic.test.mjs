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
  mold: 'M1', tempUpper: '150', tempLower: '148', thickness: '1.8', defects: [], judgment: 'OK',
  clientTime: '2026-12-04T09:30:00+08:00', ...extra,
});
const fieldsOf = (r) => r.errors.map((e) => e.field);

test('常數：21 項外觀、18 欄標題', () => {
  assert.equal(L.DEFECTS.length, 21);
  assert.equal(new Set(L.DEFECTS).size, 21);
  assert.equal(L.RECORD_HEADERS.length, 18);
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
  assert.equal(r.value.thickness, 1.8);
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
  for (const f of ['recordId', 'machine', 'inspector', 'category', 'product', 'mold', 'tempUpper', 'tempLower', 'thickness', 'judgment', 'clientTime']) {
    assert.ok(fieldsOf(r).includes(f), f);
  }
  assert.ok(r.errors.every((e) => /[一-鿿]/.test(e.message)));
});
test('A5：數字欄非數字 → 錯誤', () => {
  for (const f of ['tempUpper', 'tempLower', 'thickness']) {
    for (const bad of ['abc', '', '1e3', NaN, null]) {
      assert.deepEqual(fieldsOf(L.validateSubmission(input({ [f]: bad }), ctx())), [f], f + String(bad));
    }
  }
});
test('A5：厚度須 > 0；溫度可為 0 或負', () => {
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ thickness: 0 }), ctx())), ['thickness']);
  assert.deepEqual(fieldsOf(L.validateSubmission(input({ thickness: '-1' }), ctx())), ['thickness']);
  assert.equal(L.validateSubmission(input({ tempUpper: 0, tempLower: '-3' }), ctx()).ok, true);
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
  assert.deepEqual(row, [UUID, t, 'H2', '測試甲', '巡檢', 'M1', 'ABC-1', 150, 148, 1.8, 1.5, 2,
    new Date('2026-12-01T00:00:00.000Z'), '針孔拉傷、塞孔', 'OK', '有', '無', '2026-12-04T09:30:00+08:00']);
});
test('A7：buildRecordRow 無外觀 → 空字串', () => {
  const v = L.validateSubmission(input(), ctx()).value;
  assert.equal(L.buildRecordRow(v, spec, new Date())[13], '');
});
test('公式注入：以 = + - @ 開頭的字串加 \'', () => {
  const v = L.validateSubmission(input({ mold: '=HYPERLINK("http://x")', abnormal: '+1', measure: '-2', }), ctx()).value;
  const row = L.buildRecordRow(v, spec, new Date());
  assert.equal(row[5], "'=HYPERLINK(\"HTTP://X\")"); // 模號已正規化為大寫
  assert.equal(row[15], "'+1");
  assert.equal(row[16], "'-2");
  const v2 = L.validateSubmission(input({ abnormal: '@SUM(1)' }), ctx()).value;
  assert.equal(L.buildRecordRow(v2, spec, new Date())[15], "'@SUM(1)");
});
test('公式注入：一般文字與數字不加 \'，負數保持數字', () => {
  const v = L.validateSubmission(input({ abnormal: 'a=b', tempLower: '-5' }), ctx()).value;
  const row = L.buildRecordRow(v, spec, new Date());
  assert.equal(row[15], 'a=b');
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
  assert.equal(Object.prototype.toString.call(row[12]), '[object Date]');
  assert.equal(row[12].toISOString(), '2026-12-03T01:00:00.000Z');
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
  const row = new Array(18).fill('');
  row[1] = o.time !== undefined ? o.time : new Date(NOW_MS - o.ageMs);
  row[2] = o.machine; row[3] = o.inspector; row[4] = o.category; row[5] = o.mold; row[6] = o.product; row[14] = o.judgment;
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
