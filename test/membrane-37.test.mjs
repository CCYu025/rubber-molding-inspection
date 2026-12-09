// 3.7 期：防爆膜厚度（選填規格）。共用邏輯與後端。品名、人員都是假的。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { makeEnv, goodInput, post, get, uid, NEW_HEADERS, V37_OLD_HEADERS, V37_OLD_CORRECTION_HEADERS } from './fakes/env.mjs';

const L = createRequire(import.meta.url)('../shared/logic.js');
const T1 = new Date('2026-12-01T01:00:00Z');
const T2 = new Date('2026-12-02T01:00:00Z');
const T3 = new Date('2026-12-03T01:00:00Z');
const HEAD = ['時間戳記', '品名', '下限', '上限', '登錄人員', '狀態', '防爆膜下限', '防爆膜上限'];
const fieldsOf = (r) => r.errors.map((e) => e.field);
const RID = (n) => uid(String(70000000 + n));

// ---------- parseSpecRow ----------
test('parseSpecRow：舊 6 欄列、第 7、8 欄空白 → membrane:null，沒有 membraneInvalid', () => {
  for (const r of [[T1, 'A-1', 1, 2, '甲', ''], [T1, 'A-1', 1, 2, '甲', '', '', ''], [T1, 'A-1', 1, 2, '甲', '', ' ', null], [T1, 'A-1', 1, 2]]) {
    const p = L.parseSpecRow(r, 0);
    assert.equal(p.skip, undefined);
    assert.equal(p.membrane, null);
    assert.equal(p.membraneInvalid, false);
    const s = L.latestSpecs([r]).specs['A-1'];
    assert.equal(s.membrane, null);
    assert.equal(s.membraneInvalid, undefined);
  }
});
test('parseSpecRow：正常防爆膜（數字或數字字串）', () => {
  assert.deepEqual(L.latestSpecs([[T1, 'A-1', 1, 2, '甲', '', 0.25, 0.4]]).specs['A-1'].membrane, { lower: 0.25, upper: 0.4 });
  assert.deepEqual(L.latestSpecs([[T1, 'A-1', 1, 2, '甲', '', '0.25', '5']]).specs['A-1'].membrane, { lower: 0.25, upper: 5 });
});
test('parseSpecRow：上限不設限（3.7.1）：5.001、6、12.5、100 都有效', () => {
  for (const up of [5.001, 6, 12.5, 100]) {
    const s = L.latestSpecs([[T1, 'A-1', 1, 2, '甲', '', 0.25, up]]).specs['A-1'];
    assert.deepEqual(s.membrane, { lower: 0.25, upper: up }, String(up));
    assert.ok(!s.membraneInvalid, String(up));
  }
});
test('parseSpecRow：只填一格、非數字、下限>=上限、<=0、小數過多：品名仍在，membrane:null 並標 membraneInvalid', () => {
  const bad = [[0.25, ''], ['', 0.4], ['x', 0.4], [0.5, 0.5], [0.6, 0.5], [0, 1], [-1, 1], [0.1234, 0.5], [0.1, 0.1234], [0.1, 'x']];
  for (const [a, b] of bad) {
    const r = L.latestSpecs([[T1, 'A-1', 1, 2, '甲', '', a, b]]);
    assert.equal(r.skipped.length, 0, JSON.stringify([a, b]));
    const s = r.specs['A-1'];
    assert.ok(s, '品名不得消失');
    assert.equal(s.membrane, null);
    assert.equal(s.membraneInvalid, true);
    assert.equal(s.lower, 1);
  }
});
test('specCatalog：每筆 history 都帶 membrane；membraneInvalid 帶在項目上', () => {
  const cat = L.specCatalog([
    [T1, 'A', 1, 2, '甲', '', 0.2, 0.3],
    [T2, 'A', 1, 2, '甲', '', '', ''],
    [T3, 'A', 1, 2, '甲', '', 0.2, ''],
  ]);
  assert.equal(cat[0].membraneInvalid, true);
  assert.equal(cat[0].membrane, null);
  assert.deepEqual(cat[0].history.map((h) => h.membrane), [null, null, { lower: 0.2, upper: 0.3 }]);
});

// ---------- 規格驗證 ----------
const specCtx = (rows = [[T1, 'ABC-1', 1.5, 2.0, '測試甲', '', 0.25, 0.4], [T1, 'NOM-1', 1.5, 2.0]]) => ({
  inspectors: new Set(['測試甲']), specs: L.latestSpecs(rows).specs,
});
const addIn = (extra = {}) => ({ requestId: RID(1), product: 'NEW-1', lower: '1.1', upper: '1.3', registrant: '測試甲', ...extra });
test('validateSpecAdd：兩格都空 → 沒有防爆膜；缺鍵新品名 → 沒有', () => {
  assert.equal(L.validateSpecAdd(addIn({ membraneLower: '', membraneUpper: '' }), specCtx()).value.membrane, null);
  assert.equal(L.validateSpecAdd(addIn(), specCtx()).value.membrane, null);
  assert.equal(L.validateSpecAdd(addIn({ membraneLower: '  ', membraneUpper: null }), specCtx()).value.membrane, null);
});
test('validateSpecAdd：只填一格 → 錯誤標在空的那格，訊息正確', () => {
  const a = L.validateSpecAdd(addIn({ membraneLower: '0.2', membraneUpper: '' }), specCtx());
  assert.equal(a.ok, false);
  assert.deepEqual(a.errors, [{ field: 'membraneUpper', message: '防爆膜上限也要填；沒有防爆膜就兩格都清空' }]);
  const b = L.validateSpecAdd(addIn({ membraneLower: '', membraneUpper: '0.3' }), specCtx());
  assert.deepEqual(b.errors, [{ field: 'membraneLower', message: '防爆膜下限也要填；沒有防爆膜就兩格都清空' }]);
});
test('validateSpecAdd：防爆膜邊界（0、負數、小數位、相等、非數字；不設上限）', () => {
  const v = (lo, up) => L.validateSpecAdd(addIn({ membraneLower: lo, membraneUpper: up }), specCtx());
  assert.equal(v('0.001', '5').ok, true);
  assert.deepEqual(v('0.001', '5').value.membrane, { lower: 0.001, upper: 5 });
  assert.deepEqual(fieldsOf(v('0', '1')), ['membraneLower']);
  assert.deepEqual(fieldsOf(v('-1', '1')), ['membraneLower']);
  for (const up of ['5.001', '12.5', '100']) {
    const big = v('1', up);
    assert.equal(big.ok, true, up);
    assert.deepEqual(big.value.membrane, { lower: 1, upper: Number(up) }, up);
  }
  assert.deepEqual(v('12.5', '100').value.membrane, { lower: 12.5, upper: 100 });
  assert.deepEqual(fieldsOf(v('0.5', '100.0001')), ['membraneUpper']); // 小數位數仍檢查
  assert.deepEqual(fieldsOf(v('0.1234', '1')), ['membraneLower']);
  assert.deepEqual(fieldsOf(v('0.5', '0.5')).sort(), ['membraneLower', 'membraneUpper']);
  assert.equal(v('0.6', '0.5').errors[0].message, '防爆膜下限必須小於上限');
  assert.deepEqual(fieldsOf(v('abc', '1')), ['membraneLower']);
  assert.equal(v('0.2', '0.3').ok, true);
});
test('validateSpecAdd：既有品名缺鍵（舊版網頁）→ 保留目前防爆膜；帶空字串 → 清空；existing 帶 membrane', () => {
  const kept = L.validateSpecAdd(addIn({ product: 'abc-1', lower: '1.6', upper: '2', confirmUpdate: true }), specCtx());
  assert.deepEqual(kept.value.membrane, { lower: 0.25, upper: 0.4 });
  assert.deepEqual(kept.existing.membrane, { lower: 0.25, upper: 0.4 });
  assert.deepEqual(kept.warnings, []);
  const cleared = L.validateSpecAdd(addIn({ product: 'abc-1', lower: '1.6', upper: '2', confirmUpdate: true, membraneLower: '', membraneUpper: '' }), specCtx());
  assert.equal(cleared.value.membrane, null);
  assert.deepEqual(cleared.warnings, ['移除後，填這個品名不再要求防爆膜']);
});
test('validateSpecAdd：20% 警告三種情況', () => {
  const w = (extra, product = 'abc-1') => L.validateSpecAdd(addIn({ product, lower: '1.5', upper: '2', confirmUpdate: true, ...extra }), specCtx()).warnings;
  assert.deepEqual(w({ membraneLower: '0.25', membraneUpper: '0.5' }), ['防爆膜規格變動超過 20%']); // 0.4 → 0.5
  assert.deepEqual(w({ membraneLower: '0.26', membraneUpper: '0.42' }), []);
  assert.deepEqual(w({ membraneLower: '', membraneUpper: '' }), ['移除後，填這個品名不再要求防爆膜']);
  assert.deepEqual(w({ membraneLower: '0.1', membraneUpper: '0.9' }, 'nom-1'), []); // 沒有 → 有：不警告
  // 厚度警告與防爆膜警告各自獨立
  const both = L.validateSpecAdd(addIn({ product: 'abc-1', lower: '1', upper: '2', confirmUpdate: true, membraneLower: '0.25', membraneUpper: '0.5' }), specCtx()).warnings;
  assert.deepEqual(both, ['厚度規格變動超過 20%', '防爆膜規格變動超過 20%']);
});

const actCtx = () => specCtx([[T3, 'ABC-1', 1.6, 2.1, '測試甲', '', 0.25, 0.4], [T3, 'BAD-1', 1, 2, '測試甲', '', 0.5, '']]);
const actIn = (extra = {}) => ({
  requestId: RID(2), op: 'update', registrant: '測試甲', product: 'abc-1', baseTimestamp: T3.toISOString(), lower: '1.6', upper: '2.1', ...extra,
});
test('validateSpecAction：只改防爆膜可以儲存；全部相同才是「沒有變更」', () => {
  const same = L.validateSpecAction(actIn({ membraneLower: '0.25', membraneUpper: '0.4' }), actCtx());
  assert.deepEqual(fieldsOf(same), ['unchanged']);
  const only = L.validateSpecAction(actIn({ membraneLower: '0.25', membraneUpper: '0.45' }), actCtx());
  assert.equal(only.ok, true);
  assert.deepEqual(only.value.membrane, { lower: 0.25, upper: 0.45 });
  const added = L.validateSpecAction(actIn({ product: 'abc-1', membraneLower: '', membraneUpper: '' }), actCtx());
  assert.equal(added.ok, true); // 有 → 沒有
  assert.deepEqual(added.warnings, ['移除後，填這個品名不再要求防爆膜']);
});
test('validateSpecAction：缺鍵（舊版網頁）→ 保留防爆膜；缺鍵且厚度沒變 → 沒有變更', () => {
  const r = L.validateSpecAction(actIn({ lower: '1.7' }), actCtx());
  assert.equal(r.ok, true);
  assert.deepEqual(r.value.membrane, { lower: 0.25, upper: 0.4 });
  assert.deepEqual(fieldsOf(L.validateSpecAction(actIn(), actCtx())), ['unchanged']);
});
test('validateSpecAction：只填一格被拒；壞掉的防爆膜（membraneInvalid）可以明確清空', () => {
  const half = L.validateSpecAction(actIn({ membraneLower: '0.2', membraneUpper: '' }), actCtx());
  assert.deepEqual(half.errors, [{ field: 'membraneUpper', message: '防爆膜上限也要填；沒有防爆膜就兩格都清空' }]);
  const cur = L.validateSpecAction(actIn({ product: 'bad-1', baseTimestamp: T3.toISOString(), lower: '1', upper: '2', membraneLower: '', membraneUpper: '' }), actCtx());
  assert.equal(cur.ok, true);
  assert.equal(cur.value.membrane, null);
  assert.equal(cur.current.membraneInvalid, true);
  const legacy = L.validateSpecAction(actIn({ product: 'bad-1', lower: '1', upper: '2' }), actCtx());
  assert.deepEqual(fieldsOf(legacy), ['unchanged']);
});
test('validateSpecAction：disable 沿用目前防爆膜；enable 缺鍵保留、帶鍵則依輸入', () => {
  const d = L.validateSpecAction(actIn({ op: 'disable', lower: undefined, upper: undefined }), actCtx());
  assert.deepEqual(d.value.membrane, { lower: 0.25, upper: 0.4 });
  const rows = [[T3, 'ABC-1', 1.6, 2.1, '甲', '停用', 0.25, 0.4]];
  const c = specCtx(rows);
  const e1 = L.validateSpecAction(actIn({ op: 'enable' }), c);
  assert.deepEqual(e1.value.membrane, { lower: 0.25, upper: 0.4 });
  const e2 = L.validateSpecAction(actIn({ op: 'enable', membraneLower: '', membraneUpper: '' }), c);
  assert.equal(e2.value.membrane, null);
});

// ---------- 送出 ----------
const sctx = () => ({
  machines: new Set(['H2']), inspectors: new Set(['測試甲']), allInspectors: new Set(['測試甲']),
  specs: L.latestSpecs([[T1, 'MEM-1', 1.5, 2.0, '甲', '', 0.25, 0.4], [T1, 'NOM-1', 1.5, 2.0], [T1, 'BAD-1', 1, 2, '甲', '', 0.9, 0.1]]).specs,
});
const sin = (extra = {}) => ({
  recordId: uid(), machine: 'H2', inspector: '測試甲', category: '巡檢', product: 'MEM-1',
  mold: 'M1', tempUpper: '150', tempLower1: '148', tempLower2: '149', tempLower3: '150.5',
  thicknessMin: '1.8', thicknessMax: '1.9', defects: [], judgment: 'OK',
  clientTime: '2026-12-04T09:30:00+08:00', ...extra,
});
const V = (extra, c = sctx()) => L.validateSubmission(sin(extra), c);
test('submit §2.3：有規格、即時送出、有鍵但兩格都空 → 拒絕並標 membraneRequired', () => {
  for (const x of [{ membraneMin: '', membraneMax: '' }, { membraneMin: undefined, membraneMax: undefined }, { membraneMin: ' ', membraneMax: null }]) {
    const r = V(x);
    assert.equal(r.ok, false, JSON.stringify(x));
    assert.equal(r.membraneRequired, true);
    assert.equal(r.membraneProduct, 'MEM-1');
  }
  assert.deepEqual(V({ membraneMin: '', membraneMax: '' }).errors.map((e) => e.field), ['membraneMin']);
});
test('submit：有規格的品名只填一格即時送出 → 一般欄位錯誤（標在空的那格），不帶 membraneRequired', () => {
  const a = V({ membraneMin: '0.3', membraneMax: '' });
  assert.equal(a.ok, false);
  assert.equal(a.membraneRequired, undefined);
  assert.equal(a.membraneProduct, undefined);
  assert.deepEqual(a.errors, [{ field: 'membraneMax', message: '防爆膜最大值也要填' }]);
  const b = V({ membraneMin: '', membraneMax: '0.3' });
  assert.equal(b.membraneRequired, undefined);
  assert.deepEqual(b.errors, [{ field: 'membraneMin', message: '防爆膜最小值也要填' }]);
});
test('submit §2.3：fromQueue 缺值 → 接受、空的存空白；只有一格有值仍拒絕', () => {
  const r = V({ membraneMin: '', membraneMax: '', fromQueue: true });
  assert.equal(r.ok, true);
  assert.equal(r.value.membraneMin, undefined);
  const row = L.buildRecordRow(r.value, sctx().specs['MEM-1'], new Date());
  assert.deepEqual(row.slice(21), ['', '', 0.25, 0.4]);
  assert.equal(V({ membraneMin: '0.3', membraneMax: '', fromQueue: true }).ok, false);
});
test('submit §2.3：缺鍵（舊版網頁）→ 接受、存空白；快照仍寫規格', () => {
  const r = V({});
  assert.equal(r.ok, true);
  assert.deepEqual(L.buildRecordRow(r.value, sctx().specs['MEM-1'], new Date()).slice(21), ['', '', 0.25, 0.4]);
});
test('submit §2.3：品名沒有防爆膜規格（含 membraneInvalid）兩格空 → 接受；有填值照收，快照留空', () => {
  for (const p of ['NOM-1', 'BAD-1']) {
    assert.equal(V({ product: p, membraneMin: '', membraneMax: '' }).ok, true);
    const r = V({ product: p, membraneMin: '0.3', membraneMax: '0.4' });
    assert.equal(r.ok, true);
    assert.deepEqual(L.buildRecordRow(r.value, sctx().specs[p], new Date()).slice(21), [0.3, 0.4, '', '']);
  }
});
test('submit 防爆膜量測規則：數字、>0、小數位、min<=max（可相等）；不設上限', () => {
  assert.equal(V({ membraneMin: '0.3', membraneMax: '0.3' }).ok, true);
  assert.equal(V({ membraneMin: '5', membraneMax: '5' }).ok, true);
  for (const mx of ['5.001', '100']) {
    const big = V({ membraneMin: '0.3', membraneMax: mx });
    assert.equal(big.ok, true, mx);
    assert.equal(big.value.membraneMax, Number(mx));
  }
  assert.equal(V({ membraneMin: '100', membraneMax: '100' }).ok, true);
  assert.equal(V({ membraneMin: '0.3', membraneMax: '50' }).ok, true);
  assert.equal(V({ membraneMin: '0', membraneMax: '1' }).ok, false);
  assert.equal(V({ membraneMin: 'x', membraneMax: '1' }).ok, false);
  assert.equal(V({ membraneMin: '0.1234', membraneMax: '1' }).ok, false);
  const mm = V({ membraneMin: '0.5', membraneMax: '0.4' });
  assert.deepEqual(mm.errors, [{ field: 'membraneMax', message: L.MIN_GT_MAX_MESSAGE }]);
  const ok = V({ membraneMin: '0.30', membraneMax: '0.35' });
  assert.deepEqual([ok.value.membraneMin, ok.value.membraneMax], [0.3, 0.35]);
  assert.deepEqual(L.buildRecordRow(ok.value, sctx().specs['MEM-1'], new Date()).slice(21), [0.3, 0.35, 0.25, 0.4]);
});
test('3.7.1：產品厚度 50 mm 上限仍在（51 被擋；防爆膜大值不影響）', () => {
  const r = V({ thicknessMax: '51', membraneMin: '0.3', membraneMax: '100' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors.map((e) => e.field), ['thicknessMax']);
  assert.equal(V({ thicknessMin: '51', thicknessMax: '52', membraneMin: '0.3', membraneMax: '0.4' }).ok, false);
  assert.equal(V({ thicknessMax: '50', membraneMin: '0.3', membraneMax: '0.4' }).ok, true);
});
test('NEW_MEASURE_KEYS 不含防爆膜的鍵；舊格式 payload（帶防爆膜鍵也一樣）仍判為舊格式', () => {
  assert.deepEqual(L.NEW_MEASURE_KEYS, ['tempLower1', 'tempLower2', 'tempLower3', 'thicknessMin', 'thicknessMax']);
  const o = sin({ tempLower: '148', thickness: '1.8', membraneMin: '0.3', membraneMax: '0.4' });
  for (const k of L.NEW_MEASURE_KEYS) delete o[k];
  const r = L.validateSubmission(o, sctx());
  assert.equal(r.ok, true);
  assert.equal(r.value.tempLower1, 148);
  assert.equal(r.value.membraneMin, 0.3);
  // 舊格式、缺防爆膜鍵：不被要求
  const o2 = sin({ tempLower: '148', thickness: '1.8' });
  for (const k of L.NEW_MEASURE_KEYS) delete o2[k];
  assert.equal(L.validateSubmission(o2, sctx()).ok, true);
});
test('submit：換名後（fromQueue 別名）必填判斷看正確品名；即時送出舊名仍回 correctedTo（不是 membraneRequired）', () => {
  const table = L.buildAliasTable([['rrr', T2, 'OLD-1', 'MEM-1', '合併', 1, 2, T1, 1.5, 2, T1, '甲', 3, '完成', '', '', 0.25, 0.4]]);
  const c = { ...sctx(), aliases: table };
  const live = L.validateSubmission(sin({ product: 'OLD-1', membraneMin: '', membraneMax: '' }), c);
  assert.equal(live.ok, false);
  assert.equal(live.membraneRequired, undefined);
  assert.ok(live.errors.some((e) => e.correctedTo === 'MEM-1'));
  const q = L.validateSubmission(sin({ product: 'OLD-1', fromQueue: true, membraneMin: '', membraneMax: '' }), c);
  assert.equal(q.ok, true);
  assert.equal(q.value.product, 'MEM-1');
});

// ---------- 更正紀錄 ----------
test('parseCorrectionRow：舊 14 欄 → wrongSpec.membrane null；18 欄帶防爆膜', () => {
  const old = L.parseCorrectionRow(['r1', T2, 'A-1', 'B-1', '合併', 1, 2, T1, 1, 2, T1, '甲', 3, '完成'], 0);
  assert.equal(old.wrongSpec.membrane, null);
  const nu = L.parseCorrectionRow(['r1', T2, 'A-1', 'B-1', '合併', 1, 2, T1, 1, 2, T1, '甲', 3, '完成', 0.2, 0.3, '', ''], 0);
  assert.deepEqual(nu.wrongSpec.membrane, { lower: 0.2, upper: 0.3 });
  const bad = L.parseCorrectionRow(['r1', T2, 'A-1', 'B-1', '合併', 1, 2, T1, 1, 2, T1, '甲', 3, '完成', 0.2, '', '', ''], 0);
  assert.equal(bad.wrongSpec.membrane, null);
  assert.equal(L.CORRECTION_HEADERS.length, 18);
  assert.deepEqual(L.CORRECTION_HEADERS.slice(14), ['錯誤防爆膜下限', '錯誤防爆膜上限', '正確防爆膜下限', '正確防爆膜上限']);
});
test('buildCorrectionRow：18 欄、防爆膜依錯誤／正確兩邊', () => {
  const v = {
    requestId: RID(3), product: 'A-1', target: 'B-1', mode: '合併', registrant: '甲',
    wrong: { lower: 1, upper: 2, timestamp: T1.toISOString(), membrane: { lower: 0.2, upper: 0.3 } },
    targetSpec: { lower: 1, upper: 2, timestamp: T2.toISOString(), membrane: null },
  };
  const row = L.buildCorrectionRow(v, T3);
  assert.equal(row.length, 18);
  assert.deepEqual(row.slice(14), [0.2, 0.3, '', '']);
  const r2 = L.buildCorrectionRow({ ...v, mode: '改名', targetSpec: null, wrong: { ...v.wrong, membrane: null } }, T3);
  assert.deepEqual(r2.slice(14), ['', '', '', '']);
});
test('specDiffers／validateCorrection 警告：一邊有防爆膜一邊沒有也算不同', () => {
  const specs = L.latestSpecs([[T1, 'A-1', 1, 2, '甲', '', 0.2, 0.3], [T2, 'B-1', 1, 2, '甲']]).specs;
  const p = L.buildCorrectPreview({ product: 'A-1', target: 'B-1' }, { specs }, []);
  assert.equal(p.ok, true);
  assert.equal(p.specDiffers, true);
  assert.deepEqual(p.wrong.membrane, { lower: 0.2, upper: 0.3 });
  assert.equal(p.targetSpec.membrane, null);
  const same = L.latestSpecs([[T1, 'A-1', 1, 2, '甲', '', 0.2, 0.3], [T2, 'B-1', 1, 2, '甲', '', 0.2, 0.3]]).specs;
  assert.equal(L.buildCorrectPreview({ product: 'A-1', target: 'B-1' }, { specs: same }, []).specDiffers, false);
  const v = L.validateCorrection({
    requestId: RID(4), product: 'A-1', target: 'B-1', registrant: '甲', confirmChecked: true,
    baseTimestamp: T1.toISOString(), targetBaseTimestamp: T2.toISOString(),
  }, { inspectors: new Set(['甲']), correctors: null, specs, aliases: null });
  assert.equal(v.ok, true);
  assert.deepEqual(v.warnings, ['兩邊規格不同，以正確品名的規格為準']);
});
test('planCorrectionSpecRows：改名的正確品名列與已併入列都帶錯誤品名的防爆膜；復原列沿用更正前', () => {
  const c = L.parseCorrectionRow([uid(), T3, 'A-1', 'B-1', '改名', 1, 2, T1, '', '', '', '甲', '', '進行中', 0.2, 0.3, '', ''], 0);
  const rows = L.planCorrectionSpecRows(c, [[T1, 'A-1', 1, 2, '甲', '', 0.2, 0.3]]);
  assert.equal(rows.length, 2);
  for (const r of rows) { assert.equal(r.length, 8); assert.deepEqual(r.slice(6), [0.2, 0.3]); }
  assert.deepEqual(rows.map((r) => r[5]), ['', '已併入']);
  const rev = L.buildRevertSpecRow(c, T3, '管理者復原', [[T1, 'A-1', 1, 2, '甲', '', 0.2, 0.3]]);
  assert.deepEqual(rev.slice(6), [0.2, 0.3]);
  const rev2 = L.buildRevertSpecRow(c, T3, '管理者復原', []); // 找不到時用更正紀錄存的
  assert.deepEqual(rev2.slice(6), [0.2, 0.3]);
  const old = L.parseCorrectionRow([uid(), T3, 'A-1', 'B-1', '改名', 1, 2, T1, '', '', '', '甲', '', '進行中'], 0);
  assert.deepEqual(L.planCorrectionSpecRows(old, []).map((r) => r.slice(6)), [['', ''], ['', '']]);
});

// ---------- 後端 ----------
const SPEC_ROWS = () => [
  HEAD,
  [T1, 'MEM-1', 1.5, 2.0, '測試甲', '', 0.25, 0.4],
  [T1, 'NOM-1', 3, 4, '測試甲'],
  [T1, 'OFF-1', 1, 2, '測試甲', '停用', 0.5, 0.6],
  [T1, 'OLD-1', 1.5, 2.0, '測試甲', '', 0.1, 0.2],
];
const envM = (o = {}) => makeEnv({ specMode: 'active', recordHeaders: NEW_HEADERS, specRows: SPEC_ROWS(), ...o });
const sub = (n, extra = {}) => goodInput({ recordId: uid(String(80000000 + n)), product: 'MEM-1', ...extra });
const lastRec = (env) => env.records.rows[env.records.rows.length - 1];

test('後端 submit：有防爆膜的品名，填值 → 寫 25 欄，快照來自規格', () => {
  const env = envM();
  assert.equal(post(env, sub(1, { membraneMin: '0.30', membraneMax: '0.35' })).ok, true);
  const row = lastRec(env);
  assert.equal(row.length, 25);
  assert.deepEqual(row.slice(21), [0.3, 0.35, 0.25, 0.4]);
});
test('後端 submit：有防爆膜的品名，即時送出缺值 → 拒絕、membraneRequired、currentSpec 帶 membrane、不寫入', () => {
  const env = envM();
  const r = post(env, sub(2, { membraneMin: '', membraneMax: '' }));
  assert.equal(r.ok, false);
  assert.equal(r.membraneRequired, true);
  assert.equal(r.errors[0].field, 'membraneMin');
  assert.deepEqual(r.currentSpec.membrane, { lower: 0.25, upper: 0.4 });
  assert.equal(r.currentSpec.product, 'MEM-1');
  assert.equal(env.records.rows.length, 1);
});
test('後端 submit：fromQueue 缺值接受（空白）；缺鍵接受；沒有防爆膜的品名兩格空接受', () => {
  const env = envM();
  assert.equal(post(env, sub(3, { membraneMin: '', membraneMax: '', fromQueue: true })).ok, true);
  assert.deepEqual(lastRec(env).slice(21), ['', '', 0.25, 0.4]);
  assert.equal(post(env, sub(4)).ok, true);
  assert.deepEqual(lastRec(env).slice(21), ['', '', 0.25, 0.4]);
  assert.equal(post(env, sub(5, { product: 'NOM-1', membraneMin: '', membraneMax: '' })).ok, true);
  assert.deepEqual(lastRec(env).slice(21), ['', '', '', '']);
  assert.equal(post(env, sub(6, { product: 'NOM-1', membraneMin: '0.3', membraneMax: '0.4' })).ok, true);
  assert.deepEqual(lastRec(env).slice(21), [0.3, 0.4, '', '']);
});
test('後端 submit：停用品名的佇列補送，快照用停用列帶的防爆膜', () => {
  const env = envM();
  assert.equal(post(env, sub(7, { product: 'OFF-1', fromQueue: true, membraneMin: '0.55', membraneMax: '0.58' })).ok, true);
  assert.deepEqual(lastRec(env).slice(21), [0.55, 0.58, 0.5, 0.6]);
  assert.equal(post(env, sub(8, { product: 'OFF-1', membraneMin: '0.55', membraneMax: '0.58' })).ok, false); // 即時送出仍擋
});
test('後端 submit：壞掉的防爆膜規格列 → 品名仍可填（當作沒有）', () => {
  const rows = SPEC_ROWS();
  rows.push([T2, 'BAD-1', 1, 2, '測試甲', '', 0.9, 0.1]);
  const env = envM({ specRows: rows });
  assert.equal(post(env, sub(9, { product: 'BAD-1', membraneMin: '', membraneMax: '' })).ok, true);
  const init = get(env, { action: 'init', m: 'H2' });
  const bad = init.specs.find((s) => s.product === 'BAD-1');
  assert.equal(bad.membrane, null);
  assert.equal(bad.membraneInvalid, true);
  const mem = init.specs.find((s) => s.product === 'MEM-1');
  assert.deepEqual(mem.membrane, { lower: 0.25, upper: 0.4 });
});
test('後端 addSpec：寫 8 欄；防爆膜存值；回應 spec.membrane；缺鍵新品名＝沒有', () => {
  const env = envM();
  const r = post(env, { action: 'addSpec', requestId: RID(10), product: 'new-1', lower: '1', upper: '2', registrant: '測試甲', membraneLower: '0.2', membraneUpper: '0.3' });
  assert.equal(r.ok, true);
  assert.deepEqual(r.spec.membrane, { lower: 0.2, upper: 0.3 });
  assert.deepEqual(lastRec2(env).slice(1), ['NEW-1', 1, 2, '測試甲', '', 0.2, 0.3]);
  const r2 = post(env, { action: 'addSpec', requestId: RID(11), product: 'new-2', lower: '1', upper: '2', registrant: '測試甲' });
  assert.equal(r2.ok, true);
  assert.equal(r2.spec.membrane, null);
  assert.deepEqual(lastRec2(env).slice(1), ['NEW-2', 1, 2, '測試甲', '', '', '']);
  const bad = post(env, { action: 'addSpec', requestId: RID(12), product: 'new-3', lower: '1', upper: '2', registrant: '測試甲', membraneLower: '0.2', membraneUpper: '' });
  assert.equal(bad.ok, false);
});
const lastRec2 = (env) => env.specSheet.rows[env.specSheet.rows.length - 1];
test('後端 addSpec：舊版網頁更新既有品名（缺鍵）保留防爆膜；existing 回 membrane', () => {
  const env = envM();
  const r = post(env, { action: 'addSpec', requestId: RID(13), product: 'mem-1', lower: '1.6', upper: '2', registrant: '測試甲', confirmUpdate: true });
  assert.equal(r.ok, true);
  assert.deepEqual(lastRec2(env).slice(6), [0.25, 0.4]);
  const need = post(env, { action: 'addSpec', requestId: RID(14), product: 'mem-1', lower: '1.7', upper: '2', registrant: '測試甲' });
  assert.equal(need.ok, false);
  assert.deepEqual(need.existing.membrane, { lower: 0.25, upper: 0.4 });
});
test('後端 specAction：update 帶防爆膜、缺鍵保留、disable 帶停用前的防爆膜、enable', () => {
  const env = envM();
  const ts = () => get(env, { action: 'specList' }).specs.find((s) => s.product === 'MEM-1').timestamp;
  const act = (n, extra) => post(env, { action: 'specAction', requestId: RID(n), op: 'update', product: 'mem-1', registrant: '測試甲', baseTimestamp: ts(), lower: '1.5', upper: '2', ...extra });
  const a = act(20, { membraneLower: '0.25', membraneUpper: '0.45' });
  assert.equal(a.ok, true);
  assert.deepEqual(a.spec.membrane, { lower: 0.25, upper: 0.45 });
  assert.deepEqual(lastRec2(env).slice(6), [0.25, 0.45]);
  const same = act(21, { membraneLower: '0.25', membraneUpper: '0.45' });
  assert.equal(same.ok, false);
  assert.ok(same.errors.some((e) => e.field === 'unchanged'));
  const legacy = act(22, { lower: '1.6' }); // 舊版網頁（缺鍵）
  assert.equal(legacy.ok, true);
  assert.deepEqual(lastRec2(env).slice(6), [0.25, 0.45]);
  const dis = act(23, { op: 'disable' });
  assert.equal(dis.ok, true);
  assert.equal(lastRec2(env)[5], '停用');
  assert.deepEqual(lastRec2(env).slice(6), [0.25, 0.45]);
  assert.deepEqual(dis.spec.membrane, { lower: 0.25, upper: 0.45 });
  const en = act(24, { op: 'enable', lower: '1.6', upper: '2', membraneLower: '', membraneUpper: '' });
  assert.equal(en.ok, true);
  assert.deepEqual(lastRec2(env).slice(5), ['', '', '']);
});
test('後端 specList：項目與 history 帶 membrane', () => {
  const env = envM();
  const item = get(env, { action: 'specList' }).specs.find((s) => s.product === 'MEM-1');
  assert.deepEqual(item.membrane, { lower: 0.25, upper: 0.4 });
  assert.deepEqual(item.history[0].membrane, { lower: 0.25, upper: 0.4 });
});

// ---------- 更正品名（後端） ----------
const cbody = (n, extra = {}) => ({
  action: 'specAction', op: 'correct', requestId: RID(100 + n), product: 'OLD-1', target: 'MEM-1', registrant: '測試甲',
  confirmChecked: true, ...extra,
});
const tsOf = (env, p) => get(env, { action: 'specList' }).specs.find((s) => s.product === p).timestamp;
test('後端 更正（合併）：更正紀錄 18 欄（兩邊防爆膜）、已併入列帶防爆膜；correctPreview 回兩邊 membrane 與 specDiffers', () => {
  const env = envM();
  const pv = get(env, { action: 'correctPreview', product: 'OLD-1', target: 'MEM-1' });
  assert.equal(pv.specDiffers, true);
  assert.deepEqual(pv.wrong.membrane, { lower: 0.1, upper: 0.2 });
  assert.deepEqual(pv.targetSpec.membrane, { lower: 0.25, upper: 0.4 });
  const r = post(env, cbody(1, { baseTimestamp: tsOf(env, 'OLD-1'), targetBaseTimestamp: tsOf(env, 'MEM-1') }));
  assert.equal(r.ok, true);
  const corr = env.active.getSheetByName('品名更正紀錄');
  assert.equal(corr.rows[0].length, 18);
  assert.deepEqual(corr.rows[1].slice(14), [0.1, 0.2, 0.25, 0.4]);
  const merged = lastRec2(env);
  assert.equal(merged[5], '已併入');
  assert.deepEqual(merged.slice(6), [0.1, 0.2]);
});
test('後端 更正（改名）：正確品名追加列與已併入列都帶錯誤品名的防爆膜；改名後 init 的新名帶 membrane', () => {
  const env = envM();
  const r = post(env, cbody(2, { target: 'NEW-OK', baseTimestamp: tsOf(env, 'OLD-1') }));
  assert.equal(r.ok, true);
  const rows = env.specSheet.rows;
  const a = rows[rows.length - 2];
  const b = rows[rows.length - 1];
  assert.deepEqual([a[1], a[5], a[6], a[7]], ['NEW-OK', '', 0.1, 0.2]);
  assert.deepEqual([b[1], b[5], b[6], b[7]], ['OLD-1', '已併入', 0.1, 0.2]);
  assert.deepEqual(get(env, { action: 'init', m: 'H2' }).specs.find((s) => s.product === 'NEW-OK').membrane, { lower: 0.1, upper: 0.2 });
});
test('後端 更正被拒：correctedSpec 帶 membrane；佇列補送換名，快照用錯誤品名更正當時的防爆膜', () => {
  const env = envM();
  assert.equal(post(env, cbody(3, { baseTimestamp: tsOf(env, 'OLD-1'), targetBaseTimestamp: tsOf(env, 'MEM-1') })).ok, true);
  const live = post(env, sub(30, { product: 'OLD-1', membraneMin: '0.3', membraneMax: '0.4' }));
  assert.equal(live.ok, false);
  assert.equal(live.correctedTo, 'MEM-1');
  assert.deepEqual(live.correctedSpec.membrane, { lower: 0.25, upper: 0.4 });
  const q = post(env, sub(31, { product: 'OLD-1', fromQueue: true, membraneMin: '0.12', membraneMax: '0.15' }));
  assert.equal(q.ok, true);
  const row = lastRec(env);
  assert.equal(row[6], 'MEM-1');
  assert.deepEqual(row.slice(21), [0.12, 0.15, 0.1, 0.2]); // 錯誤品名（OLD-1）當時的防爆膜規格
  // 即時送出正確品名、缺值 → 被要求
  const need = post(env, sub(32, { membraneMin: '', membraneMax: '' }));
  assert.equal(need.membraneRequired, true);
});
test('後端 revertCorrection：追加列沿用更正前的防爆膜', () => {
  const env = envM();
  assert.equal(post(env, cbody(4, { baseTimestamp: tsOf(env, 'OLD-1'), targetBaseTimestamp: tsOf(env, 'MEM-1') })).ok, true);
  const id = env.active.getSheetByName('品名更正紀錄').rows[1][0];
  env.ctx.revertCorrection(id);
  const last = lastRec2(env);
  assert.deepEqual([last[1], last[5], last[6], last[7]], ['OLD-1', '', 0.1, 0.2]);
});
test('後端 舊的 14 欄更正紀錄：讀成沒有防爆膜（別名與復原照常）', () => {
  const env = envM();
  const corr = env.active.insertSheet('品名更正紀錄');
  corr.rows = [V37_OLD_CORRECTION_HEADERS, [uid('99999999'), T2, 'OLD-1', 'MEM-1', '合併', 1.5, 2, T1, 1.5, 2, T1, '測試甲', 0, '完成']];
  const init = get(env, { action: 'init', m: 'H2' });
  assert.deepEqual(init.productAliases, { 'OLD-1': 'MEM-1' });
  const cat = get(env, { action: 'specList' }).specs.find((s) => s.product === 'MEM-1');
  assert.ok(cat.history.some((h) => h.status === '更正' && h.membrane === null));
});

// ---------- setupSheets 欄位延伸 ----------
const OLD_SPEC_HEAD = ['時間戳記', '品名', '下限', '上限', '登錄人員', '狀態'];
function oldEnv() {
  const env = makeEnv({ specMode: 'active', recordHeaders: V37_OLD_HEADERS, specRows: [OLD_SPEC_HEAD, [T1, 'A-1', 1, 2, '甲']] });
  env.records.rows.push(['id1', T1, 'H2', '甲', '巡檢', 'M1', 'A-1', 150, 1, 2, 3, 1.8, 1.9, 1, 2, T1, '', 'OK', '', '', '2026-12-04 09:30:00']);
  const corr = env.active.insertSheet('品名更正紀錄');
  corr.rows = [V37_OLD_CORRECTION_HEADERS.slice(), [uid('99999999'), T2, 'X-1', 'A-1', '合併', 1, 2, T1, 1, 2, T1, '甲', 0, '完成']];
  return env;
}
const snapAll = (env) => JSON.stringify(env.active.sheets.map((s) => [s.name, s.rows]));
test('setupSheets 延伸：舊 → 新，只寫第 1 列，資料列不動；重跑不再寫、不重複插欄', () => {
  const env = oldEnv();
  const dataBefore = [env.records.rows.slice(1), env.active.getSheetByName('品名更正紀錄').rows.slice(1), env.specSheet.rows.slice(1)].map((x) => JSON.stringify(x));
  env.ctx.setupSheets();
  assert.deepEqual(env.records.rows[0], NEW_HEADERS);
  assert.deepEqual(env.active.getSheetByName('品名更正紀錄').rows[0], Array.from(L.CORRECTION_HEADERS));
  assert.deepEqual(env.specSheet.rows[0].slice(0, 8), [...OLD_SPEC_HEAD, '防爆膜下限', '防爆膜上限']);
  const dataAfter = [env.records.rows.slice(1), env.active.getSheetByName('品名更正紀錄').rows.slice(1), env.specSheet.rows.slice(1)].map((x) => JSON.stringify(x));
  assert.deepEqual(dataAfter, dataBefore);
  const s1 = snapAll(env);
  const writes = env.active.sheets.map((s) => s.writes);
  env.ctx.setupSheets();
  assert.equal(snapAll(env), s1);
  assert.deepEqual(env.active.sheets.map((s) => s.writes), writes);
  assert.ok(!env.records.insertedColumns);
});
test('setupSheets 延伸：欄數不夠先插欄；插欄只做一次', () => {
  const env = oldEnv();
  env.records.maxCols = 21;
  env.specSheet.maxCols = 6;
  env.ctx.setupSheets();
  assert.deepEqual(env.records.rows[0], NEW_HEADERS);
  assert.deepEqual(env.records.insertedColumns, [[21, 4]]);
  assert.deepEqual(env.specSheet.insertedColumns, [[6, 2]]);
  env.ctx.setupSheets();
  assert.equal(env.records.insertedColumns.length, 1);
  assert.equal(env.specSheet.insertedColumns.length, 1);
});
test('setupSheets 延伸：目標格已有其他內容 → 丟錯，三個分頁都沒改', () => {
  for (const which of ['records', 'corr', 'spec']) {
    const env = oldEnv();
    const corr = env.active.getSheetByName('品名更正紀錄');
    if (which === 'records') env.records.rows[0][23] = '我的備註';
    if (which === 'corr') corr.rows[0][15] = '我的備註';
    if (which === 'spec') env.specSheet.rows[0][7] = '我的備註';
    const before = snapAll(env);
    const sheetCount = env.active.sheets.length;
    assert.throws(() => env.ctx.setupSheets(), /未做任何修改/, which);
    assert.equal(snapAll(env), before, which);
    assert.equal(env.active.sheets.length, sheetCount);
    assert.equal(env.log.lockReleased, env.log.lockAcquired);
  }
});
test('setupSheets 延伸：前 21／14 欄標題不是舊版 → 丟錯、不改', () => {
  const env = oldEnv();
  env.records.rows[0][8] = '怪';
  const before = snapAll(env);
  assert.throws(() => env.ctx.setupSheets());
  assert.equal(snapAll(env), before);
  const env2 = oldEnv();
  env2.active.getSheetByName('品名更正紀錄').rows[0][3] = '怪';
  const b2 = snapAll(env2);
  assert.throws(() => env2.ctx.setupSheets());
  assert.equal(snapAll(env2), b2);
});
test('setupSheets 延伸：新建分頁直接用新標題；在鎖內執行', () => {
  const env = makeEnv();
  env.active.sheets.length = 0;
  env.log.guard.enforce = true;
  env.ctx.setupSheets();
  env.log.guard.enforce = false;
  assert.deepEqual(env.log.guard.violations, []);
  assert.equal(env.active.getSheetByName('檢查紀錄').rows[0].length, 25);
  assert.equal(env.active.getSheetByName('品名更正紀錄').rows[0].length, 18);
});
test('setupSheets 延伸前：新後端寫入會因標題只有 21 欄而被拒（部署順序的理由）', () => {
  const env = makeEnv({ recordHeaders: V37_OLD_HEADERS });
  const r = post(env, goodInput());
  assert.equal(r.ok, false);
  assert.equal(r.error, '試算表欄位版本不符，請通知管理者');
  env.ctx.setupSheets();
  assert.equal(post(env, goodInput()).ok, true);
});

// ---------- 缺鍵＝保留：連有誤的原始儲存格值也原樣保留 ----------
test('舊版網頁缺鍵 update／enable／disable：防爆膜有誤的規格列，第 7、8 欄原始值原樣寫回，不清成空白', () => {
  for (const raw of [[0.9, 0.1], [0.5, ''], ['abc', 0.4], [0.1, 7]]) {
    const rows = [[T3, 'BAD-1', 1, 2, '測試甲', '', raw[0], raw[1]]];
    const ctx = { inspectors: new Set(['測試甲']), specs: L.latestSpecs(rows).specs };
    const base = { requestId: RID(50), op: 'update', registrant: '測試甲', product: 'bad-1', baseTimestamp: T3.toISOString(), lower: '1.1', upper: '2' };
    for (const op of ['update', 'enable', 'disable']) {
      const c = op === 'enable' ? { inspectors: ctx.inspectors, specs: L.latestSpecs([[T3, 'BAD-1', 1, 2, '測試甲', '停用', raw[0], raw[1]]]).specs } : ctx;
      const r = L.validateSpecAction({ ...base, op }, c);
      assert.equal(r.ok, true, op + JSON.stringify(raw));
      const row = L.buildSpecRow(r.value, new Date(), op === 'disable' ? '停用' : '');
      assert.deepEqual(row.slice(6), [raw[0], raw[1]], op + JSON.stringify(raw));
    }
    const add = L.validateSpecAdd({ requestId: RID(51), product: 'bad-1', lower: '1.1', upper: '2', registrant: '測試甲', confirmUpdate: true }, ctx);
    assert.equal(add.ok, true);
    assert.deepEqual(L.buildSpecRow(add.value, new Date()).slice(6), [raw[0], raw[1]]);
    // 帶鍵（新版網頁）空字串＝明確清空；帶有效值＝改正
    const cleared = L.validateSpecAction({ ...base, membraneLower: '', membraneUpper: '' }, ctx);
    assert.deepEqual(L.buildSpecRow(cleared.value, new Date()).slice(6), ['', '']);
    const fixed = L.validateSpecAction({ ...base, membraneLower: '0.2', membraneUpper: '0.3' }, ctx);
    assert.deepEqual(L.buildSpecRow(fixed.value, new Date()).slice(6), [0.2, 0.3]);
  }
});
test('buildSpecRow：有誤的原始值寫回時與其他字串欄一致做公式跳脫；數字原樣', () => {
  const row = L.buildSpecRow({ product: 'A-1', lower: 1, upper: 2, registrant: '甲', membrane: null, membraneRaw: ['=1+1', 0.9] }, new Date());
  assert.equal(row[6], "'=1+1");
  assert.equal(row[7], 0.9);
});
test('後端：缺鍵 update、停用，第 7、8 欄有誤的原始值原樣保留', () => {
  const rows = SPEC_ROWS();
  rows.push([T2, 'BAD-1', 1, 2, '測試甲', '', 0.9, 0.1]);
  const env = envM({ specRows: rows });
  const ts = () => get(env, { action: 'specList' }).specs.find((s) => s.product === 'BAD-1').timestamp;
  const act = (n, extra) => post(env, { action: 'specAction', requestId: RID(60 + n), op: 'update', product: 'bad-1', registrant: '測試甲', baseTimestamp: ts(), lower: '1.5', upper: '2', ...extra });
  assert.equal(act(1, {}).ok, true);
  assert.deepEqual(lastRec2(env).slice(6), [0.9, 0.1]);
  assert.equal(act(2, { op: 'disable', lower: undefined, upper: undefined }).ok, true);
  assert.equal(lastRec2(env)[5], '停用');
  assert.deepEqual(lastRec2(env).slice(6), [0.9, 0.1]);
});
test('後端：有防爆膜規格的品名只填一格即時送出 → 一般欄位錯誤，沒有 membraneRequired／currentSpec', () => {
  const env = envM();
  const r = post(env, sub(70, { membraneMin: '0.3', membraneMax: '' }));
  assert.equal(r.ok, false);
  assert.equal(r.membraneRequired, undefined);
  assert.equal(r.currentSpec, undefined);
  assert.deepEqual(r.errors.map((e) => e.field), ['membraneMax']);
  assert.equal(env.records.rows.length, 1);
});
