# Deployment (about 20 minutes, no coding)

You need the Google account that will "own" the raffle and send winner emails. The account you used
in February works.

## 1. Create the spreadsheet and script
1. In Google Drive create a **new blank spreadsheet** named e.g. `Skye Bar Raffle`. Don't reuse the
   February "Big Game Raffle (Responses)" sheet; keep it as your historical record.
2. In the new sheet: **Extensions → Apps Script**. This creates a script *bound* to the sheet.
3. In the Apps Script editor:
   - Click the ⚙ **Project Settings** gear → tick **Show "appsscript.json" manifest file**.
   - Open `appsscript.json` and replace its contents with `apps-script/appsscript.json` from this repo.
     The time zone is `America/New_York`; change it if the bar isn't on Eastern time.
   - **Quick way (9 pastes):** use the files in `dist/` (also in Google Drive under
     *Skye Bar Raffle → Code to paste*). Replace the default `Code.gs` contents with all of
     `dist/Raffle.gs`, which combines every server file. Then add an HTML file (**+ → HTML**) for each
     of `Admin`, `ClientLib`, `Display`, `Message`, `QrLib`, `Register`, `Styles` and paste the matching
     `.html` file. The editor adds `.html` itself, so type the name without it.
   - *Or, file by file:* paste `apps-script/Code.gs` into `Code.gs`, add a script file (**+ → Script**)
     for each of `Admin`, `Auth`, `Config`, `Core`, `Db`, `Draws`, `Notify`, `Privacy`, `Registration`,
     `Status`, and add the same HTML files as above. Don't mix the two ways: `Raffle.gs` already
     contains everything, and duplicates would clash.
   - After changing anything in `apps-script/`, run `node tools/bundle.js` to rebuild `dist/`.
   - Click 💾 **Save**.

   *Alternative for developers:* `npm i -g @google/clasp`, `clasp login`,
   `clasp create --type sheets --title "Skye Bar Raffle" --rootDir apps-script`, then `clasp push`.

## 2. Initialize
1. Reload the spreadsheet. A **Raffle** menu appears after a few seconds.
2. **Raffle → 1. Initial setup.** Google asks you to authorize. Choose your account →
   "Advanced" → "Go to … (unsafe)" (this warning appears for every personal script) → **Allow**.
   It creates the tabs: Guests, Tickets, Draws, Prizes, Notifications, Duplicates, AuditLog.
3. **Raffle → 2. Set staff passcode.** Use at least 8 characters, e.g. `blue-hat-touchdown`. Share it
   only with staff working the event.
4. **Raffle → Send myself a test winner email** to confirm Gmail sending works.

## 3. Deploy the web app
1. In the Apps Script editor: **Deploy → New deployment** → type **Web app**.
2. *Execute as:* **Me**. *Who has access:* **Anyone**.
3. **Deploy** → copy the **Web app URL** (ends in `/exec`). This is the permanent QR code link.
4. Open that `/exec` link once yourself. After that, **Raffle → Show links** in the sheet lists all three.
   You can also build them by hand from the `/exec` link:
   - Guest registration: `…/exec`
   - Staff dashboard: `…/exec?view=staff` (bookmark it on the staff tablet or phone)
   - TV winner board: `…/exec?view=display` (for the bar TV; see `TV_SETUP.md`)

> **"Page not found"?** (1) Use the link ending in `/exec`. A link ending in `/dev` is the editor's test
> link and won't work for guests. (2) If you're signed in to more than one Google account, Google can
> show "Page not found" or "unable to open the file". Test in a private/incognito window, which is
> also how guests see it. (3) Check the deployment's **Who has access** is **Anyone**.

> **Updating code later without changing the QR code:** Deploy → **Manage deployments** → ✏ Edit →
> Version: **New version** → Deploy. Don't use "New deployment" again; that creates a new URL.

## 4. Configure the event (staff dashboard)
1. Open the staff link, sign in with your name and the passcode.
2. **Settings:** check the title and venue, the **Branding** section (website and colors, preset to
   skyebaroc.com's teal, black and coral), **Claim location** (default "the prize table"), repeat-winner
   mode, claim window (default 15 minutes), rounds, and links to the official rules and a privacy
   contact. Rules and privacy are strongly recommended; see `LAUNCH_CHECKLIST.md`.
3. **Prizes:** add each item of swag with its quantity and sponsor.
4. **QR & Links:** print the sign (table tents, bar top). Test-scan it with an iPhone and an Android
   phone.

## 5. Rehearse (do not skip)
Run the event-day rehearsal in `TEST_PLAN.md` §3 with two phones and the tablet. Then **Raffle → Start
new event** to archive the rehearsal data, so you start the real event clean. The QR code keeps
working.

## Optional: SMS winner texts (paid)
1. Create a Twilio account, buy a number, and complete **A2P 10DLC** registration (or toll-free
   verification). This can take days to weeks, so start well before the event.
2. Apps Script editor → ⚙ Project Settings → **Script Properties** → add `TWILIO_ACCOUNT_SID`,
   `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` (e.g. `+14105550123`).
3. Dashboard → Settings → tick **Text winners via Twilio**. The registration page then shows the
   texting disclosure automatically.

## Optional: live concurrency test
On a **test copy** (a separate spreadsheet and deployment, never the live one):
`npm run loadtest -- "<test web app URL>" 20`. It submits 20 different guests at once, then 20 copies
of one email at once. It expects every distinct guest registered (or told "busy, tap again") and
exactly one of the copies accepted.

## Known limitations
- On personal Gmail accounts Google shows a small banner on the page: "This application was created by a
  Google Apps Script user". It is cosmetic and can't be removed without Google Workspace.
- Gmail limit on a personal account: **100 emails/day**. February had **88 winners**, so a similar event
  uses most of that. Don't send test emails on event day, and use resend sparingly. If the limit is
  reached, the dashboard shows "Failed: daily Gmail sending limit reached" and the TV board still
  shows winners. A Google Workspace account (1,500/day) removes the concern.
- Staff sessions last 6 hours. If someone is signed out mid-game, they sign in again.
