'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { createEnv } = require('./harness');

const { ctx } = createEnv();
const hex = () => crypto.randomBytes(8).toString('hex');

test('email validation uses the required pattern and normalizes', () => {
  assert.equal(ctx.normalizeEmail('  John.Smith@Example.COM '), 'john.smith@example.com');
  for (const ok of ['a@b.co', 'first.last+tag@sub.example.org', 'x_y%z@domain.io']) {
    assert.ok(ctx.EMAIL_RE.test(ok), ok);
  }
  for (const bad of ['', 'no-at.com', 'a@b', 'a@b.c', 'a b@c.com', 'a@b..', '@example.com']) {
    assert.ok(!ctx.EMAIL_RE.test(bad), bad);
  }
});

test('email dedupe key collapses +tags and gmail dots', () => {
  assert.equal(ctx.emailDedupeKey('J.Smith+raffle@Gmail.com'), 'jsmith@gmail.com');
  assert.equal(ctx.emailDedupeKey('jsmith@googlemail.com'), 'jsmith@gmail.com');
  assert.equal(ctx.emailDedupeKey('j.smith+x@yahoo.com'), 'j.smith@yahoo.com');
  assert.notEqual(ctx.emailDedupeKey('j.smith@yahoo.com'), ctx.emailDedupeKey('jsmith@yahoo.com'));
});

test('phone validation accepts US formats and normalizes to E.164', () => {
  const cases = {
    '4105551234': '+14105551234',
    '(410) 555-1234': '+14105551234',
    '410.555.1234': '+14105551234',
    '410-555-1234': '+14105551234',
    '+1 410 555 1234': '+14105551234',
    '+14105551234': '+14105551234',
    ' 410 555 1234 ': '+14105551234'
  };
  for (const [input, want] of Object.entries(cases)) assert.equal(ctx.normalizePhone(input), want, input);
  for (const bad of ['', '555-1234', '1234567890', '0105551234', '4101551234', '+44 20 7946 0958', '410555123', 'abc']) {
    assert.equal(ctx.normalizePhone(bad), null, bad);
  }
  assert.equal(ctx.formatPhone('+14105551234'), '(410) 555-1234');
});

test('names are cleaned and junk rejected', () => {
  assert.equal(ctx.cleanName('  Nathan   '), 'Nathan');
  assert.equal(ctx.cleanName("Mary-Kate O'Neil"), "Mary-Kate O'Neil");
  assert.equal(ctx.cleanName('Monción'), 'Monción');
  assert.equal(ctx.cleanName(''), null);
  assert.equal(ctx.cleanName('12345'), null);
  assert.equal(ctx.cleanName('<script>'), null);
  assert.equal(ctx.cleanName('=HYPERLINK("x")'), null);
  assert.equal(ctx.cleanName('x'.repeat(51)), null);
});

test('validateRegistration requires rules, optional consent is separate', () => {
  const base = { firstName: 'A', lastName: 'B', email: 'a@b.co', phone: '4105551234', rulesAccepted: true, ageConfirmed: true };
  assert.ok(ctx.validateRegistration(base, { requireAge21: true }).ok);
  const noRules = ctx.validateRegistration({ ...base, rulesAccepted: false }, {});
  assert.ok(!noRules.ok && noRules.errors.rulesAccepted);
  const noAge = ctx.validateRegistration({ ...base, ageConfirmed: false }, { requireAge21: true });
  assert.ok(noAge.errors.ageConfirmed);
  assert.ok(ctx.validateRegistration({ ...base, ageConfirmed: false }, { requireAge21: false }).ok);
  const v = ctx.validateRegistration({ ...base, emailConsent: true, smsConsent: true }, { offerSmsMarketing: false });
  assert.equal(v.value.emailConsent, true);
  assert.equal(v.value.smsConsent, false, 'SMS consent ignored unless the option was shown');
});

test('randomIntBelow is in range, unbiased (chi-square), and rejects bad n', () => {
  const n = 7, trials = 70000, counts = new Array(n).fill(0);
  for (let i = 0; i < trials; i++) {
    const x = ctx.randomIntBelow(n, hex);
    assert.ok(x >= 0 && x < n && Number.isInteger(x));
    counts[x]++;
  }
  const expected = trials / n;
  const chi = counts.reduce((s, c) => s + (c - expected) ** 2 / expected, 0);
  assert.ok(chi < 22.46, 'chi-square ' + chi + ' exceeds p=0.001 critical value for df=6'); // df=6
  assert.equal(ctx.randomIntBelow(1, hex), 0);
  assert.throws(() => ctx.randomIntBelow(0, hex));
  assert.throws(() => ctx.randomIntBelow(2.5, hex));
});

test('randomIntBelow rejects out-of-range samples instead of using modulo bias', () => {
  // First sample is the maximum 52-bit value (always >= limit for n=3), second is 5.
  const seq = ['fffffffffffff', '0000000000005'];
  let i = 0;
  assert.equal(ctx.randomIntBelow(3, () => seq[i++]), 2);
  assert.equal(i, 2);
});

test('codes are readable, unique and avoid confusable letters', () => {
  const seen = {};
  for (let i = 0; i < 2000; i++) {
    const c = ctx.uniqueCode('', seen, hex);
    assert.match(c, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  }
  assert.equal(Object.keys(seen).length, 2000);
  assert.match(ctx.makeCode('G', hex), /^G-.{4}-.{4}$/);
});

test('eligibleTickets enforces status, guest state and win mode', () => {
  const guests = {
    g1: { GuestId: 'g1', Status: 'Active' },
    g2: { GuestId: 'g2', Status: 'Active' },
    g3: { GuestId: 'g3', Status: 'Disqualified' }
  };
  const tickets = [
    { TicketId: 'a', GuestId: 'g1', Status: 'Won' },
    { TicketId: 'b', GuestId: 'g1', Status: 'Eligible' },
    { TicketId: 'c', GuestId: 'g2', Status: 'Eligible' },
    { TicketId: 'd', GuestId: 'g3', Status: 'Eligible' },
    { TicketId: 'e', GuestId: 'ghost', Status: 'Eligible' }
  ];
  const draws = [{ GuestId: 'g1', TicketId: 'a' }];
  const ids = (m) => Array.from(ctx.eligibleTickets(tickets, guests, draws, m), (t) => t.TicketId);
  assert.deepEqual(ids('PER_TICKET'), ['b', 'c']);
  assert.deepEqual(ids('PER_PERSON'), ['c']);
});

test('effective status expires overdue awaiting draws only', () => {
  const now = Date.now();
  assert.equal(ctx.effectiveDrawStatus({ Status: 'Awaiting Claim', ClaimDeadline: new Date(now - 1) }, now), 'Expired');
  assert.equal(ctx.effectiveDrawStatus({ Status: 'Awaiting Claim', ClaimDeadline: new Date(now + 60000) }, now), 'Awaiting Claim');
  assert.equal(ctx.effectiveDrawStatus({ Status: 'Awaiting Claim', ClaimDeadline: '' }, now), 'Awaiting Claim');
  assert.equal(ctx.effectiveDrawStatus({ Status: 'Claimed', ClaimDeadline: new Date(now - 1) }, now), 'Claimed');
});

test('privacy helpers', () => {
  assert.equal(ctx.publicName('John', 'smith'), 'John S.');
  assert.equal(ctx.maskEmail('john@example.com'), 'j***@example.com');
  assert.equal(ctx.maskPhone('+14105551234'), '***-***-1234');
  assert.equal(ctx.sanitizeCell('=IMPORTXML("http://x")'), "'=IMPORTXML(\"http://x\")");
  assert.equal(ctx.sanitizeCell('+14105551234'), "'+14105551234");
  assert.equal(ctx.sanitizeCell('2026-1012'), "'2026-1012");
  assert.equal(ctx.sanitizeCell('Smith'), 'Smith');
  assert.equal(ctx.sanitizeCell(5), 5);
});
