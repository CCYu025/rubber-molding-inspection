// 在隔離的 vm 環境載入 GAS 程式，模擬 Apps Script 全域。
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { FakeSheet, FakeSpreadsheet, createFakeGlobals } from './google.mjs';

const gasDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../gas');

// 3.2 期的「檢查紀錄」標題（21 欄）；3.7 期起再加 4 欄防爆膜（NEW_HEADERS，25 欄）；舊版 18 欄標題供搬移測試用
export const V37_OLD_HEADERS = ['紀錄ID', '伺服器時間', '機台', '檢查人員', '檢驗類別', '模號', '品名',
  '上模溫度', '下模溫度1', '下模溫度2', '下模溫度3', '厚度最小值', '厚度最大值',
  '厚度下限', '厚度上限', '規格時間戳記', '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間'];
export const NEW_HEADERS = [...V37_OLD_HEADERS, '防爆膜最小值', '防爆膜最大值', '防爆膜下限', '防爆膜上限'];
export const V37_OLD_CORRECTION_HEADERS = ['更正ID', '時間', '錯誤品名', '正確品名', '方式', '錯誤下限', '錯誤上限', '錯誤規格時間戳記',
  '正確下限', '正確上限', '正確規格時間戳記', '人員', '筆數', '狀態'];
export const OLD_HEADERS = ['紀錄ID', '伺服器時間', '機台', '檢查人員', '檢驗類別', '模號', '品名',
  '上模溫度', '下模溫度', '產品厚度', '厚度下限', '厚度上限', '規格時間戳記',
  '外觀檢查', '判定', '異常內容', '改善處置措施', '用戶端時間'];

export const TEST_SPEC_ID = 'TEST_SPEC_SHEET';
export const uid = (a = '123e4567', v = '42d3') => [a, 'e89b', v, 'a456', '426614174000'].join('-');
export const GOOD_ID = uid();

export function loadGas(globals) {
  const ctx = vm.createContext({ ...globals });
  vm.runInContext(readFileSync(resolve(gasDir, 'Logic.gs'), 'utf8'), ctx, { filename: 'Logic.gs' });
  vm.runInContext(readFileSync(resolve(gasDir, 'Code.gs'), 'utf8'), ctx, { filename: 'Code.gs' });
  vm.runInContext(readFileSync(resolve(gasDir, 'Sync.gs'), 'utf8'), ctx, { filename: 'Sync.gs' });
  return ctx;
}

// 建立完整測試環境（機台 H2、G1；人員甲／乙（乙停用）；兩個品名）
export function makeEnv(overrides = {}) {
  const records = new FakeSheet('檢查紀錄', [overrides.recordHeaders || NEW_HEADERS]);
  const machines = new FakeSheet('機台清單', [['機台號碼', '區域'], ['H2', ''], ['G1', ''], [61, '']]);
  const people = new FakeSheet('人員', [['姓名', '啟用'], ['測試甲', 'Y'], ['測試乙', 'N'], ['測試丙', 'y']]);
  const active = new FakeSpreadsheet([records, machines, people]);
  const specSheet = new FakeSheet('表單回覆 1', overrides.specRows || [
    ['時間戳記', '品名', '下限', '上限'],
    [new Date('2026-12-01T01:00:00Z'), 'ABC-1', 1.5, 2.0],
    [new Date('2026-12-03T01:00:00Z'), 'abc-1', 1.6, 2.1],
    ['2026-12-02T01:00:00Z', 'XYZ-9', 3, 4],
  ]);
  // 預設走過渡期相容路徑（SPEC_SHEET_ID 指向另一份試算表）。specMode: 'active' ＝ 規格分頁「品名規格」在綁定的試算表內
  const byId = { [TEST_SPEC_ID]: new FakeSpreadsheet([specSheet]) };
  let baseProps = { SPEC_SHEET_ID: TEST_SPEC_ID, SPEC_SHEET_NAME: '表單回覆 1', FORM_URL: 'https://example.invalid/form' };
  if (overrides.specMode === 'active') {
    specSheet.name = '品名規格';
    active.sheets.push(specSheet);
    baseProps = { FORM_URL: 'https://example.invalid/form' };
  }
  const props = { ...baseProps, ...(overrides.props || {}) };
  const fake = createFakeGlobals({ active, byId, props, lockFails: overrides.lockFails });
  const ctx = loadGas(fake.globals);
  return { ctx, records, machines, people, active, specSheet, props, ...fake };
}

export function goodInput(extra = {}) {
  return {
    action: 'submit',
    recordId: GOOD_ID,
    machine: 'H2',
    inspector: '測試甲',
    category: '巡檢',
    product: 'abc-1',
    mold: 'twg-10g5by11-6',
    tempUpper: '150',
    tempLower1: '148.5',
    tempLower2: '149',
    tempLower3: '150.5',
    thicknessMin: '1.80',
    thicknessMax: '1.90',
    defects: ['塞孔', '針孔拉傷'],
    judgment: 'OK',
    abnormal: '',
    clientTime: '2026-12-04T09:30:00+08:00',
    ...extra,
  };
}

export function post(env, body) {
  const contents = typeof body === 'string' ? body : JSON.stringify(body);
  env.log.guard.enforce = true; // doPost 路徑上的寫入必須在鎖內
  try {
    const out = env.ctx.doPost({ postData: { contents } });
    const result = JSON.parse(out.getContent());
    assert.deepEqual(env.log.guard.violations, [], 'doPost 路徑上有未持有鎖的寫入');
    return result;
  } finally {
    env.log.guard.enforce = false;
  }
}

export function get(env, params) {
  const out = env.ctx.doGet({ parameter: params });
  return JSON.parse(out.getContent());
}
