'use strict';
/**
 * In-memory fakes of the Google Apps Script services this project uses, and a
 * loader that evaluates every .gs file into one shared global scope (as Apps
 * Script does).
 *
 * The fake Sheets layer mimics the behaviours that matter for correctness:
 *  - strings starting with "'" are stored as text without the apostrophe
 *  - strings starting with "=" become formulas (recorded as injection)
 *  - number-looking strings are coerced to numbers
 *  - writes to data rows of raffle tables while the script lock is NOT held
 *    are recorded as lock violations
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');

const SRC = process.env.RAFFLE_SRC || path.join(__dirname, '..', 'apps-script');

const isDate = (v) => Object.prototype.toString.call(v) === '[object Date]';

function toSignedBytes(buf) {
  return Array.from(buf).map((b) => (b > 127 ? b - 256 : b));
}

function createEnv(opts = {}) {
  const realm = { Date: Date }; // replaced by the script context's Date once created
  const state = {
    sheets: new Map(),
    lockHeld: false,
    lockContended: false, // simulate another execution holding the lock
    lockViolations: [],
    formulaWrites: [],
    mail: [],
    mailQuota: opts.mailQuota == null ? 100 : opts.mailQuota,
    mailThrows: null,
    fetches: [],
    fetchResponse: { code: 201, body: { sid: 'SM123', status: 'queued' } },
    cache: new Map(),
    props: new Map(),
    activeUser: opts.activeUser || '',
    uiAvailable: false,
    uiLog: [],
    uuidSource: null, // optional override for deterministic randomness
    flushes: 0
  };

  function coerce(v) {
    if (typeof v !== 'string') return v;
    if (v.startsWith("'")) return v.slice(1);
    if (v.startsWith('=')) {
      state.formulaWrites.push(v);
      return '#FORMULA:' + v;
    }
    if (/^[+-]?\d+(\.\d+)?$/.test(v.trim()) && v.trim() !== '') return Number(v);
    return v;
  }

  class FakeRange {
    constructor(sheet, row, col, nr, nc) { Object.assign(this, { sheet, row, col, nr, nc }); }
    getValues() {
      const out = [];
      for (let r = 0; r < this.nr; r++) {
        const src = this.sheet.data[this.row - 1 + r] || [];
        const line = [];
        for (let c = 0; c < this.nc; c++) {
          const v = src[this.col - 1 + c];
          line.push(v === undefined ? '' : (isDate(v) ? new realm.Date(v.getTime()) : v));
        }
        out.push(line);
      }
      return out;
    }
    getValue() { return this.getValues()[0][0]; }
    setValues(vals) {
      if (vals.length !== this.nr || vals.some((r) => r.length !== this.nc)) {
        throw new Error('The number of rows/columns in the data does not match the range');
      }
      if (this.row > 1 && this.sheet.guarded && !state.lockHeld) {
        state.lockViolations.push(this.sheet.name + '!R' + this.row);
      }
      for (let r = 0; r < this.nr; r++) {
        const idx = this.row - 1 + r;
        while (this.sheet.data.length <= idx) this.sheet.data.push([]);
        for (let c = 0; c < this.nc; c++) {
          const v = vals[r][c];
          this.sheet.data[idx][this.col - 1 + c] = isDate(v) ? new Date(v.getTime()) : coerce(v);
        }
      }
      return this;
    }
    setValue(v) { return this.setValues([[v]]); }
    setFontWeight() { return this; }
  }

  class FakeSheet {
    constructor(name) { this.name = name; this.data = []; this.guarded = false; }
    getName() { return this.name; }
    setName(n) {
      if (state.sheets.has(n)) throw new Error('A sheet with the name "' + n + '" already exists');
      state.sheets.delete(this.name); this.name = n; this.guarded = GUARDED.has(n); state.sheets.set(n, this);
      return this;
    }
    getLastRow() {
      for (let i = this.data.length - 1; i >= 0; i--) {
        if ((this.data[i] || []).some((v) => v !== '' && v !== undefined && v !== null)) return i + 1;
      }
      return 0;
    }
    getLastColumn() {
      let m = 0;
      this.data.forEach((r) => r.forEach((v, i) => { if (v !== '' && v !== undefined) m = Math.max(m, i + 1); }));
      return m;
    }
    getRange(row, col, nr = 1, nc = 1) {
      if (row < 1 || col < 1) throw new Error('Range out of bounds');
      return new FakeRange(this, row, col, nr, nc);
    }
    setFrozenRows() { return this; }
    /** Test helper: rows as header-keyed objects. */
    objects() {
      const [h, ...rows] = this.data;
      return rows.filter((r) => r.some((v) => v !== '')).map((r) => Object.fromEntries(h.map((k, i) => [k, r[i] === undefined ? '' : r[i]])));
    }
  }

  const GUARDED = new Set(['Guests', 'Tickets', 'Draws', 'Prizes', 'Duplicates', 'Notifications', 'AuditLog']);
  const spreadsheet = {
    getSheetByName: (n) => state.sheets.get(n) || null,
    insertSheet: (n) => {
      if (state.sheets.has(n)) throw new Error('A sheet with the name "' + n + '" already exists');
      const s = new FakeSheet(n);
      s.guarded = GUARDED.has(n);
      state.sheets.set(n, s);
      return s;
    },
    getSheets: () => Array.from(state.sheets.values()),
    deleteSheet: (s) => state.sheets.delete(s.name),
    getId: () => 'fake-spreadsheet-id'
  };

  const ui = {
    alert: (...a) => { state.uiLog.push(a); return 'YES'; },
    prompt: () => ({ getSelectedButton: () => 'OK', getResponseText: () => '' }),
    ButtonSet: { OK: 'OK', OK_CANCEL: 'OK_CANCEL', YES_NO: 'YES_NO' },
    Button: { OK: 'OK', YES: 'YES' },
    createMenu: () => ({ addItem() { return this; }, addSeparator() { return this; }, addToUi() {} }),
    showModalDialog: () => {}
  };

  const globals = {
    console: { log() {}, error() {}, warn() {} },
    SpreadsheetApp: {
      getActiveSpreadsheet: () => spreadsheet,
      flush: () => { state.flushes++; },
      getUi: () => {
        if (!state.uiAvailable) throw new Error('Cannot call SpreadsheetApp.getUi() from this context.');
        return ui;
      }
    },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => {
          if (state.lockContended || state.lockHeld) return false;
          state.lockHeld = true;
          return true;
        },
        releaseLock: () => { state.lockHeld = false; },
        hasLock: () => state.lockHeld
      })
    },
    CacheService: {
      getScriptCache: () => ({
        get: (k) => (state.cache.has(k) ? state.cache.get(k) : null),
        put: (k, v) => { state.cache.set(k, String(v)); },
        remove: (k) => { state.cache.delete(k); }
      })
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (state.props.has(k) ? state.props.get(k) : null),
        setProperty: (k, v) => { state.props.set(k, String(v)); },
        setProperties: (o) => { Object.entries(o).forEach(([k, v]) => state.props.set(k, String(v))); }
      })
    },
    Utilities: {
      getUuid: () => (state.uuidSource ? state.uuidSource() : crypto.randomUUID()),
      DigestAlgorithm: { SHA_256: 'sha256' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, s) => toSignedBytes(crypto.createHash(alg).update(String(s), 'utf8').digest()),
      computeHmacSha256Signature: (v, k) => toSignedBytes(crypto.createHmac('sha256', k).update(v).digest()),
      base64Encode: (s) => Buffer.from(String(s)).toString('base64'),
      base64EncodeWebSafe: (bytes) => Buffer.from(bytes.map((b) => (b < 0 ? b + 256 : b))).toString('base64url'),
      formatDate: (d) => d.toISOString(),
      sleep: () => {}
    },
    MailApp: {
      getRemainingDailyQuota: () => state.mailQuota,
      sendEmail: (m) => {
        if (state.mailThrows) throw new Error(state.mailThrows);
        state.mailQuota--;
        state.mail.push(m);
      }
    },
    UrlFetchApp: {
      fetch: (url, params) => {
        state.fetches.push({ url, params });
        const r = state.fetchResponse;
        return { getResponseCode: () => r.code, getContentText: () => JSON.stringify(r.body) };
      }
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => state.activeUser }),
      getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }),
      getScriptTimeZone: () => 'America/New_York'
    },
    ScriptApp: { getService: () => ({ getUrl: () => state.serviceUrl || 'https://script.google.com/macros/s/FAKE/exec' }) },
    HtmlService: {
      XFrameOptionsMode: { ALLOWALL: 'ALLOWALL', DEFAULT: 'DEFAULT' },
      createTemplateFromFile: (name) => {
        const t = {
          evaluate: () => {
            const out = { file: name, vars: { ...t }, title: '', frame: 'DEFAULT', setTitle(x) { this.title = x; return this; }, addMetaTag() { return this; },
              setXFrameOptionsMode(m) { this.frame = m; return this; } };
            return out;
          }
        };
        return t;
      },
      createHtmlOutputFromFile: (name) => ({ getContent: () => fs.readFileSync(path.join(SRC, name + '.html'), 'utf8') }),
      createHtmlOutput: () => ({ setWidth() { return this; }, setHeight() { return this; } })
    }
  };

  const ctx = vm.createContext(globals);
  realm.Date = vm.runInContext('Date', ctx);
  const files = fs.readdirSync(SRC).filter((f) => f.endsWith('.gs')).sort();
  for (const f of files) {
    vm.runInContext(fs.readFileSync(path.join(SRC, f), 'utf8'), ctx, { filename: f });
  }

  /** Simulates the start of a new Apps Script execution (fresh in-memory state). */
  function newExecution() {
    vm.runInContext('db_ = { sheets: {}, cols: {}, rows: {} }; getSettings_.memo = null;', ctx);
  }

  /** Run a "public" function as a fresh execution and deep-copy the result (as google.script.run would). */
  function run(fnName, ...args) {
    newExecution();
    const r = ctx[fnName](...args);
    if (state.lockHeld) throw new Error(fnName + ' returned while still holding the lock');
    return r === undefined ? r : JSON.parse(JSON.stringify(r));
  }

  function table(name) {
    const s = state.sheets.get(name);
    return s ? s.objects() : [];
  }

  return { ctx, state, run, newExecution, table };
}

let seq = 0;
function guestInput(overrides = {}) {
  seq++;
  const n = String(seq).padStart(4, '0');
  return {
    firstName: 'Guest' + String.fromCharCode(65 + (seq % 26)),
    lastName: 'Tester' + n.replace(/\d/g, (d) => 'abcdefghij'[d]),
    phone: '(410) 555-' + n,
    email: 'guest' + n + '@example.com',
    rulesAccepted: true,
    ageConfirmed: true,
    emailConsent: false,
    ...overrides
  };
}

/** Sets a passcode and returns a staff session token. */
function login(env, name = 'Sam') {
  env.newExecution();
  env.ctx.setStaffPasscode_('touchdown-2026');
  const r = env.run('staffLogin', name, 'touchdown-2026');
  if (!r.ok) throw new Error('login failed: ' + r.message);
  return r.token;
}

module.exports = { createEnv, guestInput, login };
