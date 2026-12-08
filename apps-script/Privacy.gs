/**
 * Privacy.gs — public winner display data, unsubscribe links, marketing
 * export (consent-filtered) and post-event data purge.
 */

/** Public (TV display). Only first name + last initial, prize and ticket code. */
function getDisplayData() {
  var settings = getSettings_();
  var nowMs = Date.now();
  var draws = readTable_('Draws');
  var guestsById = indexBy_(readTable_('Guests'), 'GuestId');
  var recent = draws.filter(function (d) {
    var s = effectiveDrawStatus(d, nowMs);
    return s === DRAW_STATUS.AWAITING || s === DRAW_STATUS.CLAIMED;
  }).slice(-settings.displayCount).reverse();
  return {
    title: settings.raffleTitle,
    venue: settings.venueName,
    website: websiteLabel_(settings.websiteUrl),
    theme: theme_(),
    registrationOpen: settings.registrationOpen,
    claimLocation: settings.claimLocation,
    ticketsPerGuest: settings.ticketsPerGuest,
    registerUrl: settings.registrationOpen ? ScriptApp.getService().getUrl() : '',
    tvMode: settings.tvMode,
    tvMessage: settings.tvMessage,
    prizes: readTable_('Prizes').filter(function (p) { return isTruthy(p.Active); }).map(function (p) {
      return { name: p.Name, sponsor: p.Sponsor, remaining: prizeRemaining(p, draws, nowMs) };
    }),
    guests: readTable_('Guests').length,
    winners: recent.map(function (d) {
      var g = guestsById[d.GuestId] || {};
      return {
        name: publicName(g.FirstName || String(d.WinnerName).split(' ')[0], g.LastName),
        prize: d.PrizeName,
        ticket: d.TicketId,
        status: effectiveDrawStatus(d, nowMs),
        drawnAt: toMs(d.DrawnAt),
        deadline: toMs(d.ClaimDeadline)
      };
    }),
    serverTime: nowMs
  };
}

function unsubscribeSecret_() {
  var props = PropertiesService.getScriptProperties();
  var s = props.getProperty('UNSUB_SECRET');
  if (!s) {
    s = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty('UNSUB_SECRET', s);
  }
  return s;
}

function unsubscribeToken_(guestId) {
  var sig = Utilities.computeHmacSha256Signature(guestId, unsubscribeSecret_());
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '').slice(0, 32);
}

function unsubscribeUrl_(guestId) {
  return ScriptApp.getService().getUrl() + '?view=unsubscribe&g=' + encodeURIComponent(guestId) +
    '&t=' + unsubscribeToken_(guestId);
}

/** Withdraws marketing consent (email and SMS) for the guest in a signed link. */
function processUnsubscribe_(guestId, token) {
  if (!guestId || !token || !constantTimeEquals_(String(token), unsubscribeToken_(String(guestId)))) {
    return { ok: false, message: 'This unsubscribe link is invalid or incomplete.' };
  }
  return withLock_(20000, function () {
    var g = indexBy_(readTable_('Guests'), 'GuestId')[guestId];
    if (!g) return { ok: true, message: 'You are unsubscribed.' }; // already purged
    if (isTruthy(g.EmailConsent) || isTruthy(g.SmsConsent) || !g.UnsubscribedAt) {
      updateRow_('Guests', g, { EmailConsent: false, SmsConsent: false, UnsubscribedAt: new Date() });
      audit_('guest', 'unsubscribe', { guestId: guestId });
    }
    return { ok: true, message: 'You have been unsubscribed from ' + getSettings_().venueName + ' marketing messages.' };
  });
}

/**
 * Builds export rows of guests who opted in. Pure enough to test: takes rows,
 * returns arrays. Unsubscribed guests are always excluded.
 */
function marketingRows_(guests, channel) {
  var field = channel === 'sms' ? 'SmsConsent' : 'EmailConsent';
  var atField = channel === 'sms' ? 'SmsConsentAt' : 'EmailConsentAt';
  return guests.filter(function (g) {
    return isTruthy(g[field]) && !g.UnsubscribedAt && g.Status !== GUEST_STATUS.DISQUALIFIED;
  }).map(function (g) {
    return [g.FirstName, g.LastName, channel === 'sms' ? formatPhone(g.Phone) : g.Email,
      g[atField], g.ConsentVersion, unsubscribeUrl_(g.GuestId)];
  });
}

// ---------------------------------------------------------------------------
// Spreadsheet-menu actions (owner only)
// ---------------------------------------------------------------------------

function menuExportMarketing() {
  assertSpreadsheetUser_();
  var ss = spreadsheet_();
  var guests = readTable_('Guests');
  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HHmm');
  [['email', 'Email'], ['sms', 'Mobile']].forEach(function (c) {
    var rows = marketingRows_(guests, c[0]);
    var sh = ss.insertSheet('Export ' + c[0].toUpperCase() + ' ' + stamp);
    var header = ['First Name', 'Last Name', c[1], 'Consented At', 'Consent Version', 'Unsubscribe Link'];
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
    if (rows.length) sh.getRange(2, 1, rows.length, header.length).setValues(rows.map(function (r) { return r.map(sanitizeCell); }));
  });
  withLock_(10000, function () { audit_(Session.getActiveUser().getEmail(), 'marketing-export', ''); });
  SpreadsheetApp.getUi().alert('Created export tabs containing only guests who opted in. ' +
    'Include each guest\'s unsubscribe link in every marketing message, and delete these tabs once imported.');
}

/**
 * Post-event cleanup: removes contact details of guests who did NOT opt in to
 * marketing. Names are reduced to first name + last initial. Ticket and draw
 * history (the audit trail) is kept.
 */
function menuPurgeNonConsenting() {
  assertSpreadsheetUser_();
  var ui = SpreadsheetApp.getUi();
  var resp = ui.alert('Remove personal data',
    'This permanently removes email, phone and last names of guests who did not opt in to marketing, ' +
    'and clears contact details from the Duplicates tab. Winner and ticket history is kept. ' +
    'Only do this after all prizes are resolved. Continue?', ui.ButtonSet.YES_NO);
  if (resp !== ui.Button.YES) return;
  var n = withLock_(30000, function () { return purgeNonConsenting_(); });
  ui.alert('Done. Removed contact details for ' + n + ' guests.');
}

function purgeNonConsenting_() {
  var count = 0;
  var guests = readTable_('Guests');
  var keep = {};
  guests.forEach(function (g) {
    var consented = (isTruthy(g.EmailConsent) || isTruthy(g.SmsConsent)) && !g.UnsubscribedAt;
    if (consented) { keep[g.GuestId] = true; return; }
    if (!g.Email && !g.Phone) return;
    var initial = String(g.LastName || '').charAt(0);
    updateRow_('Guests', g, { Email: '', EmailKey: '', Phone: '', LastName: initial ? initial + '.' : '', Notes: 'Contact details purged' });
    count++;
  });
  readTable_('Tickets').forEach(function (t) {
    if (keep[t.GuestId]) return;
    var parts = String(t.GuestName || '').split(' ');
    var shortName = publicName(parts[0], parts.slice(1).join(' '));
    if (shortName !== t.GuestName) updateRow_('Tickets', t, { GuestName: shortName });
  });
  readTable_('Draws').forEach(function (d) {
    if (keep[d.GuestId]) return;
    var parts = String(d.WinnerName || '').split(' ');
    var shortName = publicName(parts[0], parts.slice(1).join(' '));
    if (shortName !== d.WinnerName) updateRow_('Draws', d, { WinnerName: shortName });
  });
  readTable_('Duplicates').forEach(function (d) {
    if (d.Email || d.Phone) updateRow_('Duplicates', d, { Email: '', Phone: '', LastName: String(d.LastName || '').charAt(0) });
  });
  audit_(Session.getActiveUser().getEmail() || 'owner', 'purge', { guests: count });
  return count;
}
