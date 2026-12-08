'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, guestInput, login } = require('./harness');

function setup(settings = {}) {
  const env = createEnv();
  env.newExecution();
  env.ctx.saveSettings_(settings);
  return env;
}

function register(env, overrides) {
  return env.run('submitRegistration', guestInput(overrides));
}

function addPrize(env, token, name = 'T-Shirt', quantity = 3) {
  const r = env.run('adminSavePrize', token, { name, quantity, sponsor: 'Distributor' });
  assert.ok(r.ok, r.error);
  return r.prizeId;
}

// ---------------------------------------------------------------------------
// Registration & duplicates
// ---------------------------------------------------------------------------

test('registration creates one guest and exactly five unique tickets', () => {
  const env = setup();
  const r = register(env, { firstName: 'John', lastName: 'Smith' });
  assert.ok(r.ok, JSON.stringify(r));
  assert.equal(r.tickets.length, 5);
  assert.equal(new Set(r.tickets).size, 5);
  const guests = env.table('Guests');
  const tickets = env.table('Tickets');
  assert.equal(guests.length, 1);
  assert.equal(tickets.length, 5);
  assert.ok(tickets.every((t) => t.GuestId === guests[0].GuestId && t.Status === 'Eligible'));
  assert.equal(guests[0].Phone, '+14105550001'.replace('0001', guests[0].Phone.slice(-4)));
  assert.equal(typeof guests[0].Phone, 'string', 'phone must stay text, not become a number');
  assert.equal(guests[0].ConsentVersion, env.ctx.CONSENT_VERSION);
  assert.equal(env.state.lockViolations.length, 0);
});

test('ticketsPerGuest setting controls ticket count', () => {
  const env = setup({ ticketsPerGuest: 3 });
  assert.equal(register(env).tickets.length, 3);
});

test('duplicate email (case, whitespace, +tag, gmail dots) is rejected without new tickets', () => {
  const env = setup();
  assert.ok(register(env, { email: 'kile.w@gmail.com' }).ok);
  for (const email of ['  KILE.W@gmail.com ', 'kilew@gmail.com', 'kile.w+2@gmail.com']) {
    const r = register(env, { email });
    assert.equal(r.ok, false);
    assert.equal(r.duplicate, true, email);
  }
  assert.equal(env.table('Guests').length, 1);
  assert.equal(env.table('Tickets').length, 5);
  assert.equal(env.table('Duplicates').length, 3);
});

test('duplicate phone in a different format is rejected', () => {
  const env = setup();
  assert.ok(register(env, { phone: '410-960-2804' }).ok);
  const r = register(env, { phone: '(410) 960 2804' });
  assert.equal(r.duplicate, true);
  assert.equal(env.table('Duplicates')[0].Reason, 'Duplicate phone');
});

test('duplicate message never reveals the existing guest\'s details', () => {
  const env = setup();
  register(env, { firstName: 'Alanna', lastName: 'Original', email: 'secret@example.com', phone: '4435551111' });
  const r = register(env, { firstName: 'Other', email: 'secret@example.com' });
  const s = JSON.stringify(r);
  for (const leak of ['Alanna', 'Original', '4435551111', '555-1111', 'G-']) assert.ok(!s.includes(leak), leak);
});

test('same name with different contact is allowed but flagged', () => {
  const env = setup();
  register(env, { firstName: 'Windsong', lastName: 'Hadley' });
  const r = register(env, { firstName: 'windsong ', lastName: 'HADLEY' });
  assert.ok(r.ok);
  const g = env.table('Guests')[1];
  assert.match(g.Notes, /Same name as G-/);
  assert.match(env.table('Duplicates')[0].Reason, /flagged/);
});

test('double-tap / retry with the same submissionId returns the original success', () => {
  const env = setup();
  const input = guestInput({ submissionId: 'sub-abc-12345' });
  const a = env.run('submitRegistration', input);
  const b = env.run('submitRegistration', input);
  assert.ok(a.ok && b.ok);
  assert.deepEqual(a.tickets, b.tickets);
  assert.equal(env.table('Tickets').length, 5);
  assert.equal(env.table('Duplicates').length, 0);
});

test('when the lock is held by another execution, registration reports busy and writes nothing', () => {
  const env = setup();
  env.state.lockContended = true;
  const r = register(env);
  assert.equal(r.busy, true);
  assert.equal(env.table('Guests').length, 0);
  assert.equal(env.table('Tickets').length, 0);
  env.state.lockContended = false;
  assert.ok(register(env).ok);
});

test('server-side validation rejects bad input even if the browser check is bypassed', () => {
  const env = setup();
  const r = register(env, { email: 'not-an-email', phone: '123', rulesAccepted: false });
  assert.equal(r.ok, false);
  assert.ok(r.errors.email && r.errors.phone && r.errors.rulesAccepted);
  assert.equal(env.table('Guests').length, 0);
});

test('closed registration and honeypot', () => {
  const env = setup({ registrationOpen: false });
  assert.equal(register(env).closed, true);
  env.newExecution(); env.ctx.saveSettings_({ registrationOpen: true });
  assert.equal(register(env, { website: 'http://spam' }).ok, false);
  assert.equal(env.table('Guests').length, 0);
});

test('formula injection in names is stored as text', () => {
  const env = setup();
  // cleanName rejects "=" names outright; the cell layer is the second defence.
  const r = register(env, { firstName: "-Dash", lastName: '+Plus' });
  assert.ok(r.ok);
  assert.equal(env.state.formulaWrites.length, 0);
  assert.equal(env.table('Guests')[0].FirstName, '-Dash');
});

test('marketing consent is optional, recorded with timestamp and version', () => {
  const env = setup();
  register(env, { emailConsent: true });
  register(env, { emailConsent: false });
  const [a, b] = env.table('Guests');
  assert.equal(a.EmailConsent, true);
  assert.ok(a.EmailConsentAt instanceof Date);
  assert.equal(b.EmailConsent, false);
  assert.equal(b.EmailConsentAt, '');
});

test('a ticket whose guest row was never written is never drawable', () => {
  const env = setup();
  register(env);
  // Simulate a crash after tickets were written but before the guest row.
  env.state.sheets.get('Guests').data.splice(1, 1);
  const token = login(env);
  const r = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'req-orphan-1' });
  assert.equal(r.ok, false);
  assert.match(r.error, /No eligible tickets/);
});

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

test('admin functions require a valid session', () => {
  const env = setup();
  for (const fn of ['adminDashboard', 'adminDraw', 'adminSearch', 'adminDuplicates', 'adminSaveSettings']) {
    const r = env.run(fn, 'bogus-token-000000000000', {});
    assert.equal(r.ok, false, fn);
    assert.equal(r.auth, true, fn);
  }
});

test('wrong passcode fails, throttles after repeated failures, passcode change revokes sessions', () => {
  const env = setup();
  const token = login(env);
  assert.equal(env.run('staffLogin', 'Eve', 'wrong-guess').ok, false);
  assert.ok(env.run('adminDashboard', token).ok);
  for (let i = 0; i < 25; i++) env.run('staffLogin', 'Eve', 'wrong-' + i);
  const blocked = env.run('staffLogin', 'Sam', 'touchdown-2026');
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /Too many attempts/);
  env.newExecution();
  env.ctx.setStaffPasscode_('new-passcode-99');
  assert.equal(env.run('adminDashboard', token).auth, true);
  assert.throws(() => env.ctx.setStaffPasscode_('short'));
});

test('passcode is stored hashed, not in plain text', () => {
  const env = setup();
  login(env);
  const all = JSON.stringify([...env.state.props.entries()]);
  assert.ok(!all.includes('touchdown-2026'));
});

test('menu-only functions refuse to run from the web app', () => {
  const env = setup();
  for (const fn of ['menuSetup', 'menuSetPasscode', 'menuArchiveEvent', 'menuExportMarketing', 'menuPurgeNonConsenting', 'menuTestEmail', 'menuShowLinks']) {
    assert.throws(() => env.run(fn), /Raffle menu|getUi/, fn);
  }
});

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

test('draw marks ticket won, records the draw, decrements inventory and emails the winner', () => {
  const env = setup();
  for (let i = 0; i < 4; i++) register(env);
  const token = login(env);
  const prizeId = addPrize(env, token, 'Hat', 2);
  const r = env.run('adminDraw', token, { prizeId, round: '1st Quarter', requestId: 'req-draw-0001' });
  assert.ok(r.ok, r.error);
  assert.equal(r.draw.status, 'Awaiting Claim');
  assert.equal(r.draw.eligible, 20);
  const won = env.table('Tickets').filter((t) => t.Status === 'Won');
  assert.equal(won.length, 1);
  assert.equal(won[0].TicketId, r.draw.ticketId);
  assert.equal(won[0].DrawId, r.draw.drawId);
  assert.equal(env.table('Draws').length, 1);
  assert.equal(env.state.mail.length, 1);
  assert.match(env.state.mail[0].body, /Hat/);
  assert.match(env.state.mail[0].body, new RegExp(r.draw.ticketId));
  assert.equal(r.notifications[0].status, 'Sent');
  assert.equal(env.table('Notifications')[0].Status, 'Sent');
  assert.ok(!env.table('Notifications')[0].Recipient.includes('example.com') || env.table('Notifications')[0].Recipient.includes('***'));
  const dash = env.run('adminDashboard', token);
  assert.equal(dash.prizes[0].remaining, 1);
  assert.equal(dash.stats.awaiting, 1);
  assert.equal(env.state.lockViolations.length, 0);
});

test('PER_PERSON mode: a guest never wins twice; pool exhausts after one win each', () => {
  const env = setup({ winMode: 'PER_PERSON' });
  for (let i = 0; i < 5; i++) register(env);
  const token = login(env);
  const winners = new Set();
  for (let i = 0; i < 5; i++) {
    const r = env.run('adminDraw', token, { customPrize: 'Koozie', requestId: 'pp-req-' + i + '-xxxx' });
    assert.ok(r.ok, r.error);
    assert.ok(!winners.has(r.draw.guestId), 'guest won twice');
    winners.add(r.draw.guestId);
  }
  const r = env.run('adminDraw', token, { customPrize: 'Koozie', requestId: 'pp-req-final-xx' });
  assert.equal(r.ok, false);
  assert.match(r.error, /No eligible tickets/);
});

test('PER_TICKET mode: each ticket wins at most once; guests can win again', () => {
  const env = setup({ winMode: 'PER_TICKET', notifyEmail: false });
  register(env); register(env);
  const token = login(env);
  const tickets = new Set();
  for (let i = 0; i < 10; i++) {
    const r = env.run('adminDraw', token, { customPrize: 'Koozie', requestId: 'pt-req-' + i + '-xxxx' });
    assert.ok(r.ok, r.error);
    assert.ok(!tickets.has(r.draw.ticketId), 'ticket drawn twice');
    tickets.add(r.draw.ticketId);
  }
  assert.equal(tickets.size, 10);
  assert.equal(env.run('adminDraw', token, { customPrize: 'K', requestId: 'pt-req-final-x' }).ok, false);
});

test('switching modes mid-event applies immediately', () => {
  const env = setup({ winMode: 'PER_TICKET', notifyEmail: false });
  register(env); register(env);
  const token = login(env);
  const first = env.run('adminDraw', token, { customPrize: 'K', requestId: 'sw-req-1-xxxxx' });
  assert.equal(env.run('adminDashboard', token).stats.eligible, 9);
  env.run('adminSaveSettings', token, { winMode: 'PER_PERSON' });
  assert.equal(env.run('adminDashboard', token).stats.eligible, 5);
  const second = env.run('adminDraw', token, { customPrize: 'K', requestId: 'sw-req-2-xxxxx' });
  assert.notEqual(second.draw.guestId, first.draw.guestId);
});

test('draw with the same requestId (double tap / retry) does not draw twice', () => {
  const env = setup();
  for (let i = 0; i < 3; i++) register(env);
  const token = login(env);
  const a = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'same-request-1' });
  const b = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'same-request-1' });
  assert.deepEqual(a.draw, b.draw);
  assert.equal(env.table('Draws').length, 1);
  assert.equal(env.state.mail.length, 1);
});

test('draw refuses when the prize is out of stock or inactive', () => {
  const env = setup({ notifyEmail: false });
  for (let i = 0; i < 3; i++) register(env);
  const token = login(env);
  const prizeId = addPrize(env, token, 'Sign', 1);
  assert.ok(env.run('adminDraw', token, { prizeId, requestId: 'stock-req-1xx' }).ok);
  const r = env.run('adminDraw', token, { prizeId, requestId: 'stock-req-2xx' });
  assert.equal(r.ok, false);
  assert.match(r.error, /No Sign left/);
  assert.equal(env.run('adminDraw', token, { requestId: 'stock-req-3xx' }).ok, false, 'needs a prize');
});

test('disqualified guests are excluded from drawing', () => {
  const env = setup({ notifyEmail: false, winMode: 'PER_TICKET' });
  register(env); register(env);
  const token = login(env);
  const [g1] = env.table('Guests');
  assert.ok(env.run('adminSetGuestStatus', token, g1.GuestId, 'Disqualified', 'duplicate person').ok);
  for (let i = 0; i < 5; i++) {
    const r = env.run('adminDraw', token, { customPrize: 'K', requestId: 'dq-req-' + i + '-xxxx' });
    assert.notEqual(r.draw.guestId, g1.GuestId);
  }
});

test('draw is fair across guests (chi-square over many independent events)', () => {
  // 6 guests x 5 tickets, one draw per event, repeated. Each guest should win ~1/6 of the time.
  const counts = {};
  const events = 600;
  for (let e = 0; e < events; e++) {
    const env = setup({ notifyEmail: false });
    for (let i = 0; i < 6; i++) register(env, { firstName: 'G' + 'abcdef'[i] + 'x' });
    env.newExecution();
    env.ctx.withLock_(1000, () => {
      const d = env.ctx.drawLocked_({ customPrize: 'K' }, 'test', '');
      const g = env.table('Guests').find((x) => x.GuestId === d.GuestId) || env.ctx.readTable_('Guests').find((x) => x.GuestId === d.GuestId);
      counts[g.FirstName] = (counts[g.FirstName] || 0) + 1;
    });
  }
  const expected = events / 6;
  const chi = Object.values(counts).reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
  assert.equal(Object.keys(counts).length, 6);
  assert.ok(chi < 20.52, 'chi-square ' + chi.toFixed(2) + ' exceeds p=0.001 critical value (df=5)');
});

// ---------------------------------------------------------------------------
// Notifications
// ---------------------------------------------------------------------------

test('email failure does not undo the draw; it is logged and can be resent', () => {
  const env = setup();
  register(env);
  const token = login(env);
  env.state.mailThrows = 'Service invoked too many times';
  const r = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'mailfail-req-1' });
  assert.ok(r.ok);
  assert.equal(r.notifications[0].status, 'Failed');
  assert.match(r.notifications[0].detail, /too many times/);
  assert.equal(env.table('Draws').length, 1);
  env.state.mailThrows = null;
  const re = env.run('adminResend', token, r.draw.drawId);
  assert.equal(re.notifications[0].status, 'Sent');
  const log = env.run('adminNotifications', token, r.draw.drawId).notifications;
  assert.deepEqual(log.map((n) => n.status), ['Sent', 'Failed']);
});

test('email quota exhausted is reported as a failure, not a crash', () => {
  const env = createEnv({ mailQuota: 0 });
  env.newExecution();
  register(env);
  const token = login(env);
  const r = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'quota-req-001' });
  assert.ok(r.ok);
  assert.equal(r.notifications[0].status, 'Failed');
  assert.match(r.notifications[0].detail, /limit/);
});

test('SMS via Twilio: skipped without credentials, sent with them, failure logged', () => {
  const env = setup({ notifySms: true, notifyEmail: false });
  register(env); register(env); register(env);
  const token = login(env);
  let r = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'sms-req-0001' });
  assert.equal(r.notifications[0].status, 'Skipped');
  env.state.props.set('TWILIO_ACCOUNT_SID', 'AC123');
  env.state.props.set('TWILIO_AUTH_TOKEN', 'tok');
  env.state.props.set('TWILIO_FROM', '+14105550000');
  r = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'sms-req-0002' });
  assert.equal(r.notifications[0].status, 'Sent');
  const sent = env.state.fetches.at(-1);
  assert.match(sent.url, /AC123\/Messages\.json$/);
  assert.match(sent.params.payload.To, /^\+1\d{10}$/);
  assert.match(sent.params.payload.Body, /STOP/);
  env.state.fetchResponse = { code: 400, body: { message: 'Invalid To number' } };
  r = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'sms-req-0003' });
  assert.equal(r.notifications[0].status, 'Failed');
  assert.match(r.notifications[0].detail, /Invalid To/);
});

// ---------------------------------------------------------------------------
// Claiming, expiry, forfeits, redraws
// ---------------------------------------------------------------------------

function drawOne(env, token, extra = {}) {
  const r = env.run('adminDraw', token, { customPrize: 'Hat', requestId: 'r-' + Math.random().toString(36).slice(2, 12), ...extra });
  assert.ok(r.ok, r.error);
  return r.draw;
}

function expireDraw(env, drawId) {
  const sh = env.state.sheets.get('Draws');
  const h = sh.data[0];
  const row = sh.data.find((r) => r[h.indexOf('DrawId')] === drawId);
  row[h.indexOf('ClaimDeadline')] = new Date(Date.now() - 60000);
}

test('claim once; second claim is refused with who/when', () => {
  const env = setup({ notifyEmail: false });
  register(env);
  const token = login(env);
  const d = drawOne(env, token);
  const c1 = env.run('adminClaim', token, d.drawId, false);
  assert.ok(c1.ok);
  assert.equal(c1.draw.status, 'Claimed');
  const c2 = env.run('adminClaim', token, d.drawId, false);
  assert.equal(c2.ok, false);
  assert.match(c2.error, /Already claimed at .*\(by Sam\)/);
  assert.equal(env.table('Draws')[0].ResolvedBy, 'Sam');
});

test('search finds a winner by name, phone, email or ticket code', () => {
  const env = setup({ notifyEmail: false });
  register(env, { firstName: 'Craig', lastName: 'Warrington', email: 'craig.w@example.net', phone: '302-430-3286' });
  register(env);
  const token = login(env);
  const d = drawOne(env, token);
  for (const q of ['craig', 'warrington craig', '3024303286', '(302) 430-3286', 'craig.w@example', d.ticketId.toLowerCase()]) {
    const r = env.run('adminSearch', token, q);
    assert.ok(r.results.length >= 1, q);
  }
  const hit = env.run('adminSearch', token, d.ticketId).results[0];
  assert.equal(hit.draws[0].drawId, d.drawId);
});

test('claim after deadline needs confirmation; then is recorded as late', () => {
  const env = setup({ notifyEmail: false, claimMinutes: 10 });
  register(env);
  const token = login(env);
  const d = drawOne(env, token);
  expireDraw(env, d.drawId);
  const c = env.run('adminClaim', token, d.drawId, false);
  assert.equal(c.needsLateConfirm, true);
  const c2 = env.run('adminClaim', token, d.drawId, true);
  assert.ok(c2.ok);
  assert.equal(c2.draw.lateClaim, true);
});

test('expired prize can be redrawn; original ticket stays out; inventory reused', () => {
  const env = setup({ notifyEmail: false, claimMinutes: 10, winMode: 'PER_TICKET' });
  for (let i = 0; i < 3; i++) register(env);
  const token = login(env);
  const prizeId = addPrize(env, token, 'Hat', 1);
  const d = drawOne(env, token, { prizeId, customPrize: undefined });
  assert.equal(env.run('adminRedraw', token, d.drawId, 'redraw-req-00a').ok, false, 'cannot redraw an awaiting prize');
  expireDraw(env, d.drawId);
  assert.equal(env.run('adminDashboard', token).prizes[0].remaining, 1, 'expired prize returns to inventory');
  const r = env.run('adminRedraw', token, d.drawId, 'redraw-req-001');
  assert.ok(r.ok, r.error);
  assert.notEqual(r.draw.ticketId, d.ticketId);
  assert.equal(r.draw.redrawOf, d.drawId);
  assert.equal(r.draw.prize, 'Hat');
  const orig = env.table('Draws').find((x) => x.DrawId === d.drawId);
  assert.equal(orig.Status, 'Expired');
  assert.equal(orig.RedrawnAs, r.draw.drawId);
  const t = env.table('Tickets').find((x) => x.TicketId === d.ticketId);
  assert.equal(t.Status, 'Won', 'original winning ticket is not restored');
  assert.equal(env.run('adminRedraw', token, d.drawId, 'redraw-req-002').ok, false, 'no double redraw');
  assert.equal(env.run('adminClaim', token, d.drawId, true).ok, false, 'redrawn prize cannot be claimed late');
  assert.equal(env.run('adminDashboard', token).prizes[0].remaining, 0);
});

test('forfeit then redraw; claimed prizes cannot be forfeited', () => {
  const env = setup({ notifyEmail: false });
  for (let i = 0; i < 3; i++) register(env);
  const token = login(env);
  const d = drawOne(env, token);
  assert.ok(env.run('adminForfeit', token, d.drawId).ok);
  assert.equal(env.run('adminClaim', token, d.drawId, true).ok, false);
  assert.ok(env.run('adminRedraw', token, d.drawId, 'ff-redraw-0001').ok);
  const d2 = drawOne(env, token);
  env.run('adminClaim', token, d2.drawId, false);
  assert.equal(env.run('adminForfeit', token, d2.drawId).ok, false);
});

test('prize quantity cannot drop below what is already awarded', () => {
  const env = setup({ notifyEmail: false });
  register(env); register(env);
  const token = login(env);
  const prizeId = addPrize(env, token, 'Hat', 2);
  drawOne(env, token, { prizeId }); drawOne(env, token, { prizeId });
  const r = env.run('adminSavePrize', token, { prizeId, name: 'Hat', quantity: 1 });
  assert.equal(r.ok, false);
  assert.ok(env.run('adminSavePrize', token, { prizeId, name: 'Hat', quantity: 5 }).ok);
});

// ---------------------------------------------------------------------------
// Public display & privacy
// ---------------------------------------------------------------------------

test('TV display shows only first name + last initial, never contact details', () => {
  const env = setup();
  register(env, { firstName: 'Bethany', lastName: 'Pennewell', email: 'bp@example.com', phone: '302-841-9613' });
  const token = login(env);
  drawOne(env, token);
  const d = env.run('getDisplayData');
  assert.equal(d.winners[0].name, 'Bethany P.');
  assert.match(d.registerUrl, /\/exec$/, 'TV gets the QR target while registration is open');
  const s = JSON.stringify(d);
  const guestId = env.table('Guests')[0].GuestId;
  for (const leak of ['Pennewell', 'bp@example', '9613', guestId]) assert.ok(!s.includes(leak), leak);
});

test('unsubscribe link withdraws consent; tampered links are rejected', () => {
  const env = setup();
  register(env, { emailConsent: true });
  const g = env.table('Guests')[0];
  env.newExecution();
  const url = env.ctx.unsubscribeUrl_(g.GuestId);
  const t = new URL(url).searchParams.get('t');
  assert.equal(env.run('doGet', { parameter: { view: 'unsubscribe', g: g.GuestId, t: t.slice(0, -1) + (t.slice(-1) === 'x' ? 'y' : 'x') } }).vars.heading, 'Hmm…');
  const page = env.run('doGet', { parameter: { view: 'unsubscribe', g: g.GuestId, t } });
  assert.equal(page.vars.heading, 'Unsubscribed');
  const after = env.table('Guests')[0];
  assert.equal(after.EmailConsent, false);
  assert.ok(after.UnsubscribedAt instanceof Date);
});

test('marketing export includes only opted-in, not-unsubscribed guests', () => {
  const env = setup();
  register(env, { emailConsent: true, firstName: 'Yes' });
  register(env, { emailConsent: false, firstName: 'Nope' });
  env.newExecution();
  const rows = env.ctx.marketingRows_(env.ctx.readTable_('Guests'), 'email');
  assert.equal(rows.length, 1);
  assert.equal(rows[0][0], 'Yes');
  assert.match(rows[0][5], /view=unsubscribe/);
  assert.equal(env.ctx.marketingRows_(env.ctx.readTable_('Guests'), 'sms').length, 0);
});

test('purge removes contact details of non-consenting guests but keeps the audit trail', () => {
  const env = setup({ notifyEmail: false });
  register(env, { emailConsent: true, firstName: 'Keep', lastName: 'Me' });
  register(env, { emailConsent: false, firstName: 'Drop', lastName: 'Details' });
  register(env, { emailConsent: false, firstName: 'Drop', lastName: 'Details', email: 'dup@example.com' }); // flagged name dup
  const token = login(env);
  drawOne(env, token); drawOne(env, token);
  env.newExecution();
  env.ctx.withLock_(1000, () => env.ctx.purgeNonConsenting_());
  const [keep, drop] = env.table('Guests');
  assert.equal(keep.Email !== '', true);
  assert.equal(drop.Email, '');
  assert.equal(drop.Phone, '');
  assert.equal(drop.LastName, 'D.');
  assert.ok(env.table('Draws').every((d) => !/Details/.test(d.WinnerName)));
  assert.ok(env.table('Duplicates').every((d) => d.Email === '' && d.Phone === ''));
  assert.equal(env.table('Tickets').length, 15);
  assert.equal(env.state.lockViolations.length, 0);
});

test('settings validation rejects bad values', () => {
  const env = setup();
  const token = login(env);
  assert.equal(env.run('adminSaveSettings', token, { winMode: 'EVERYONE_WINS' }).ok, false);
  assert.equal(env.run('adminSaveSettings', token, { ticketsPerGuest: 0 }).ok, false);
  assert.equal(env.run('adminSaveSettings', token, { officialRulesUrl: 'javascript:alert(1)' }).ok, false);
  const ok = env.run('adminSaveSettings', token, { rounds: 'Pregame\nHalftime\n', claimMinutes: '10', bogus: 1 });
  assert.deepEqual(ok.settings.rounds, ['Pregame', 'Halftime']);
  assert.equal(ok.settings.claimMinutes, 10);
  assert.equal(ok.settings.bogus, undefined);
});

test('every write to raffle tables in a full event happens under the lock', () => {
  const env = setup({ claimMinutes: 10 });
  for (let i = 0; i < 20; i++) register(env, { emailConsent: i % 2 === 0 });
  register(env, { email: env.table('Guests')[0].Email });
  const token = login(env);
  const prizeId = addPrize(env, token, 'Shirt', 5);
  const draws = [];
  for (let i = 0; i < 6; i++) draws.push(drawOne(env, token, i < 5 ? { prizeId } : {}));
  env.run('adminClaim', token, draws[0].drawId, false);
  env.run('adminForfeit', token, draws[1].drawId);
  env.run('adminRedraw', token, draws[1].drawId, 'full-event-rd1');
  expireDraw(env, draws[2].drawId);
  env.run('adminDashboard', token);
  env.run('adminDraw', token, { prizeId, requestId: 'full-event-last' });
  env.run('adminResend', token, draws[3].drawId);
  env.run('adminSetGuestStatus', token, env.table('Guests')[5].GuestId, 'Disqualified', 'test');
  assert.deepEqual(env.state.lockViolations, []);
  assert.equal(env.state.formulaWrites.length, 0);
  const ids = env.table('Tickets').map((t) => t.TicketId);
  assert.equal(new Set(ids).size, ids.length);
  const wonTickets = env.table('Draws').map((d) => d.TicketId);
  assert.equal(new Set(wonTickets).size, wonTickets.length, 'no ticket won twice');
});

test('doGet routes to each page', () => {
  const env = setup();
  assert.equal(env.run('doGet', { parameter: {} }).file, 'Register');
  assert.equal(env.run('doGet', { parameter: { view: 'staff' } }).file, 'Admin');
  assert.equal(env.run('doGet', { parameter: { view: 'display' } }).file, 'Display');
  assert.equal(env.run('doGet', { parameter: { view: 'display' } }).frame, 'ALLOWALL', 'TV board embeddable by tv.html');
  assert.equal(env.run('doGet', { parameter: { view: 'staff' } }).frame, 'DEFAULT', 'staff page must never be embeddable');
  assert.equal(env.run('doGet', { parameter: {} }).frame, 'DEFAULT', 'registration page must never be embeddable');
  const reg = env.run('doGet', {});
  assert.ok(!reg.vars.config.includes('<'), 'config JSON must be safe inside <script>');
});

test('start new event archives data, keeps prizes/settings, and allows previous guests to re-enter', () => {
  const env = setup({ claimMinutes: 7, notifyEmail: false });
  register(env, { email: 'returning@example.com' });
  const token = login(env);
  addPrize(env, token, 'Hat', 4);
  drawOne(env, token);
  env.newExecution();
  env.ctx.withLock_(1000, () => env.ctx.archiveEvent_('2027-02-14'));
  assert.equal(env.table('Guests').length, 0);
  assert.equal(env.table('Draws').length, 0);
  assert.equal(env.table('Guests 2027-02-14').length, 1);
  assert.equal(env.table('Draws 2027-02-14').length, 1);
  assert.ok(register(env, { email: 'returning@example.com' }).ok);
  const dash = env.run('adminDashboard', token);
  assert.equal(dash.prizes[0].remaining, 4, 'prize inventory resets for the new event');
  assert.equal(dash.settings.claimMinutes, 7);
  env.newExecution();
  env.ctx.withLock_(1000, () => env.ctx.archiveEvent_('2027-02-14'));
  assert.equal(env.table('Guests 2027-02-14 (2)').length, 1, 'same-day archive does not collide');
  assert.deepEqual(env.state.lockViolations, []);
});

test('winners are directed to the configured claim location', () => {
  const env = setup();
  register(env);
  const token = login(env);
  drawOne(env, token);
  assert.match(env.state.mail[0].body, /come to the prize table/);
  assert.ok(!/bartender/i.test(env.state.mail[0].body));
  env.run('adminSaveSettings', token, { claimLocation: 'Kile at the swag table' });
  register(env);
  drawOne(env, token);
  assert.match(env.state.mail[1].body, /come to Kile at the swag table/);
  assert.equal(env.run('getDisplayData').claimLocation, 'Kile at the swag table');
});

test('live ticket status: signed access, shows wins, cache refreshes, unknown after new event', () => {
  const env = setup({ claimMinutes: 10 });
  const reg = register(env);
  assert.match(reg.guestId, /^G-/);
  assert.ok(reg.statusToken);
  let s = env.run('getMyStatus', reg.guestId, reg.statusToken, true);
  assert.ok(s.ok);
  assert.deepEqual(s.wins, []);
  assert.deepEqual(s.tickets, reg.tickets);
  assert.equal(s.claimLocation, 'the prize table');
  assert.equal(env.run('getMyStatus', reg.guestId, reg.statusToken.slice(0, -1) + (reg.statusToken.slice(-1) === 'x' ? 'y' : 'x')).ok, false, 'forged token');
  const other = register(env);
  assert.equal(env.run('getMyStatus', other.guestId, reg.statusToken).ok, false, 'token is per guest');
  assert.ok(!JSON.stringify(s).includes('@'), 'no contact details');

  const token = login(env);
  env.run('getMyStatus', reg.guestId, reg.statusToken); // warm the cache before the draw
  env.run('adminSaveSettings', token, { winMode: 'PER_TICKET' });
  let mine = null;
  for (let i = 0; i < 10 && !mine; i++) {
    const d = drawOne(env, token);
    if (d.guestId === reg.guestId) mine = d;
  }
  assert.ok(mine, 'guest should win within 10 draws');
  s = env.run('getMyStatus', reg.guestId, reg.statusToken);
  const w = s.wins.find((x) => x.ticket === mine.ticketId);
  assert.equal(w.status, 'Awaiting Claim', 'cache was invalidated by the draw');
  assert.ok(w.deadline > Date.now());
  env.run('adminClaim', token, mine.drawId, false);
  assert.equal(env.run('getMyStatus', reg.guestId, reg.statusToken).wins.find((x) => x.ticket === mine.ticketId).status, 'Claimed');

  env.newExecution();
  env.ctx.withLock_(1000, () => env.ctx.archiveEvent_('2027-01-01'));
  assert.equal(env.run('getMyStatus', reg.guestId, reg.statusToken, true).unknown, true);
});

test('staff can switch the TV screen; TV data carries mode, message and prize stock', () => {
  const env = setup({ notifyEmail: false });
  register(env);
  const token = login(env);
  addPrize(env, token, 'Hat', 2);
  assert.equal(env.run('getDisplayData').tvMode, 'winners');
  assert.equal(env.run('adminSetTv', 'bogus-token-000000000000', 'enter').auth, true, 'needs staff login');
  assert.equal(env.run('adminSetTv', token, 'disco').ok, false, 'invalid screen rejected');
  let r = env.run('adminSetTv', token, 'message', 'Halftime drawing at 8:15!');
  assert.ok(r.ok);
  let d = env.run('getDisplayData');
  assert.equal(d.tvMode, 'message');
  assert.equal(d.tvMessage, 'Halftime drawing at 8:15!');
  r = env.run('adminSetTv', token, 'rotate');
  d = env.run('getDisplayData');
  assert.equal(d.tvMode, 'rotate');
  assert.equal(d.tvMessage, 'Halftime drawing at 8:15!', 'message kept when switching screens');
  assert.deepEqual(d.prizes, [{ name: 'Hat', sponsor: 'Distributor', remaining: 2 }]);
  drawOne(env, token, { prizeId: env.table('Prizes')[0].PrizeId });
  assert.equal(env.run('getDisplayData').prizes[0].remaining, 1);
  assert.equal(env.run('adminSaveSettings', token, { raffleTitle: 'Big Game Giveaway' }).settings.tvMode, 'rotate',
    'saving the Settings form does not reset the TV screen');
  assert.ok(env.table('AuditLog').some((a) => a.Action === 'tv'));
});

test('branding: no "Super Bowl" by default; website and brand colors reach every page, the TV and email', () => {
  const env = setup();
  const token = login(env);
  const pub = env.run('getPublicConfig');
  assert.ok(!/super ?bowl/i.test(JSON.stringify(pub)), 'default names avoid the NFL trademark');

  const r = env.run('adminSaveSettings', token, {
    websiteUrl: 'www.example.com/', brandColor: '#C8102E', darkColor: '#000', accentColor: '#ffffff'
  });
  assert.equal(r.ok, true);
  assert.equal(r.settings.websiteUrl, 'https://www.example.com/');
  assert.equal(r.settings.darkColor, '#000000');

  const d = env.run('getDisplayData');
  assert.equal(d.website, 'example.com');
  assert.equal(d.theme['--brand'], '#c8102e');
  assert.equal(d.theme['--brand-ink'], '#ffffff');
  assert.equal(d.theme['--bg-ink'], '#ffffff', 'white text on black');
  assert.equal(d.theme['--accent-ink'], '#111111', 'dark text on white');
  assert.equal(env.run('getPublicConfig').websiteLabel, 'example.com');

  const css = env.run('include', 'Styles');
  assert.match(css, /:root\{--brand:#c8102e;/);

  register(env);
  drawOne(env, token);
  assert.match(env.state.mail[0].htmlBody, /example\.com/);
  assert.match(env.state.mail[0].htmlBody, /background:#000000/);

  for (const bad of [{ brandColor: 'red' }, { brandColor: '#12345g' }, { accentColor: '</style><script>' },
    { websiteUrl: 'javascript:alert(1)' }, { websiteUrl: 'https://x.com/"><script>' }]) {
    assert.equal(env.run('adminSaveSettings', token, bad).ok, false, JSON.stringify(bad));
  }
});

test('links: the menu never hands out the editor-only /dev URL', () => {
  const env = setup();
  const DEV = 'https://script.google.com/macros/s/SCRIPTID/dev';
  const EXEC = 'https://script.google.com/macros/s/DEPLOYID/exec';
  env.state.serviceUrl = DEV;                       // what the spreadsheet menu sees
  assert.equal(env.run('execUrl_'), '', 'unknown until the live app is opened');
  env.state.serviceUrl = EXEC;                      // first visit to the live web app
  env.run('doGet', { parameter: {} });
  env.state.serviceUrl = DEV;
  assert.equal(env.run('execUrl_'), EXEC);
  const token = login(env);
  assert.equal(env.run('adminLinks', token).registerUrl, EXEC);
  assert.equal(env.run('getDisplayData').registerUrl, EXEC);
  assert.match(env.run('unsubscribeUrl_', 'G-TEST-0000'), /^https:\/\/script\.google\.com\/macros\/s\/DEPLOYID\/exec\?view=unsubscribe/);
});
