/**
 * Notify.gs — winner notifications (email via Gmail; optional SMS via Twilio).
 *
 * Notifications are sent AFTER the draw is committed and the lock released:
 * a slow or failing email never blocks registrations or undoes a draw. Every
 * attempt (sent, failed or skipped) is logged in the Notifications tab, and
 * staff can resend from the dashboard.
 */

/** Sends all enabled channels for a draw. Returns a summary per channel. */
function notifyWinner_(drawId, actor) {
  var settings = getSettings_();
  resetCache_();
  var draw = indexBy_(readTable_('Draws'), 'DrawId')[drawId];
  if (!draw) throw userError_('Winner record not found.');
  var guest = indexBy_(readTable_('Guests'), 'GuestId')[draw.GuestId];
  if (!guest) throw userError_('Guest record not found.');

  var results = [];
  if (settings.notifyEmail) results.push(attempt_('Email', draw, guest, actor, function () { return sendWinnerEmail_(guest, draw, settings); }));
  if (settings.notifySms) results.push(attempt_('SMS', draw, guest, actor, function () { return sendWinnerSms_(guest, draw, settings); }));
  if (!results.length) results.push({ channel: 'None', status: 'Skipped', detail: 'All notification channels are turned off in Settings.' });
  return results;
}

function attempt_(channel, draw, guest, actor, fn) {
  var r;
  try {
    r = fn();
  } catch (e) {
    r = { status: 'Failed', detail: String(e && e.message || e).slice(0, 300) };
  }
  var recipient = channel === 'Email' ? maskEmail(guest.Email) : maskPhone(guest.Phone);
  try {
    withLock_(15000, function () {
      appendRows_('Notifications', [{
        NotificationId: Utilities.getUuid(), DrawId: draw.DrawId, GuestId: guest.GuestId, Channel: channel,
        Recipient: recipient, Status: r.status, Detail: r.detail || '', AttemptedAt: new Date(), Actor: actor || 'system'
      }]);
    });
  } catch (e) {
    console.error('Could not log notification: ' + e);
  }
  return { channel: channel, status: r.status, detail: r.detail || '', recipient: recipient };
}

function winnerMessage_(guest, draw, settings) {
  var deadline = toMs(draw.ClaimDeadline);
  var by = deadline ? ' by ' + Utilities.formatDate(new Date(deadline), Session.getScriptTimeZone(), 'h:mm a') : '';
  return 'Congratulations ' + guest.FirstName + '! You just won ' + draw.PrizeName + ' in the ' + settings.raffleTitle +
    ' at ' + settings.venueName + '. Please come to ' + (settings.claimLocation || 'the prize table') + by + ' to claim your prize ' +
    '(winning ticket ' + draw.TicketId + '). You must be present to win.';
}

function sendWinnerEmail_(guest, draw, settings) {
  if (!guest.Email) return { status: 'Skipped', detail: 'No email on file' };
  var quota = MailApp.getRemainingDailyQuota();
  if (quota < 1) return { status: 'Failed', detail: 'Daily Gmail sending limit reached. Use the TV display or tell the guest in person.' };
  var text = winnerMessage_(guest, draw, settings);
  var t = theme_();
  var site = settings.websiteUrl
    ? ' · <a href="' + escapeHtml_(settings.websiteUrl) + '" style="color:#666">' + escapeHtml_(websiteLabel_(settings.websiteUrl)) + '</a>'
    : '';
  var html = '<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;max-width:560px">' +
    '<div style="background:' + t['--bg'] + ';color:' + t['--bg-ink'] + ';padding:14px 18px;border-radius:10px 10px 0 0;font-weight:bold;font-size:18px">' +
    escapeHtml_(settings.venueName) + '</div>' +
    '<div style="border:1px solid #ddd;border-top:0;padding:18px;border-radius:0 0 10px 10px">' +
    '<h2 style="margin:0 0 12px">You won! 🏈</h2><p>' + escapeHtml_(text) + '</p>' +
    '<p style="display:inline-block;font-size:28px;font-weight:bold;letter-spacing:2px;background:' + t['--accent'] +
    ';color:' + t['--accent-ink'] + ';padding:6px 14px;border-radius:8px">' + escapeHtml_(draw.TicketId) + '</p>' +
    '<p style="color:#666;font-size:13px">You are receiving this because you entered the ' + escapeHtml_(settings.raffleTitle) +
    ' at ' + escapeHtml_(settings.venueName) + site + '.</p></div></div>';
  MailApp.sendEmail({
    to: guest.Email,
    subject: 'You won at ' + settings.venueName + '! Come claim your prize',
    body: text,
    htmlBody: html,
    name: settings.venueName
  });
  return { status: 'Sent', detail: 'Handed to Gmail (' + (quota - 1) + ' sends left today)' };
}

/**
 * Twilio SMS. Requires Script Properties TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN
 * and TWILIO_FROM (an A2P 10DLC-registered number or a verified toll-free number).
 */
function sendWinnerSms_(guest, draw, settings) {
  if (!guest.Phone) return { status: 'Skipped', detail: 'No phone on file' };
  var props = PropertiesService.getScriptProperties();
  var sid = props.getProperty('TWILIO_ACCOUNT_SID');
  var token = props.getProperty('TWILIO_AUTH_TOKEN');
  var from = props.getProperty('TWILIO_FROM');
  if (!sid || !token || !from) return { status: 'Skipped', detail: 'SMS is on but Twilio credentials are not set' };

  var body = winnerMessage_(guest, draw, settings) + ' Reply STOP to opt out.';
  var resp = UrlFetchApp.fetch('https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(sid) + '/Messages.json', {
    method: 'post',
    payload: { To: normalizePhone(guest.Phone) || guest.Phone, From: from, Body: body },
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(sid + ':' + token) },
    muteHttpExceptions: true
  });
  var code = resp.getResponseCode();
  var json = {};
  try { json = JSON.parse(resp.getContentText()); } catch (e) { json = {}; }
  if (code >= 200 && code < 300) {
    return { status: 'Sent', detail: 'Twilio ' + (json.status || 'accepted') + ' ' + (json.sid || '') };
  }
  return { status: 'Failed', detail: 'Twilio error ' + code + ': ' + (json.message || 'unknown') };
}

function escapeHtml_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
