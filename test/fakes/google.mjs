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
  }
  getName() { return this.name; }
  getMaxRows() { return Math.max(this.maxRows, this.rows.length); }
  insertRowsAfter(pos, n) {
    if (pos > this.getMaxRows()) throw new Error('insertRowsAfter 超出範圍');
    this.maxRows = this.getMaxRows() + n;
  }
  getLastRow() { return this.rows.length; }
  getDataRange() { return { getValues: () => this.rows.map((r) => r.slice()) }; }
  setFrozenRows(n) { this.frozenRows = n; }
  appendRow(row) { this.writes++; this.rows.push(row.slice()); }
  getRange(r, c, nr = 1, nc = 1) {
    const sheet = this;
    return {
      getValues() {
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
        for (let j = 0; j < nc; j++) {
          sheet.numberFormats[c + j] = fmt;
          for (let i = 0; i < nr; i++) sheet.cellFormats[(r + i) + ',' + (c + j)] = fmt;
        }
      },
      setValues(vals) {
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
  constructor(sheets = []) { this.sheets = sheets; }
  getSheetByName(name) { return this.sheets.find((s) => s.name === name) || null; }
  insertSheet(name) {
    if (this.getSheetByName(name)) throw new Error('分頁已存在：' + name);
    const s = new FakeSheet(name);
    this.sheets.push(s);
    return s;
  }
}

/**
 * 建立一組假的全域服務。
 * opts: { active: FakeSpreadsheet, byId: {id: FakeSpreadsheet}, props: {}, lockFails: boolean }
 */
export function createFakeGlobals(opts = {}) {
  const log = { lockAcquired: 0, lockReleased: 0, openById: [], errors: [] };
  const props = opts.props || {};
  const state = { lockFails: !!opts.lockFails };
  const globals = {
    SpreadsheetApp: {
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
          if (state.lockFails) throw new Error('Lock timeout');
          log.lockAcquired++;
        },
        releaseLock() { log.lockReleased++; },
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
