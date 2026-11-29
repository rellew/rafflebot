/**
 * Config.gs — event settings and legal/consent wording.
 *
 * Settings are stored as JSON in Script Properties and edited from the staff
 * dashboard (Settings tab). Consent wording is versioned: whenever you change
 * any of the CONSENT_TEXT strings, bump CONSENT_VERSION so each guest record
 * shows exactly which wording they agreed to.
 */

var CONSENT_VERSION = '2026-10-v1';

var CONSENT_TEXT = {
  rules: 'I understand that entry is limited to one registration per person, that each registration ' +
    'includes five raffle tickets, and that I must be present at Skye Bar to claim a prize.',
  age: 'I am 21 years of age or older.',
  winnerContact: 'If you win, we will contact you at the email address (and, if enabled, the mobile number) ' +
    'you provide, only about this raffle. Msg & data rates may apply. Reply STOP to opt out of texts.',
  email: 'I agree to receive promotional emails and marketing communications from Skye Bar. I understand ' +
    'that my consent is optional and is not required to participate in the raffle.',
  sms: 'I agree to receive recurring automated promotional text messages from Skye Bar at the mobile number ' +
    'provided. Consent is not a condition of entry or purchase. Msg frequency varies. Msg & data rates may ' +
    'apply. Reply STOP to opt out, HELP for help.'
};

var TV_MODES = ['winners', 'enter', 'prizes', 'message', 'rotate'];

var DEFAULT_SETTINGS = {
  venueName: 'Skye Bar',
  raffleTitle: 'Super Bowl Swag Raffle',
  eventName: 'Super Bowl Party',
  ticketsPerGuest: 5,
  registrationOpen: true,
  winMode: 'PER_PERSON',         // or 'PER_TICKET' (literal: this file may load before Core.gs)
  claimMinutes: 15,               // 0 = no deadline
  notifyEmail: true,
  notifySms: false,               // requires Twilio credentials (see docs/DEPLOYMENT.md)
  requireAge21: true,
  offerSmsMarketing: false,       // shows the separate SMS marketing checkbox
  displayCount: 8,                // winners shown on the TV display
  claimLocation: 'the prize table', // where winners go: "Come to ___ to claim your prize"
  tvMode: 'winners',              // TV screen: winners | enter | prizes | message | rotate
  tvMessage: '',                  // text for the TV's message screen
  rounds: ['Pregame', '1st Quarter', '2nd Quarter', 'Halftime', '3rd Quarter', '4th Quarter', 'Postgame'],
  privacyContact: '',             // e.g. an email address for privacy requests
  officialRulesUrl: ''            // link to the official rules (recommended)
};

var SETTING_TYPES = {
  venueName: 'string', raffleTitle: 'string', eventName: 'string',
  ticketsPerGuest: 'int', registrationOpen: 'bool', winMode: 'mode',
  claimMinutes: 'int', notifyEmail: 'bool', notifySms: 'bool',
  requireAge21: 'bool', offerSmsMarketing: 'bool', displayCount: 'int',
  rounds: 'list', privacyContact: 'string', officialRulesUrl: 'url', claimLocation: 'string',
  tvMode: 'tvmode', tvMessage: 'string'
};

function getSettings_() {
  if (getSettings_.memo) return getSettings_.memo;
  var raw = PropertiesService.getScriptProperties().getProperty('SETTINGS');
  var stored = {};
  if (raw) {
    try { stored = JSON.parse(raw); } catch (e) { stored = {}; }
  }
  var s = {};
  for (var k in DEFAULT_SETTINGS) s[k] = stored.hasOwnProperty(k) ? stored[k] : DEFAULT_SETTINGS[k];
  getSettings_.memo = s;
  return s;
}

/** Validates and merges a partial settings update. Returns the new settings. */
function saveSettings_(patch) {
  var current = getSettings_();
  var next = JSON.parse(JSON.stringify(current));
  for (var k in patch) {
    if (!SETTING_TYPES.hasOwnProperty(k)) continue;
    next[k] = coerceSetting_(k, SETTING_TYPES[k], patch[k]);
  }
  PropertiesService.getScriptProperties().setProperty('SETTINGS', JSON.stringify(next));
  getSettings_.memo = null;
  return getSettings_();
}

function coerceSetting_(key, type, v) {
  switch (type) {
    case 'bool': return isTruthy(v);
    case 'int':
      var n = parseInt(v, 10);
      if (isNaN(n) || n < 0 || n > 1000) throw new Error('Invalid number for ' + key);
      if (key === 'ticketsPerGuest' && (n < 1 || n > 20)) throw new Error('Tickets per guest must be 1–20');
      if (key === 'displayCount' && (n < 1 || n > 30)) throw new Error('Display count must be 1–30');
      return n;
    case 'tvmode':
      if (TV_MODES.indexOf(v) < 0) throw new Error('Invalid TV screen');
      return v;
    case 'mode':
      if (v !== WIN_MODE.PER_PERSON && v !== WIN_MODE.PER_TICKET) throw new Error('Invalid win mode');
      return v;
    case 'list':
      var arr = Array.isArray(v) ? v : String(v || '').split(/\r?\n|,/);
      return arr.map(function (x) { return String(x).trim().slice(0, 40); })
        .filter(function (x) { return x; }).slice(0, 20);
    case 'url':
      var u = String(v || '').trim();
      if (u && !/^https:\/\/[^\s"'<>]+$/.test(u)) throw new Error('Rules URL must start with https://');
      return u.slice(0, 300);
    default:
      return String(v == null ? '' : v).trim().slice(0, 120);
  }
}

/** Settings + consent text safe to send to the public registration page. */
function publicConfig_() {
  var s = getSettings_();
  return {
    venueName: s.venueName,
    raffleTitle: s.raffleTitle,
    eventName: s.eventName,
    ticketsPerGuest: s.ticketsPerGuest,
    registrationOpen: s.registrationOpen,
    requireAge21: s.requireAge21,
    offerSmsMarketing: s.offerSmsMarketing,
    smsEnabled: s.notifySms,
    privacyContact: s.privacyContact,
    officialRulesUrl: s.officialRulesUrl,
    claimLocation: s.claimLocation,
    consent: CONSENT_TEXT,
    consentVersion: CONSENT_VERSION
  };
}
