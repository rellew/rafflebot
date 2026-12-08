/**
 * Code.gs — web app entry point and the spreadsheet "Raffle" menu.
 *
 * One deployment serves three pages:
 *   <url>                 guest registration (what the QR code points to)
 *   <url>?view=display    TV winner board (no personal data beyond first name + last initial)
 *   <url>?view=staff      staff dashboard (passcode required)
 */

function doGet(e) {
  var p = (e && e.parameter) || {};
  var view = p.view || 'register';
  var settings = getSettings_();
  var page;
  if (view === 'staff') {
    page = render_('Admin', { title: 'Raffle Staff' });
  } else if (view === 'display') {
    // The read-only TV board may be embedded by tv/tv.html (no Apps Script banner on the TV).
    // Never allow this for the staff or registration pages.
    page = render_('Display', { title: settings.raffleTitle })
      .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
  } else if (view === 'unsubscribe') {
    var r;
    try { r = processUnsubscribe_(p.g, p.t); } catch (err) { r = { ok: false, message: 'Please try again in a moment.' }; }
    page = render_('Message', { title: 'Unsubscribe', heading: r.ok ? 'Unsubscribed' : 'Hmm…', message: r.message });
  } else {
    page = render_('Register', { title: settings.raffleTitle, config: safeJson_(publicConfig_()) });
  }
  return page;
}

function render_(file, vars) {
  var t = HtmlService.createTemplateFromFile(file);
  for (var k in vars) t[k] = vars[k];
  return t.evaluate()
    .setTitle(vars.title || 'Raffle')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/** JSON that is safe to print inside a <script> block. */
function safeJson_(obj) {
  return JSON.stringify(obj).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** Used by templates: <?!= include('Styles') ?> */
function include(name) {
  if (['Styles', 'ClientLib', 'QrLib'].indexOf(name) < 0) throw new Error('include: not allowed');
  var html = HtmlService.createHtmlOutputFromFile(name).getContent();
  // Brand colors from Settings override the defaults in Styles.html.
  return name === 'Styles' ? html + themeCss_() : html;
}

// ---------------------------------------------------------------------------
// Spreadsheet menu (owner tools). See assertSpreadsheetUser_ for why each
// handler checks its caller.
// ---------------------------------------------------------------------------

function onOpen() {
  SpreadsheetApp.getUi().createMenu('Raffle')
    .addItem('1. Initial setup', 'menuSetup')
    .addItem('2. Set staff passcode', 'menuSetPasscode')
    .addItem('Show links (registration, staff, TV)', 'menuShowLinks')
    .addItem('Send myself a test winner email', 'menuTestEmail')
    .addSeparator()
    .addItem('Start new event (archive current data)', 'menuArchiveEvent')
    .addItem('Export marketing contacts (opted-in only)', 'menuExportMarketing')
    .addItem('Remove personal data of non-opted-in guests', 'menuPurgeNonConsenting')
    .addToUi();
}

function menuSetup() {
  assertSpreadsheetUser_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SCHEMA).forEach(function (name) { sheet_(name); });
  getSettings_();
  unsubscribeSecret_();
  // Remove the default empty "Sheet1" if it is still there.
  var s1 = ss.getSheetByName('Sheet1');
  if (s1 && s1.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(s1);
  SpreadsheetApp.getUi().alert('Setup complete. Next: Raffle → Set staff passcode, then Deploy → New deployment (see docs/DEPLOYMENT.md).');
}

function menuSetPasscode() {
  assertSpreadsheetUser_();
  var ui = SpreadsheetApp.getUi();
  var r = ui.prompt('Staff passcode', 'Enter a passcode of at least ' + MIN_PASSCODE_LENGTH +
    ' characters (a short phrase works well, e.g. "blue-hat-touchdown"). Changing it signs out all staff.', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  try {
    setStaffPasscode_(r.getResponseText().trim());
    CacheService.getScriptCache().remove('auth_fails');
    ui.alert('Staff passcode saved.');
  } catch (e) {
    ui.alert(e.message);
  }
}

function menuShowLinks() {
  assertSpreadsheetUser_();
  var url = ScriptApp.getService().getUrl();
  if (!url) {
    SpreadsheetApp.getUi().alert('Not deployed yet. In the Apps Script editor choose Deploy → New deployment → Web app.');
    return;
  }
  var html = HtmlService.createHtmlOutput(
    '<div style="font-family:Arial;font-size:14px;line-height:1.6">' +
    '<b>Guest registration (QR code):</b><br><a target="_blank" href="' + url + '">' + url + '</a><br><br>' +
    '<b>Staff dashboard:</b><br><a target="_blank" href="' + url + '?view=staff">' + url + '?view=staff</a><br><br>' +
    '<b>TV winner display:</b><br><a target="_blank" href="' + url + '?view=display">' + url + '?view=display</a><br><br>' +
    'Printable QR code: open the staff dashboard → QR tab.</div>').setWidth(520).setHeight(300);
  SpreadsheetApp.getUi().showModalDialog(html, 'Raffle links');
}

function menuTestEmail() {
  assertSpreadsheetUser_();
  var me = Session.getActiveUser().getEmail();
  var settings = getSettings_();
  var fakeGuest = { FirstName: 'Test', Email: me };
  var fakeDraw = { PrizeName: 'Test Prize', TicketId: 'TEST-0000', ClaimDeadline: new Date(Date.now() + settings.claimMinutes * 60000) };
  var r = sendWinnerEmail_(fakeGuest, fakeDraw, settings);
  SpreadsheetApp.getUi().alert('Test email to ' + me + ': ' + r.status + ' — ' + r.detail);
}

/**
 * Archives this event's tabs (renamed with a date) and starts fresh ones, in
 * the same spreadsheet, so the deployment URL and printed QR codes keep working.
 * Prizes and settings carry over; staff passcode is unchanged.
 */
function menuArchiveEvent() {
  assertSpreadsheetUser_();
  var ui = SpreadsheetApp.getUi();
  var r = ui.alert('Start new event', 'This moves all guests, tickets, winners and logs into archived tabs and ' +
    'starts empty ones. Prizes and settings are kept. The QR code keeps working. Continue?', ui.ButtonSet.YES_NO);
  if (r !== ui.Button.YES) return;
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
  var n = withLock_(30000, function () { return archiveEvent_(stamp); });
  ui.alert('Archived ' + n + ' tabs with the suffix "' + stamp + '". Ready for the next event.');
}

function archiveEvent_(stamp) {
  var ss = spreadsheet_();
  var count = 0;
  ['Guests', 'Tickets', 'Draws', 'Notifications', 'Duplicates', 'AuditLog'].forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (!sh) return;
    var target = name + ' ' + stamp, i = 2;
    while (ss.getSheetByName(target)) target = name + ' ' + stamp + ' (' + i++ + ')';
    sh.setName(target);
    count++;
  });
  db_ = { sheets: {}, cols: {}, rows: {} };
  Object.keys(SCHEMA).forEach(function (name) { sheet_(name); });
  audit_(Session.getActiveUser().getEmail() || 'owner', 'new-event', { archivedSuffix: stamp });
  return count;
}
