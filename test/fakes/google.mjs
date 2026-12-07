// 假的 Google Apps Script 服務，供 Node 測試使用。不連任何網路。
import { randomUUID } from 'node:crypto';

// 模擬真實 Sheet：格式不是純文字（'@'）時，看起來像數字／布林／日期的字串會被轉型
export function coerce(v, fmt) {
  if (fmt === '@' || typeof v !== 'string') return v;
  if (/^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  if (/^[-+]?\d+(\.\d*)?([eE][-+]?\d+)?$/.test(v)) return Number(v);
  if (/^\d{1,4}-\d{1,2}(-\d{1,2})?$/.test(v)) return new Date(2000, 0, 1); // 日期（內容不重要）
  return v;
}

export class FakeSheet {
  constructor(name, rows = []) {
    this.name = name;
    this.rows = rows.map((r) => r.slice());
    this.frozenRows = 0;
    this.writes = 0; // 寫入次數（用來檢查「不動既有分頁」）
    this.numberFormats = {}; // 欄號 -> 格式（任何 setNumberFormat 呼叫都會記錄）
    this.cellFormats = {}; // "列,欄" -> 格式（逐格；insertRowsAfter 新增的列沒有格式）
    this.maxRows = 1000;
    this.maxCols = 26;
    this.hidden = false;
    this.formatCalls = 0; // setNumberFormat 呼叫次數（Range 或 RangeList 各算 1 次）
    this.guard = null; // 由 createFakeGlobals 設定：{held, enforce, violations, calls}
  }
  // 寫入類操作：記錄呼叫順序；寫入路徑（enforce）上未持有鎖就記為違規並丟錯
  touch_(op, isWrite) {
    const g = this.guard;
    if (!g) return;
    g.calls.push(op);
    if (isWrite && g.enforce && !g.held) {
      g.violations.push(op);
      throw new Error('未持有鎖就呼叫 ' + op);
    }
  }
  getName() { return this.name; }
  getMaxRows() { return Math.max(this.maxRows, this.rows.length); }
  getMaxColumns() { return this.maxCols; }
  insertColumnsAfter(pos, n) {
    this.touch_('insertColumnsAfter', true);
    this.maxCols += n;
    this.insertedColumns = (this.insertedColumns || []).concat([[pos, n]]); // 記錄插欄動作，供測試檢查
    // 和真實行為一致：pos 之後的資料往右位移，新欄為空白；欄格式跟著位移
    for (const r of this.rows) {
      if (r.length > pos) r.splice(pos, 0, ...new Array(n).fill(''));
    }
    const shift = (map, keyOf, build) => {
      const out = {};
      for (const k of Object.keys(map)) {
        const [row, col] = keyOf(k);
        out[build(row, col > pos ? col + n : col)] = map[k];
      }
      return out;
    };
    this.numberFormats = shift(this.numberFormats, (k) => [null, Number(k)], (_r, c) => String(c));
    this.cellFormats = shift(this.cellFormats, (k) => k.split(',').map(Number), (r, c) => r + ',' + c);
  }
  hideSheet() { this.touch_('hideSheet', true); this.hidden = true; }
  isSheetHidden() { return this.hidden; }
  insertRowsAfter(pos, n) {
    if (pos > this.getMaxRows()) throw new Error('insertRowsAfter 超出範圍');
    this.touch_('insertRowsAfter', true);
    this.maxRows = this.getMaxRows() + n;
  }
  // 和真實行為一致：忽略尾端全空白列
  getLastRow() {
    let last = 0;
    this.rows.forEach((r, i) => {
      if (r.some((v) => v !== undefined && v !== null && v !== '')) last = i + 1;
    });
    return last;
  }
  getDataRange() {
    return { getValues: () => { this.touch_('read', false); return this.rows.slice(0, this.getLastRow()).map((r) => r.slice()); } };
  }
  setFrozenRows(n) { this.frozenRows = n; }
  appendRow() { throw new Error('後端不應使用 appendRow（會被 Sheet 自動轉型）'); }
  getRangeList(a1s) {
    const sheet = this;
    return {
      setNumberFormat(fmt) {
        sheet.touch_('setNumberFormat', true);
        sheet.formatCalls++;
        for (const a of a1s) {
          const m = /^([A-Z])([0-9]+)$/.exec(a);
          if (!m) throw new Error('不支援的 A1 標記：' + a);
          const c = m[1].charCodeAt(0) - 64;
          const r = Number(m[2]);
          sheet.numberFormats[c] = fmt;
          sheet.cellFormats[r + ',' + c] = fmt;
        }
      },
      // 3.6 期：RangeList.setValue（每格設同一個值）。sheet.rangeListWrites 記錄每次呼叫的格數
      setValue(v) {
        sheet.touch_('setValue', true);
        sheet.writes++;
        (sheet.rangeListWrites = sheet.rangeListWrites || []).push(a1s.length);
        for (const a of a1s) {
          const m = /^([A-Z])([0-9]+)$/.exec(a);
          if (!m) throw new Error('不支援的 A1 標記：' + a);
          const c = m[1].charCodeAt(0) - 64;
          const r = Number(m[2]);
          if (r > sheet.getMaxRows()) throw new Error('setValue 超出工作表範圍');
          while (sheet.rows.length < r) sheet.rows.push([]);
          sheet.rows[r - 1][c - 1] = coerce(v, sheet.cellFormats[r + ',' + c]);
        }
      },
    };
  }
  getRange(r, c, nr = 1, nc = 1) {
    const sheet = this;
    return {
      getValues() {
        sheet.touch_('read', false);
        const out = [];
        for (let i = 0; i < nr; i++) {
          const row = sheet.rows[r - 1 + i] || [];
          const o = [];
          for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]);
          out.push(o);
        }
        return out;
      },
      setNumberFormat(fmt) {
        sheet.touch_('setNumberFormat', true);
        sheet.formatCalls++;
        for (let j = 0; j < nc; j++) {
          sheet.numberFormats[c + j] = fmt;
          for (let i = 0; i < nr; i++) sheet.cellFormats[(r + i) + ',' + (c + j)] = fmt;
        }
      },
      setValues(vals) {
        sheet.touch_('setValues', true);
        sheet.writes++;
        if (r + nr - 1 > sheet.getMaxRows()) throw new Error('setValues 超出工作表範圍');
        for (let i = 0; i < nr; i++) {
          while (sheet.rows.length < r + i) sheet.rows.push([]);
          for (let j = 0; j < nc; j++) sheet.rows[r - 1 + i][c - 1 + j] = coerce(vals[i][j], sheet.cellFormats[(r + i) + ',' + (c + j)]);
        }
      },
    };
  }
}

export class FakeSpreadsheet {
  constructor(sheets = []) { this.sheets = sheets; this.guard = null; }
  setGuard(g) { this.guard = g; this.sheets.forEach((s) => { s.guard = g; }); }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  insertSheet(name) {
    if (this.getSheetByName(name)) throw new Error('分頁已存在：' + name);
    if (this.guard && this.guard.enforce && !this.guard.held) {
      this.guard.violations.push('insertSheet');
      throw new Error('未持有鎖就呼叫 insertSheet');
    }
    const s = new FakeSheet(name);
    s.guard = this.guard;
    this.sheets.push(s);
    return s;
  }
}

/**
 * 建立一組假的全域服務。
 * opts: { active: FakeSpreadsheet, byId: {id: FakeSpreadsheet}, props: {}, lockFails: boolean }
 */
export function createFakeGlobals(opts = {}) {
  const guard = { held: false, enforce: false, violations: [], calls: [] };
  const log = { lockAcquired: 0, lockReleased: 0, openById: [], errors: [], guard };
  if (opts.active) opts.active.setGuard(guard);
  Object.values(opts.byId || {}).forEach((s) => s.setGuard(guard));
  const props = opts.props || {};
  const state = { lockFails: !!opts.lockFails };
  const globals = {
    SpreadsheetApp: {
      flush: () => {
        guard.calls.push('flush');
        if (guard.enforce && !guard.held) {
          guard.violations.push('flush');
          throw new Error('未持有鎖就呼叫 flush');
        }
      },
      getActiveSpreadsheet: () => opts.active,
      openById: (id) => {
        log.openById.push(id);
        const s = (opts.byId || {})[id];
        if (!s) throw new Error('找不到試算表');
        return s;
      },
    },
    LockService: {
      getScriptLock: () => ({
        waitLock() {
          guard.calls.push('waitLock');
          if (state.lockFails) throw new Error('Lock timeout');
          guard.held = true;
          log.lockAcquired++;
        },
        releaseLock() { guard.calls.push('releaseLock'); guard.held = false; log.lockReleased++; },
      }),
    },
    ContentService: {
      MimeType: { JSON: 'JSON', TEXT: 'TEXT' },
      createTextOutput(text) {
        return {
          text,
          mime: null,
          setMimeType(m) { this.mime = m; return this; },
          getContent() { return this.text; },
          getMimeType() { return this.mime; },
        };
      },
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (Object.prototype.hasOwnProperty.call(props, k) ? props[k] : null),
      }),
    },
    console: { error: (...a) => log.errors.push(a.join(' ')), log() {} },
    Utilities: { getUuid: () => randomUUID() },
  };
  return { globals, log, state };
}
