// 3.6 期：共用邏輯（E1 已併入、E2 別名表、E8 相近建議與差異標示）。品名、人員都是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { uid } from './fakes/env.mjs';

const L = createRequire(import.meta.url)('../shared/logic.js');
const T1 = new Date('2026-12-01T01:00:00Z');
const T2 = new Date('2026-12-02T01:00:00Z');
const T3 = new Date('2026-12-03T01:00:00Z');

// ---------- E1 ----------
test('E1 parseSpecRow／latestSpecs：已併入列（帶上下限）→ merged:true，disabled:false，保留上下限', () => {
  const p = L.parseSpecRow([T1, 'A-1', 1.5, 2, '甲', '已併入'], 0);
  assert.equal(p.merged, true);
  assert.equal(p.disabled, false);
  const r = L.latestSpecs([[T1, 'A-1', 1.5, 2, '甲'], [T2, 'A-1', 1.5, 2, '甲', '已併入']]);
  assert.equal(r.specs['A-1'].merged, true);
  assert.equal(r.specs['A-1'].lower, 1.5);
  assert.equal(r.specs['A-1'].disabled, false);
  assert.equal(L.parseSpecRow([T1, 'A-1', 1.5, 2, '甲', ''], 0).merged, false);
  assert.equal(L.parseSpecRow([T1, 'A-1', 1.5, 2, '甲', '停用'], 0).merged, false);
});
test('E1 已併入列沒帶上下限 → 略過（所以一定要帶）；其後的一般列讓品名恢復使用中', () => {
  const r = L.latestSpecs([[T1, 'A-1', 1.5, 2, '甲'], [T2, 'A-1', '', '', '甲', '已併入']]);
  assert.equal(r.specs['A-1'].merged, undefined);
  assert.equal(r.skipped.length, 1);
  const r2 = L.latestSpecs([[T1, 'A-1', 1.5, 2, '甲', '已併入'], [T2, 'A-1', 1.6, 2, '甲']]);
  assert.equal(r2.specs['A-1'].merged, undefined);
});
test('E1 listableSpecs：排除停用、已併入、有別名的；其他保留', () => {
  const specs = L.latestSpecs([
    [T1, 'OK-1', 1, 2], [T1, 'OFF-1', 1, 2, '甲', '停用'], [T1, 'MRG-1', 1, 2, '甲', '已併入'], [T1, 'AL-1', 1, 2],
  ]).specs;
  const table = L.buildAliasTable([['r1', T2, 'AL-1', 'OK-1', '合併', 1, 2, T1, 1, 2, T1, '甲', 3, '完成']]);
  assert.deepEqual(L.listableSpecs(specs, table).map((s) => s.product), ['OK-1']);
});
test('E1 filterRecentProducts：舊名換新名、去重、停用與已併入拿掉、不在清單的保留；別名異常拿掉', () => {
  const specs = L.latestSpecs([[T1, 'NEW-1', 1, 2], [T1, 'OFF-1', 1, 2, '甲', '停用'], [T1, 'MRG-1', 1, 2, '甲', '已併入']]).specs;
  const table = L.buildAliasTable([['r1', T2, 'OLD-1', 'NEW-1', '改名', 1, 2, T1, '', '', '', '甲', 3, '完成']]);
  const rec = [
    { product: 'old-1', timestamp: 'a' }, { product: 'NEW-1', timestamp: 'b' }, { product: 'OFF-1', timestamp: 'c' },
    { product: 'MRG-1', timestamp: 'd' }, { product: 'UNKNOWN-1', timestamp: 'e' },
  ];
  assert.deepEqual(L.filterRecentProducts(rec, specs, table), [{ product: 'NEW-1', timestamp: 'a' }, { product: 'UNKNOWN-1', timestamp: 'e' }]);
});

// ---------- E2：別名表 ----------
const crow = (id, wrong, target, status = '完成', extra = {}) => [
  id, extra.time || T2, wrong, target, extra.mode || '合併', extra.wl ?? 1, extra.wu ?? 2, T1, '', '', '', extra.who || '甲', 3, status,
];
test('E2 建立：完成與進行中算；已復原不算；鍵是正規化後（大小寫、全形）', () => {
  const t = L.buildAliasTable([
    crow('r1', 'a-1', 'B-1'), crow('r2', 'ＣＣ－１', 'B-1', '進行中'), crow('r3', 'D-1', 'B-1', '已復原'), crow('r4', 'E-1', 'B-1', ''),
  ]);
  assert.deepEqual(Object.keys(t.map).sort(), ['A-1', 'CC-1']);
  assert.equal(t.map['A-1'].target, 'B-1');
  assert.equal(L.aliasOf(t, 'D-1').state, 'none');
  assert.equal(L.aliasOf(t, 'E-1').state, 'none');
  assert.equal(L.aliasOf(t, 'A-1').state, 'alias');
  assert.equal(L.aliasOf(null, 'A-1').state, 'none');
  assert.deepEqual(L.aliasMapForInit(t), { 'A-1': 'B-1', 'CC-1': 'B-1' });
  assert.deepEqual(L.incompleteCorrections(t).map((x) => x.product), ['CC-1']);
});
test('E2 路徑壓縮：A→B、B→C ⇒ A→C，且 A 的快照仍是 A 自己那一筆的上下限', () => {
  const t = L.buildAliasTable([crow('r1', 'A', 'B', '完成', { wl: 1.1, wu: 2.1 }), crow('r2', 'B', 'C', '完成', { wl: 3, wu: 4 })]);
  assert.equal(t.map.A.target, 'C');
  assert.equal(t.map.A.targetKey, 'C');
  assert.equal(t.map.B.target, 'C');
  assert.equal(t.map.A.wrongSpec.lower, 1.1);
  assert.equal(t.map.B.wrongSpec.lower, 3);
});
test('E2 循環（A→B→A）與自己指自己：視為異常（broken），不在 map，aliasOf 回 broken', () => {
  const t = L.buildAliasTable([crow('r1', 'A', 'B'), crow('r2', 'B', 'A'), crow('r3', 'S', 'S')]);
  assert.deepEqual(t.map, {});
  assert.deepEqual(Object.keys(t.broken).sort(), ['A', 'B', 'S']);
  assert.equal(L.aliasOf(t, 'A').state, 'broken');
});
test('E2 深度上限 10：10 層可以、11 層異常', () => {
  const chain = (n) => Array.from({ length: n }, (_, i) => crow('r' + i, 'N' + i, 'N' + (i + 1)));
  const ok = L.buildAliasTable(chain(10));
  assert.equal(ok.map.N0.target, 'N10');
  assert.deepEqual(ok.broken, {});
  const bad = L.buildAliasTable(chain(11));
  assert.equal(bad.broken.N0, true);
  assert.equal(bad.map.N0, undefined);
  assert.equal(bad.map.N1.target, 'N11'); // 後面不超過上限的仍可用
  assert.equal(L.ALIAS_MAX_DEPTH, 10);
});
test('E2 同一錯誤品名有多筆（復原後再更正）：以較後的有效列為準；欄位不全的列略過', () => {
  const t = L.buildAliasTable([crow('r1', 'A', 'B', '已復原'), crow('r2', 'A', 'C'), ['', '', '', '', '', '', '', '', '', '', '', '', '', '完成'], null]);
  assert.equal(t.map.A.target, 'C');
  assert.equal(t.list.length, 1);
});
test('E2 別名表使 specCatalog 不列出舊名、validateSpecAdd／validateSubmission 認得；空表等於沒有別名', () => {
  const rows = [[T1, 'OLD-1', 1, 2, '甲'], [T2, 'OLD-1', 1, 2, '甲', '已併入'], [T1, 'NEW-1', 1, 2.1, '甲']];
  const corr = [crow('r1', 'OLD-1', 'NEW-1')];
  assert.deepEqual(L.specCatalog(rows, corr).map((s) => s.product), ['NEW-1']);
  assert.deepEqual(L.specCatalog(rows, []).map((s) => s.product), ['NEW-1']); // 已併入列本身也不列
  assert.deepEqual(L.specCatalog(rows).map((s) => s.product), ['NEW-1']);
  const specs = L.latestSpecs(rows).specs;
  const table = L.buildAliasTable(corr);
  const add = L.validateSpecAdd({ requestId: uid(), product: 'old-1', lower: 1, upper: 2, registrant: '甲' }, { inspectors: new Set(['甲']), specs, aliases: table });
  assert.equal(add.ok, false);
  assert.equal(add.errors[0].correctedTo, 'NEW-1');
});
test('E2 correctorSet：整欄空白 → null；有填值 → 只有 Y（不分大小寫、全形）', () => {
  assert.equal(L.correctorSet([['甲', 'Y'], ['乙', 'Y', '']]), null);
  assert.equal(L.correctorSet([]), null);
  const s = L.correctorSet([['甲', 'Y', 'y'], ['乙', 'Y', 'N'], ['丙', 'Y', ''], ['丁', 'Y', 'Ｙ']]);
  assert.deepEqual([...s].sort(), ['丁', '甲'].sort());
});

// ---------- E8：相近建議 ----------
test('E8 骨架鍵：去掉非英數字元、易混字對應（O↔0、I/L↔1、S↔5、B↔8、Z↔2）', () => {
  assert.equal(L.skeletonKey('TWG-125G5BYI1'), L.skeletonKey('TWG-125G5BY11'));
  assert.equal(L.skeletonKey('A-O1'), L.skeletonKey('A01'));
  assert.equal(L.skeletonKey('a_l/1 '), 'A11');
  assert.equal(L.skeletonKey('S5'), '55');
  assert.equal(L.skeletonKey('B8'), '88');
  assert.equal(L.skeletonKey('Z2'), '22');
  assert.equal(L.skeletonKey('ＡＢ-１'), L.skeletonKey('A8-1'));
  assert.equal(L.skeletonKey('---'), '');
  assert.notEqual(L.skeletonKey('A1'), L.skeletonKey('A2'));
});
test('E8 editDistance', () => {
  assert.equal(L.editDistance('', ''), 0);
  assert.equal(L.editDistance('ABC', 'ABC'), 0);
  assert.equal(L.editDistance('ABC', 'ABD'), 1);
  assert.equal(L.editDistance('ABC', 'AB'), 1);
  assert.equal(L.editDistance('KITTEN', 'SITTING'), 3);
});
test('E8 similarProducts：骨架相同排在前面，其次編輯距離 ≤ 2；不含自己；最多 5 筆；距離 3 不算', () => {
  const names = ['TWG-125G5BY11', 'TWG-125G5BH1', 'TWG125G5BYI1', 'XYZ-999', 'TWG-125G5BYI1', 'TWG-125G5BYII', 'TWG-125G5BAAAA'];
  const r = L.similarProducts('twg-125g5byi1', names);
  assert.ok(r.indexOf('TWG-125G5BY11') < r.indexOf('TWG-125G5BH1'), JSON.stringify(r));
  assert.ok(r.indexOf('TWG125G5BYI1') >= 0); // 少打 - 也算（骨架相同）
  assert.ok(!r.includes('TWG-125G5BYI1')); // 完全相同（正規化後）不算
  assert.ok(!r.includes('XYZ-999'));
  assert.ok(!r.includes('TWG-125G5BAAAA'));
  assert.deepEqual(L.similarProducts('A-1', ['A-2', 'A-3', 'A-4', 'A-5', 'A-6', 'A-7', 'A-8'], 5).length, 5);
  assert.equal(L.similarProducts('A-1', ['A-2', 'A-3'], 1).length, 1);
  assert.deepEqual(L.similarProducts('', ['A']), []);
});
test('E8 similarProducts：編輯距離恰好 2 算、3 不算；骨架組一定在距離組前面', () => {
  assert.deepEqual(L.similarProducts('ABCDEF', ['ABCDXX', 'ABCXXX']), ['ABCDXX']);
  // X1 與 XI 骨架相同（距離 1），QQ1 距離 2：骨架在前
  assert.deepEqual(L.similarProducts('XI', ['XQ', 'X1']), ['X1', 'XQ']);
});
test('E8 diffSegments：只標出另一邊多出或不同的字（大小寫與全形視為相同）', () => {
  assert.deepEqual(L.diffSegments('TWG-125G5BY11', 'TWG-125G5BYI1'), [
    { text: 'TWG-125G5BY', diff: false }, { text: 'I', diff: true }, { text: '1', diff: false },
  ]);
  assert.deepEqual(L.diffSegments('abc', 'ＡＢＣ'), [{ text: 'ＡＢＣ', diff: false }]);
  assert.deepEqual(L.diffSegments('ABC', 'AXC'), [{ text: 'A', diff: false }, { text: 'X', diff: true }, { text: 'C', diff: false }]);
  assert.deepEqual(L.diffSegments('ABC', ''), []);
  assert.deepEqual(L.diffSegments('', 'AB'), [{ text: 'AB', diff: true }]);
  assert.equal(L.diffSegments('TWG-1', 'TWG-1X').map((s) => s.text).join(''), 'TWG-1X');
});
