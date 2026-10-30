/**
 * Registration.gs — guest sign-up and ticket issuing.
 */

var BUSY_MESSAGE = "We're getting a lot of entries right now. Please tap Enter again in a few seconds.";

/** Public (called from the registration page). */
function getPublicConfig() {
  return publicConfig_();
}

/**
 * Public (called from the registration page).
 * @param {Object} form fields from Register.html
 */
function submitRegistration(form) {
  form = form || {};
  var settings = getSettings_();
  if (!settings.registrationOpen) {
    return { ok: false, closed: true, message: 'Registration for this raffle is closed. Thanks for coming out!' };
  }
  // Honeypot: real guests never see or fill this field.
  if (form.website) return { ok: false, message: 'Something went wrong. Please ask a staff member for help.' };

  // Idempotency: a double-tap or a retry after a dropped connection returns the
  // original result instead of a "you're already registered" error.
  var submissionId = /^[A-Za-z0-9-]{8,64}$/.test(form.submissionId || '') ? form.submissionId : null;
  var cache = CacheService.getScriptCache();
  if (submissionId) {
    var prior = cache.get('sub_' + submissionId);
    if (prior) return JSON.parse(prior);
  }

  var v = validateRegistration(form, settings);
  if (!v.ok) return { ok: false, errors: v.errors };

  var result;
  try {
    result = withLock_(25000, function () { return registerLocked_(v.value, settings); });
  } catch (e) {
    if (e.busy) return { ok: false, busy: true, message: BUSY_MESSAGE };
    console.error('submitRegistration failed: ' + (e && e.stack || e));
    return { ok: false, message: 'Something went wrong saving your entry. Please try again or ask a staff member.' };
  }
  if (submissionId && (result.ok || result.duplicate)) {
    cache.put('sub_' + submissionId, JSON.stringify(result), 3600);
  }
  return result;
}

function registerLocked_(g, settings) {
  var now = new Date();
  var guests = readTable_('Guests');
  var nameKey = searchKey(g.firstName + g.lastName);
  var matchEmail = null, matchPhone = null, matchName = null;
  for (var i = 0; i < guests.length; i++) {
    var x = guests[i];
    if (!matchEmail && (x.EmailKey === g.emailKey || normalizeEmail(x.Email) === g.email)) matchEmail = x;
    if (!matchPhone && x.Phone && normalizePhone(x.Phone) === g.phone) matchPhone = x;
    if (!matchName && searchKey(x.FirstName + x.LastName) === nameKey) matchName = x;
  }

  if (matchEmail || matchPhone) {
    var reason = matchEmail && matchPhone ? 'Duplicate email and phone'
      : matchEmail ? 'Duplicate email' : 'Duplicate phone';
    appendRows_('Duplicates', [{
      LoggedAt: now, Reason: reason, FirstName: g.firstName, LastName: g.lastName,
      Phone: g.phone, Email: g.email, MatchedGuestId: (matchEmail || matchPhone).GuestId
    }]);
    // Deliberately generic: never reveal whose details matched or what they are.
    return {
      ok: false,
      duplicate: true,
      message: "Looks like you're already registered. Each guest gets one entry, and your " +
        settings.ticketsPerGuest + ' tickets are already in the drawing. Good luck!'
    };
  }

  var guestIds = {};
  guests.forEach(function (x) { guestIds[x.GuestId] = true; });
  var ticketIds = {};
  readTable_('Tickets').forEach(function (t) { ticketIds[t.TicketId] = true; });

  var guestId = uniqueCode('G', guestIds, randomHex_);
  var name = g.firstName + ' ' + g.lastName;
  var tickets = [];
  for (var n = 0; n < settings.ticketsPerGuest; n++) {
    tickets.push({
      TicketId: uniqueCode('', ticketIds, randomHex_),
      GuestId: guestId, GuestName: name, IssuedAt: now,
      Status: TICKET_STATUS.ELIGIBLE, DrawId: ''
    });
  }

  // Tickets are written before the guest row on purpose: tickets only become
  // drawable once their guest row exists (see eligibleTickets), so a failure
  // between the two writes can never leave a half-registered guest in the draw.
  appendRows_('Tickets', tickets);
  appendRows_('Guests', [{
    GuestId: guestId, RegisteredAt: now, FirstName: g.firstName, LastName: g.lastName,
    Phone: g.phone, Email: g.email, EmailKey: g.emailKey, RulesAcceptedAt: now,
    AgeConfirmed: g.ageConfirmed, EmailConsent: g.emailConsent, EmailConsentAt: g.emailConsent ? now : '',
    SmsConsent: g.smsConsent, SmsConsentAt: g.smsConsent ? now : '', ConsentVersion: CONSENT_VERSION,
    UnsubscribedAt: '', Status: GUEST_STATUS.ACTIVE,
    Notes: matchName ? 'Same name as ' + matchName.GuestId + ' (different email and phone)' : ''
  }]);
  if (matchName) {
    // Two different people can share a name, so this is allowed but flagged for staff review.
    appendRows_('Duplicates', [{
      LoggedAt: now, Reason: 'Same name, different contact (allowed, flagged)',
      FirstName: g.firstName, LastName: g.lastName, Phone: g.phone, Email: g.email,
      MatchedGuestId: matchName.GuestId
    }]);
  }

  return {
    ok: true,
    firstName: g.firstName,
    tickets: tickets.map(function (t) { return t.TicketId; }),
    guestId: guestId,
    statusToken: statusToken_(guestId)
  };
}
