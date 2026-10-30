/**
 * Core.gs — pure logic with no Google service dependencies.
 *
 * Everything here is deterministic given its inputs (randomness is injected),
 * so it is unit-tested directly in Node (see /test).
 */

var EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;
var PHONE_RE = /^(\+1\s?)?(\(\d{3}\)|\d{3})[ .-]?\d{3}[ .-]?\d{4}$/;

// Crockford base32: no I, L, O, U, so codes are easy to read aloud and type.
var CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

var DRAW_STATUS = {
  AWAITING: 'Awaiting Claim',
  CLAIMED: 'Claimed',
  EXPIRED: 'Expired',
  FORFEITED: 'Forfeited'
};

var TICKET_STATUS = { ELIGIBLE: 'Eligible', WON: 'Won', VOID: 'Void' };
var GUEST_STATUS = { ACTIVE: 'Active', DISQUALIFIED: 'Disqualified' };
var WIN_MODE = { PER_TICKET: 'PER_TICKET', PER_PERSON: 'PER_PERSON' };

// ---------------------------------------------------------------------------
// Normalization & validation
// ---------------------------------------------------------------------------

function normalizeEmail(raw) {
  return String(raw == null ? '' : raw).trim().toLowerCase();
}

/**
 * Key used for duplicate detection only (the normalized email is what we send
 * to). Collapses common aliasing tricks: "+tag" suffixes on any domain, and
 * dots in Gmail local parts.
 */
function emailDedupeKey(email) {
  var e = normalizeEmail(email);
  var at = e.lastIndexOf('@');
  if (at < 1) return e;
  var local = e.slice(0, at);
  var domain = e.slice(at + 1);
  var plus = local.indexOf('+');
  if (plus > 0) local = local.slice(0, plus);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  return local + '@' + domain;
}

/** Returns E.164 ("+15551234567") or null if not a valid US number. */
function normalizePhone(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!PHONE_RE.test(s)) return null;
  var digits = s.replace(/\D/g, '');
  if (digits.length === 11 && digits.charAt(0) === '1') digits = digits.slice(1);
  if (digits.length !== 10) return null;
  // NANP: area code and exchange cannot start with 0 or 1.
  if (/[01]/.test(digits.charAt(0)) || /[01]/.test(digits.charAt(3))) return null;
  return '+1' + digits;
}

function formatPhone(e164) {
  var d = String(e164 || '').replace(/\D/g, '');
  if (d.length === 11 && d.charAt(0) === '1') d = d.slice(1);
  if (d.length !== 10) return String(e164 || '');
  return '(' + d.slice(0, 3) + ') ' + d.slice(3, 6) + '-' + d.slice(6);
}

/** Trims, collapses whitespace, caps length. Returns null if not a plausible name. */
function cleanName(raw) {
  var s = String(raw == null ? '' : raw).replace(/\s+/g, ' ').trim();
  if (!s || s.length > 50) return null;
  if (!/[A-Za-zÀ-ɏ]/.test(s)) return null;
  if (/[<>{}\[\]\\\/=@#$%^*_|~`"]/.test(s)) return null;
  return s;
}

function isTruthy(v) {
  return v === true || v === 'true' || v === 'on' || v === 'yes' || v === 1 || v === '1';
}

/**
 * Validates a raw registration payload.
 * @return {{ok:boolean, errors:Object, value:Object}}
 */
function validateRegistration(input, opts) {
  input = input || {};
  opts = opts || {};
  var errors = {};
  var firstName = cleanName(input.firstName);
  var lastName = cleanName(input.lastName);
  var email = normalizeEmail(input.email);
  var phone = normalizePhone(input.phone);

  if (!firstName) errors.firstName = 'Please enter your first name.';
  if (!lastName) errors.lastName = 'Please enter your last name.';
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) errors.email = 'Please enter a valid email address.';
  if (!phone) errors.phone = 'Please enter a valid US mobile number, e.g. (555) 123-4567.';
  if (!isTruthy(input.rulesAccepted)) errors.rulesAccepted = 'Please accept the raffle rules to enter.';
  if (opts.requireAge21 && !isTruthy(input.ageConfirmed)) errors.ageConfirmed = 'You must be 21 or older to enter.';

  return {
    ok: Object.keys(errors).length === 0,
    errors: errors,
    value: {
      firstName: firstName,
      lastName: lastName,
      email: email,
      emailKey: emailDedupeKey(email),
      phone: phone,
      ageConfirmed: isTruthy(input.ageConfirmed),
      emailConsent: isTruthy(input.emailConsent),
      smsConsent: opts.offerSmsMarketing ? isTruthy(input.smsConsent) : false
    }
  };
}

// ---------------------------------------------------------------------------
// Randomness
// ---------------------------------------------------------------------------

var TWO_POW_52 = 4503599627370496;

/**
 * Uniform random integer in [0, n) with no modulo bias.
 * @param {number} n
 * @param {function():string} randomHex returns >= 13 random hex chars
 */
function randomIntBelow(n, randomHex) {
  if (!(n >= 1) || Math.floor(n) !== n) throw new Error('randomIntBelow: n must be a positive integer');
  if (n === 1) return 0;
  var limit = Math.floor(TWO_POW_52 / n) * n;
  for (var i = 0; i < 1000; i++) {
    var x = parseInt(randomHex().slice(0, 13), 16); // 52 bits
    if (x < limit) return x % n;
  }
  throw new Error('randomIntBelow: random source failed');
}

/** Random code like "K7QM-4XZ2" (8 chars = 40 bits), optionally prefixed. */
function makeCode(prefix, randomHex) {
  var s = '';
  for (var i = 0; i < 8; i++) {
    s += CODE_ALPHABET.charAt(randomIntBelow(32, randomHex));
    if (i === 3) s += '-';
  }
  return prefix ? prefix + '-' + s : s;
}

/** Generates a code not present in `existing` (an object used as a set). Adds it. */
function uniqueCode(prefix, existing, randomHex) {
  for (var i = 0; i < 50; i++) {
    var c = makeCode(prefix, randomHex);
    if (!existing[c]) {
      existing[c] = true;
      return c;
    }
  }
  throw new Error('Could not generate a unique code');
}

// ---------------------------------------------------------------------------
// Draw eligibility & status
// ---------------------------------------------------------------------------

/**
 * Returns eligible tickets.
 *  - ticket must be Eligible
 *  - guest must exist and be Active (a ticket whose guest row never got written
 *    is ignored; see Registration.gs write ordering)
 *  - PER_PERSON mode: guests who have ever been drawn are excluded entirely
 */
function eligibleTickets(tickets, guestsById, draws, mode) {
  var excluded = {};
  if (mode === WIN_MODE.PER_PERSON) {
    for (var i = 0; i < draws.length; i++) excluded[draws[i].GuestId] = true;
  }
  var out = [];
  for (var j = 0; j < tickets.length; j++) {
    var t = tickets[j];
    if (t.Status !== TICKET_STATUS.ELIGIBLE) continue;
    var g = guestsById[t.GuestId];
    if (!g || g.Status !== GUEST_STATUS.ACTIVE) continue;
    if (excluded[t.GuestId]) continue;
    out.push(t);
  }
  return out;
}

function toMs(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return v.getTime();
  if (typeof v === 'number') return v;
  var t = new Date(v).getTime();
  return isNaN(t) ? null : t;
}

/** Status taking the claim deadline into account, even if not yet persisted. */
function effectiveDrawStatus(draw, nowMs) {
  if (draw.Status === DRAW_STATUS.AWAITING) {
    var deadline = toMs(draw.ClaimDeadline);
    if (deadline && nowMs > deadline) return DRAW_STATUS.EXPIRED;
  }
  return draw.Status;
}

/** A draw counts against prize inventory while awaiting claim or claimed. */
function drawHoldsInventory(status) {
  return status === DRAW_STATUS.AWAITING || status === DRAW_STATUS.CLAIMED;
}

function prizeRemaining(prize, draws, nowMs) {
  var used = 0;
  for (var i = 0; i < draws.length; i++) {
    var d = draws[i];
    if (d.PrizeId === prize.PrizeId && drawHoldsInventory(effectiveDrawStatus(d, nowMs))) used++;
  }
  return Math.max(0, Number(prize.Quantity || 0) - used);
}

// ---------------------------------------------------------------------------
// Privacy helpers
// ---------------------------------------------------------------------------

function publicName(first, last) {
  var f = String(first || '').trim();
  var l = String(last || '').trim();
  return l ? f + ' ' + l.charAt(0).toUpperCase() + '.' : f;
}

function maskEmail(email) {
  var e = String(email || '');
  var at = e.indexOf('@');
  if (at < 1) return e ? '***' : '';
  return e.charAt(0) + '***' + e.slice(at);
}

function maskPhone(phone) {
  var d = String(phone || '').replace(/\D/g, '');
  return d.length >= 4 ? '***-***-' + d.slice(-4) : '';
}

/**
 * Prevents spreadsheet formula injection: a guest typing "=IMPORTXML(...)"
 * as their name must be stored as text. The leading apostrophe is Sheets'
 * text marker and is not part of the stored value.
 */
function sanitizeCell(v) {
  if (typeof v !== 'string') return v;
  // Formula prefixes, plus number/date-looking text that Sheets would
  // otherwise silently convert (e.g. a code like "2026-1012").
  if (/^[=+\-@]/.test(v) || /^[0-9][0-9 .,:\/\-]*$/.test(v)) return "'" + v;
  return v;
}

/** Normalized string for staff search matching. */
function searchKey(s) {
  return String(s == null ? '' : s).toLowerCase().replace(/[\s\-().+]/g, '');
}
