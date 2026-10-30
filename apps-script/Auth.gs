/**
 * Auth.gs — staff passcode login for the dashboard.
 *
 * Why a passcode instead of Google sign-in: bar staff share a tablet and
 * usually don't have Google accounts in the bar's domain, and Apps Script
 * cannot reliably identify consumer Google users visiting a web app that runs
 * as the owner. A long shared passcode, salted+hashed in Script Properties,
 * with server-side sessions and brute-force throttling, is the practical
 * secure option.
 */

var SESSION_TTL_SECONDS = 6 * 60 * 60; // CacheService maximum; one game fits easily
var MAX_FAILS = 20;                     // per 10 minutes, across all clients
var FAIL_WINDOW_SECONDS = 10 * 60;
var MIN_PASSCODE_LENGTH = 8;

function hashPasscode_(salt, passcode) {
  var h = salt + ':' + passcode;
  for (var i = 0; i < 500; i++) {
    var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, h, Utilities.Charset.UTF_8);
    h = bytesToHex_(bytes);
  }
  return h;
}

function bytesToHex_(bytes) {
  return bytes.map(function (b) { return ((b < 0 ? b + 256 : b) + 0x100).toString(16).slice(1); }).join('');
}

function setStaffPasscode_(passcode) {
  passcode = String(passcode || '');
  if (passcode.length < MIN_PASSCODE_LENGTH) {
    throw new Error('Passcode must be at least ' + MIN_PASSCODE_LENGTH + ' characters.');
  }
  var salt = Utilities.getUuid();
  var props = PropertiesService.getScriptProperties();
  props.setProperties({ STAFF_SALT: salt, STAFF_HASH: hashPasscode_(salt, passcode) });
  // Changing the passcode signs everyone out.
  props.setProperty('SESSION_EPOCH', Utilities.getUuid());
}

function constantTimeEquals_(a, b) {
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Public (called from the dashboard). */
function staffLogin(staffName, passcode) {
  var cache = CacheService.getScriptCache();
  var fails = parseInt(cache.get('auth_fails') || '0', 10);
  if (fails >= MAX_FAILS) {
    return { ok: false, message: 'Too many attempts. Wait 10 minutes, or the sheet owner can reset the passcode.' };
  }
  var props = PropertiesService.getScriptProperties();
  var salt = props.getProperty('STAFF_SALT');
  var hash = props.getProperty('STAFF_HASH');
  if (!salt || !hash) {
    return { ok: false, message: 'No staff passcode set yet. In the Google Sheet use Raffle → Set staff passcode.' };
  }
  var name = String(staffName || '').replace(/\s+/g, ' ').trim().slice(0, 30);
  if (!name) return { ok: false, message: 'Enter your name so draws and claims are attributed to you.' };

  if (!constantTimeEquals_(hashPasscode_(salt, String(passcode || '')), hash)) {
    cache.put('auth_fails', String(fails + 1), FAIL_WINDOW_SECONDS);
    Utilities.sleep(1000);
    return { ok: false, message: 'Incorrect passcode.' };
  }
  var token = Utilities.getUuid() + Utilities.getUuid();
  cache.put('sess_' + token, JSON.stringify({
    name: name,
    epoch: props.getProperty('SESSION_EPOCH') || ''
  }), SESSION_TTL_SECONDS);
  withLock_(10000, function () { audit_(name, 'login', ''); });
  return { ok: true, token: token, name: name };
}

/** Public. */
function staffLogout(token) {
  if (token) CacheService.getScriptCache().remove('sess_' + token);
  return { ok: true };
}

/** Returns the staff name for a valid session token, or throws AUTH. */
function requireStaff_(token) {
  var raw = token && /^[0-9a-f-]{20,100}$/i.test(token)
    ? CacheService.getScriptCache().get('sess_' + token) : null;
  if (raw) {
    var s = JSON.parse(raw);
    var epoch = PropertiesService.getScriptProperties().getProperty('SESSION_EPOCH') || '';
    if (s.epoch === epoch) return s.name;
  }
  var err = new Error('AUTH');
  err.auth = true;
  throw err;
}

/**
 * Guard for functions that must only run from the spreadsheet's Raffle menu.
 * Every top-level Apps Script function without a trailing underscore can be
 * called from a browser via google.script.run, so menu handlers verify they
 * are running as the signed-in spreadsheet user with a UI available.
 */
function assertSpreadsheetUser_() {
  var active = '';
  try { active = Session.getActiveUser().getEmail(); } catch (e) { active = ''; }
  if (!active) throw new Error('This action can only be run from the Google Sheet Raffle menu.');
  SpreadsheetApp.getUi(); // throws outside a spreadsheet UI context
}
