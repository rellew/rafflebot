'use strict';
/**
 * Live concurrency test against a REAL deployment. Run it against a TEST copy
 * (a separate spreadsheet + deployment), never the live event sheet: it
 * creates fake guests.
 *
 *   node tools/loadtest.js <web-app-url> [concurrent=20]
 *
 * Phase 1: N browsers submit N different guests at the same moment.
 *          Expect: N successes (or "busy, try again" messages), never errors.
 * Phase 2: N browsers submit the SAME email at the same moment.
 *          Expect: exactly 1 success, the rest "already registered".
 * Then open the spreadsheet and confirm: Tickets has exactly 5 x successes rows
 * and every TicketId is unique (Data → Data cleanup → Remove duplicates should find 0).
 */
const { chromium } = require('playwright');

const url = process.argv[2];
const N = parseInt(process.argv[3] || '20', 10);
if (!url || !/^https:\/\/script\.google\.com\//.test(url)) {
  console.error('Usage: node tools/loadtest.js https://script.google.com/macros/s/.../exec [concurrent]');
  process.exit(1);
}

async function appFrame(page) {
  // Apps Script serves the page inside nested sandbox iframes.
  for (let i = 0; i < 60; i++) {
    for (const f of page.frames()) {
      if (await f.$('#firstName').catch(() => null)) return f;
    }
    await page.waitForTimeout(500);
  }
  throw new Error('registration form not found');
}

async function submit(browser, guest) {
  const page = await browser.newPage();
  try {
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    const f = await appFrame(page);
    await f.fill('#firstName', guest.first);
    await f.fill('#lastName', guest.last);
    await f.fill('#phone', guest.phone);
    await f.fill('#email', guest.email);
    await f.check('#rulesAccepted');
    if (await f.isVisible('#ageConfirmed')) await f.check('#ageConfirmed');
    return { page, f };
  } catch (e) {
    await page.close();
    throw e;
  }
}

async function outcome(f) {
  await f.waitForFunction(() => !document.querySelector('#done.hidden') || document.querySelector('#formMsg .notice'), null, { timeout: 90000 });
  if (await f.isVisible('#done')) return 'success';
  const msg = await f.textContent('#formMsg');
  if (/already registered/i.test(msg)) return 'duplicate';
  if (/lot of entries/i.test(msg)) return 'busy';
  return 'error: ' + msg.trim();
}

async function phase(browser, label, guests) {
  const ready = await Promise.all(guests.map((g) => submit(browser, g)));
  const t0 = Date.now();
  // Click every submit button as close to simultaneously as possible.
  await Promise.all(ready.map(({ f }) => f.click('#submitBtn')));
  const results = await Promise.all(ready.map(({ f }) => outcome(f).catch((e) => 'error: ' + e.message)));
  const secs = ((Date.now() - t0) / 1000).toFixed(1);
  await Promise.all(ready.map(({ page }) => page.close()));
  const tally = results.reduce((m, r) => ((m[r] = (m[r] || 0) + 1), m), {});
  console.log(label + ' (' + secs + 's): ' + JSON.stringify(tally));
  return tally;
}

(async () => {
  const browser = await chromium.launch();
  const run = Date.now().toString(36);
  const distinct = Array.from({ length: N }, (_, i) => ({
    first: 'Load', last: 'Test' + run + 'abcdefghijklmnopqrstuvwxyz'[i % 26] + Math.floor(i / 26),
    phone: '(410) 55' + String(i).padStart(1, '0').slice(-1) + '-' + String(1000 + i).slice(-4),
    email: 'load-' + run + '-' + i + '@example.com'
  }));
  const p1 = await phase(browser, 'Phase 1: ' + N + ' different guests at once', distinct);
  const same = Array.from({ length: N }, (_, i) => ({
    first: 'Same', last: 'Person', phone: '(443) 555-' + String(2000 + i), email: 'same-' + run + '@example.com'
  }));
  const p2 = await phase(browser, 'Phase 2: ' + N + ' copies of one email at once', same);
  await browser.close();

  let ok = true;
  if (Object.keys(p1).some((k) => k.startsWith('error'))) { ok = false; console.error('FAIL: errors in phase 1'); }
  if ((p2.success || 0) !== 1) { ok = false; console.error('FAIL: expected exactly 1 success in phase 2, got ' + (p2.success || 0)); }
  if (p1.busy) console.warn('Note: ' + p1.busy + ' guests saw "busy, tap again". Acceptable, but watch it at the real event.');
  console.log(ok ? 'PASS. Now check the Tickets tab: ' + (5 * ((p1.success || 0) + 1)) + ' new tickets, all IDs unique.' : 'FAILED');
  process.exit(ok ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
