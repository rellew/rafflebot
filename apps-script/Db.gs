/**
 * Db.gs — a small table layer over Google Sheets.
 *
 * Each tab is a table whose first row is the header. Columns are looked up by
 * header name, so extra columns added by hand on the right are harmless.
 * Reads are memoized for the duration of one execution and invalidated on
 * every write to that table.
 *
 * All writes that must be consistent with a prior read happen while holding
 * the script lock (see withLock_).
 */

var SCHEMA = {
  Guests: ['GuestId', 'RegisteredAt', 'FirstName', 'LastName', 'Phone', 'Email', 'EmailKey',
    'RulesAcceptedAt', 'AgeConfirmed', 'EmailConsent', 'EmailConsentAt', 'SmsConsent', 'SmsConsentAt',
    'ConsentVersion', 'UnsubscribedAt', 'Status', 'Notes'],
  Tickets: ['TicketId', 'GuestId', 'GuestName', 'IssuedAt', 'Status', 'DrawId'],
  Prizes: ['PrizeId', 'Name', 'Description', 'Sponsor', 'Quantity', 'Active', 'CreatedAt', 'UpdatedAt'],
  Draws: ['DrawId', 'DrawnAt', 'Round', 'PrizeId', 'PrizeName', 'TicketId', 'GuestId', 'WinnerName',
    'WinMode', 'EligibleTickets', 'Status', 'ClaimDeadline', 'ResolvedAt', 'ResolvedBy', 'LateClaim',
    'RedrawOf', 'RedrawnAs', 'DrawnBy'],
  Notifications: ['NotificationId', 'DrawId', 'GuestId', 'Channel', 'Recipient', 'Status', 'Detail',
    'AttemptedAt', 'Actor'],
  Duplicates: ['LoggedAt', 'Reason', 'FirstName', 'LastName', 'Phone', 'Email', 'MatchedGuestId'],
  AuditLog: ['At', 'Actor', 'Action', 'Details']
};

var db_ = { sheets: {}, cols: {}, rows: {} };

function spreadsheet_() {
  // The script is bound to the raffle spreadsheet (Extensions → Apps Script),
  // which also lets us use the narrow "spreadsheets.currentonly" scope.
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  if (!ss) throw new Error('This script must be created from the raffle spreadsheet (Extensions → Apps Script).');
  return ss;
}

/** Returns the sheet for a table, creating it with headers if missing. */
function sheet_(name) {
  if (db_.sheets[name]) return db_.sheets[name];
  var headers = SCHEMA[name];
  if (!headers) throw new Error('Unknown table ' + name);
  var ss = spreadsheet_();
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  var lastCol = Math.max(sh.getLastColumn(), 1);
  var actual = sh.getRange(1, 1, 1, lastCol).getValues()[0];
  var cols = {};
  for (var i = 0; i < actual.length; i++) if (actual[i] !== '') cols[actual[i]] = i;
  var missing = headers.filter(function (h) { return !cols.hasOwnProperty(h); });
  if (missing.length) {
    // Append missing columns (e.g. after an upgrade) instead of failing.
    var start = lastCol + 1;
    if (sh.getLastColumn() === 0) start = 1;
    sh.getRange(1, start, 1, missing.length).setValues([missing]).setFontWeight('bold');
    for (var m = 0; m < missing.length; m++) cols[missing[m]] = start - 1 + m;
  }
  db_.sheets[name] = sh;
  db_.cols[name] = cols;
  return sh;
}

function width_(name) {
  var cols = db_.cols[name];
  var w = 0;
  for (var k in cols) w = Math.max(w, cols[k] + 1);
  return w;
}

/** Reads all rows of a table as objects. Each object has a non-enumerable _row (1-based). */
function readTable_(name) {
  if (db_.rows[name]) return db_.rows[name];
  var sh = sheet_(name);
  var cols = db_.cols[name];
  var last = sh.getLastRow();
  var out = [];
  if (last >= 2) {
    var values = sh.getRange(2, 1, last - 1, width_(name)).getValues();
    for (var r = 0; r < values.length; r++) {
      var row = values[r];
      var first = row[cols[SCHEMA[name][0]]];
      if (first === '' || first == null) continue; // skip blank / cleared rows
      var obj = {};
      for (var h in cols) obj[h] = row[cols[h]];
      Object.defineProperty(obj, '_row', { value: r + 2, enumerable: false });
      out.push(obj);
    }
  }
  db_.rows[name] = out;
  return out;
}

function objToRow_(name, obj) {
  var cols = db_.cols[name];
  var row = [];
  for (var i = 0; i < width_(name); i++) row.push('');
  for (var k in obj) {
    if (cols.hasOwnProperty(k)) row[cols[k]] = sanitizeCell(obj[k] == null ? '' : obj[k]);
  }
  return row;
}

function appendRows_(name, objs) {
  if (!objs.length) return;
  var sh = sheet_(name);
  var rows = objs.map(function (o) { return objToRow_(name, o); });
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
  db_.rows[name] = null;
}

/** Writes the given fields of an existing row (row object from readTable_). */
function updateRow_(name, rowObj, patch) {
  var sh = sheet_(name);
  var cols = db_.cols[name];
  var rowNum = rowObj._row;
  if (!rowNum) throw new Error('updateRow_: row has no position');
  var keys = Object.keys(patch).filter(function (k) { return cols.hasOwnProperty(k); });
  if (!keys.length) return;
  // Write one contiguous block covering all touched columns, to keep it to one API call.
  var idx = keys.map(function (k) { return cols[k]; });
  var lo = Math.min.apply(null, idx), hi = Math.max.apply(null, idx);
  var range = sh.getRange(rowNum, lo + 1, 1, hi - lo + 1);
  var current = range.getValues()[0];
  for (var i = 0; i < keys.length; i++) {
    var v = patch[keys[i]];
    current[cols[keys[i]] - lo] = sanitizeCell(v == null ? '' : v);
    rowObj[keys[i]] = v;
  }
  // Re-sanitize untouched cells read back as plain values (e.g. "+1555…" phone text).
  for (var j = 0; j < current.length; j++) current[j] = sanitizeCell(current[j]);
  range.setValues([current]);
  db_.rows[name] = null;
}

function indexBy_(rows, key) {
  var m = {};
  for (var i = 0; i < rows.length; i++) m[rows[i][key]] = rows[i];
  return m;
}

/** Clears the per-execution read cache (used after waiting on the lock). */
function resetCache_() {
  db_.rows = {};
}

/**
 * Runs fn while holding the script-wide lock, so read-check-write sequences
 * (registration, drawing, claiming) can never interleave.
 */
function withLock_(timeoutMs, fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(timeoutMs)) {
    var err = new Error('BUSY');
    err.busy = true;
    throw err;
  }
  try {
    resetCache_(); // data may have changed while we waited
    var result = fn();
    SpreadsheetApp.flush();
    invalidateWins_(); // guests' live-ticket screens must see new draws/claims promptly
    return result;
  } finally {
    lock.releaseLock();
  }
}

function randomHex_() {
  // Utilities.getUuid() returns a random (v4) UUID. Skip the fixed version
  // nibble (index 12) so all 52 bits we use are random.
  var u = Utilities.getUuid().replace(/-/g, '');
  return u.slice(0, 12) + u.slice(13, 16) + u.slice(17, 20);
}

function audit_(actor, action, details) {
  appendRows_('AuditLog', [{
    At: new Date(),
    Actor: actor || 'system',
    Action: action,
    Details: typeof details === 'string' ? details : JSON.stringify(details || {})
  }]);
}
