'use strict';
/**
 * Renders the real HTML pages in headless Chromium against the in-memory
 * backend from test/harness.js (google.script.run is bridged to Node), then
 * walks through a full event: register, duplicate, staff login, add prize,
 * draw, claim, TV display. Fails on any browser console error.
 *
 *   node tools/preview.js [outDir]     (screenshots are written to outDir)
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');
const { createEnv } = require('../test/harness');

const SRC = path.join(__dirname, '..', 'apps-script');
const OUT = process.argv[2] || path.join(__dirname, '..', 'preview-out');

const STUB = `<script>
window.google = { script: { run: (function make(ok, fail) {
  return new Proxy({}, { get: function (_, name) {
    if (name === 'withSuccessHandler') return function (f) { return make(f, fail); };
    if (name === 'withFailureHandler') return function (f) { return make(ok, f); };
    return function () {
      var args = Array.prototype.slice.call(arguments);
      window.__gs(name, JSON.stringify(args)).then(function (r) {
        r = JSON.parse(r);
        if (r && r.__error) { fail && fail(new Error(r.__error)); } else { ok && ok(r.value); }
      });
    };
  } });
})() } };
</script>`;

function renderTemplate(env, file, vars) {
  let html = fs.readFileSync(path.join(SRC, file + '.html'), 'utf8');
  html = html.replace(/<\?!= include\('(\w+)'\) \?>/g, (_, n) => fs.readFileSync(path.join(SRC, n + '.html'), 'utf8'));
  html = html.replace(/<\?!= (\w+) \?>/g, (_, v) => vars[v]);
  html = html.replace(/<\?= (\w+) \?>/g, (_, v) => String(vars[v]).replace(/</g, '&lt;'));
  return html.replace('<head>', '<head>' + STUB);
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const env = createEnv();
  env.newExecution();
  env.ctx.setStaffPasscode_('touchdown-2026');
  env.ctx.saveSettings_({ claimMinutes: 15 });

  const browser = await chromium.launch();
  const errors = [];
  async function open(view, viewport) {
    const page = await browser.newPage({ viewport });
    page.on('console', (m) => { if (m.type() === 'error' && !/qrcode|cdnjs|ERR_|Failed to load resource/.test(m.text())) errors.push(view + ': ' + m.text()); });
    page.on('pageerror', (e) => errors.push(view + ': ' + e.message));
    await page.exposeFunction('__gs', (name, argsJson) => {
      try {
        if (/_$/.test(name)) throw new Error('private function');
        return JSON.stringify({ value: env.run(name, ...JSON.parse(argsJson)) });
      } catch (e) {
        return JSON.stringify({ __error: e.message });
      }
    });
    await page.route('https://raffle.test/**', (route) => {
      env.newExecution();
      const page = env.ctx.doGet({ parameter: { view } });
      route.fulfill({ contentType: 'text/html; charset=utf-8', body: renderTemplate(env, page.file, page.vars) });
    });
    await page.goto('https://raffle.test/');
    return page;
  }

  // Guest registration on a phone
  const phone = { width: 390, height: 844 };
  const reg = await open('register', phone);
  await reg.screenshot({ path: path.join(OUT, '1-register.png'), fullPage: true });
  await reg.click('#submitBtn');
  await reg.screenshot({ path: path.join(OUT, '2-register-errors.png'), fullPage: true });
  await reg.fill('#firstName', 'Jessa');
  await reg.fill('#lastName', 'Hoover');
  await reg.fill('#phone', '443 614 3962');
  await reg.fill('#email', 'Jessa.Test@Example.com ');
  await reg.check('#rulesAccepted');
  await reg.check('#ageConfirmed');
  await reg.click('#submitBtn');
  await reg.waitForSelector('#done:not(.hidden)');
  await reg.screenshot({ path: path.join(OUT, '3-register-done.png'), fullPage: true });

  const dup = await open('register', phone);
  await dup.fill('#firstName', 'Jessa'); await dup.fill('#lastName', 'Hoover');
  await dup.fill('#phone', '(443) 614-3962'); await dup.fill('#email', 'other@example.com');
  await dup.check('#rulesAccepted'); await dup.check('#ageConfirmed');
  await dup.click('#submitBtn');
  await dup.waitForSelector('#formMsg .notice');
  await dup.screenshot({ path: path.join(OUT, '4-register-duplicate.png'), fullPage: true });

  for (let i = 0; i < 12; i++) {
    env.run('submitRegistration', { firstName: 'Fan' + 'abcdefghijkl'[i], lastName: 'Guest', phone: '410555' + String(1000 + i),
      email: 'fan' + i + '@example.com', rulesAccepted: true, ageConfirmed: true, emailConsent: i % 3 === 0 });
  }

  // Staff dashboard on a tablet
  const admin = await open('staff', { width: 1024, height: 900 });
  await admin.fill('#staffName', 'Kile');
  await admin.fill('#passcode', 'wrong-pass');
  await admin.click('#loginBtn');
  await admin.waitForSelector('#loginMsg .notice');
  await admin.fill('#passcode', 'touchdown-2026');
  await admin.click('#loginBtn');
  await admin.waitForSelector('#appView:not(.hidden) .stat');
  await admin.click('[data-tab=prizes]');
  await admin.fill('#pName', 'Promo T-Shirt'); await admin.fill('#pQty', '6'); await admin.fill('#pSponsor', 'Local Brewery');
  await admin.click('#prizeSaveBtn');
  await admin.waitForSelector('#prizeBody td b');
  await admin.screenshot({ path: path.join(OUT, '5-admin-prizes.png'), fullPage: true });
  await admin.click('[data-tab=draw]');
  await admin.waitForFunction(() => document.querySelector('#prizeSel option') && document.querySelector('#prizeSel').value !== '__custom');
  await admin.selectOption('#roundSel', '1st Quarter');
  await admin.click('#drawBtn');
  await admin.waitForSelector('.winner-card');
  await admin.screenshot({ path: path.join(OUT, '6-admin-draw.png'), fullPage: true });
  await admin.click('#drawBtn');
  try {
    await admin.waitForFunction(() => document.querySelectorAll('#winBody tr').length >= 2, null, { timeout: 8000 });
  } catch (e) {
    console.error('DEBUG drawResult:', await admin.textContent('#drawResult'), '| rows:', await admin.$$eval('#winBody tr', (r) => r.length),
      '| draws in sheet:', env.table('Draws').length, '| btn disabled:', await admin.$eval('#drawBtn', (b) => b.disabled));
    throw e;
  }
  await admin.click('[data-tab=winners]');
  await admin.screenshot({ path: path.join(OUT, '7-admin-winners.png'), fullPage: true });
  const ticket = await admin.$eval('#winBody tr td:nth-child(2) .code', (el) => el.textContent);
  await admin.click('[data-tab=claim]');
  await admin.fill('#searchQ', ticket);
  await admin.click('#searchBtn');
  await admin.waitForSelector('#searchResults .card');
  await admin.click('#searchResults button[data-act=claim]');
  await admin.waitForSelector('#globalMsg .notice.ok');
  await admin.screenshot({ path: path.join(OUT, '8-admin-claimed.png'), fullPage: true });
  await admin.click('[data-tab=settings]');
  await admin.screenshot({ path: path.join(OUT, '9-admin-settings.png'), fullPage: true });
  await admin.click('[data-tab=dupes]');
  await admin.waitForSelector('#dupBody td');

  // Phone-width dashboard (bartender's phone)
  await admin.setViewportSize({ width: 390, height: 844 });
  await admin.click('[data-tab=winners]');
  await admin.screenshot({ path: path.join(OUT, '10-admin-phone.png'), fullPage: true });

  // TV display
  const tv = await open('display', { width: 1920, height: 1080 });
  await tv.waitForSelector('.latest');
  await tv.screenshot({ path: path.join(OUT, '11-tv-display.png') });
  const tvText = await tv.textContent('body');
  if (/@|Hoover|Guest\b(?! )/.test(tvText.replace(/Guest\s/g, ''))) errors.push('display leaks personal data');

  // Silent winner alert on the guest's own screen
  const me = await reg.evaluate(() => ME && ME.g);
  if (!me) errors.push('guest page did not keep live status');
  env.newExecution();
  env.ctx.saveSettings_({ winMode: 'PER_TICKET' });
  for (let i = 0; i < 60; i++) {
    env.newExecution();
    const d = env.ctx.withLock_(1000, () => env.ctx.drawLocked_({ customPrize: 'Koozie' }, 'preview', ''));
    if (d.GuestId === me) break;
  }
  await reg.evaluate(() => poll());
  await reg.waitForSelector('#winOverlay:not(.hidden)', { timeout: 10000 });
  await reg.screenshot({ path: path.join(OUT, '12-guest-you-won.png') });
  await reg.click('#winOk');
  await reg.screenshot({ path: path.join(OUT, '13-guest-after-win.png'), fullPage: true });

  const overflow = await reg.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  if (overflow) errors.push('register page scrolls horizontally on phone');

  await browser.close();
  console.log('Screenshots in ' + OUT);
  console.log('Guests: ' + env.table('Guests').length + ', draws: ' + env.table('Draws').length +
    ', claimed: ' + env.table('Draws').filter((d) => d.Status === 'Claimed').length +
    ', lock violations: ' + env.state.lockViolations.length);
  if (errors.length) { console.error('ERRORS:\n' + errors.join('\n')); process.exit(1); }
  console.log('No browser errors.');
})().catch((e) => { console.error(e); process.exit(1); });
