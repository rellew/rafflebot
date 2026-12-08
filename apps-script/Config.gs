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
  raffleTitle: 'Big Game Swag Raffle', // avoid "Super Bowl": it is an NFL trademark (docs/LAUNCH_CHECKLIST.md)
  eventName: 'Big Game Party',
  websiteUrl: 'https://skyebaroc.com', // shown on the sign-up page, TV and emails
  // Brand colors, taken from skyebaroc.com. Editable in the dashboard (Settings → Branding).
  brandColor: '#377185',          // Skye teal: buttons, links, latest-winner card
  darkColor: '#110f0e',           // Skye black: page header and TV background
  accentColor: '#e29268',         // Skye coral: winner takeover, highlights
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
  tvMode: 'tvmode', tvMessage: 'string',
  websiteUrl: 'url', brandColor: 'color', darkColor: 'color', accentColor: 'color'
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
      if (key === 'websiteUrl' && u) {
        if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
        u = u.replace(/^http:/i, 'https:');
        if (!/^https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/[^\s"'<>]*)?$/i.test(u)) throw new Error('Website should look like https://yourbar.com');
      }
      if (u && !/^https:\/\/[^\s"'<>]+$/.test(u)) {
        throw new Error((key === 'websiteUrl' ? 'Website' : 'Rules URL') + ' must start with https://');
      }
      return u.slice(0, 300);
    case 'color':
      var c = String(v || '').trim().toLowerCase();
      if (/^#[0-9a-f]{3}$/.test(c)) c = '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3];
      if (!/^#[0-9a-f]{6}$/.test(c)) throw new Error('Colors must look like #1b4dd8');
      return c;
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
    websiteUrl: s.websiteUrl,
    websiteLabel: websiteLabel_(s.websiteUrl),
    consent: CONSENT_TEXT,
    consentVersion: CONSENT_VERSION
  };
}

/** "https://www.example.com/" → "example.com" (for display). */
function websiteLabel_(url) {
  return String(url || '').replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/\/+$/, '');
}

/** Readable text color (#ffffff or #111111) for a background hex color. */
function inkFor_(hex) {
  var n = parseInt(String(hex).slice(1), 16);
  var ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(function (c) {
    c /= 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  var lum = 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  // Pick whichever of white / near-black gives more contrast.
  return (1.05 / (lum + 0.05)) >= ((lum + 0.05) / 0.0556) ? '#ffffff' : '#111111';
}

/** Brand colors as CSS custom properties (consumed by Styles.html and the pages). */
function theme_() {
  var s = getSettings_();
  var hex = /^#[0-9a-f]{6}$/;
  var brand = hex.test(s.brandColor) ? s.brandColor : DEFAULT_SETTINGS.brandColor;
  var dark = hex.test(s.darkColor) ? s.darkColor : DEFAULT_SETTINGS.darkColor;
  var accent = hex.test(s.accentColor) ? s.accentColor : DEFAULT_SETTINGS.accentColor;
  return {
    '--brand': brand, '--brand-ink': inkFor_(brand),
    '--bg': dark, '--bg-ink': inkFor_(dark),
    '--accent': accent, '--accent-ink': inkFor_(accent)
  };
}

function themeCss_() {
  var t = theme_(), out = [];
  for (var k in t) out.push(k + ':' + t[k]);
  return '<style>:root{' + out.join(';') + '}</style>';
}
