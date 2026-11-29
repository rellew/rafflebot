# Skye Bar Raffle

A free, mobile-first promotional swag giveaway for Skye Bar game-day events. Guests scan a QR code,
register in about 30 seconds and get 5 virtual tickets. Staff draw winners from a tablet. Winners see their
own phone screen light up with "YOU WON", are emailed and shown on the TV, then claim their prize at **the prize table**. No microphone needed.

Built as a **Google Apps Script web app backed by Google Sheets**: $0 to run, no servers, and all
data stays readable as a normal spreadsheet. See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for
why this beat a Forms-only setup and a fully custom stack.

| Page | URL | Who |
|---|---|---|
| Registration (QR target) | `…/exec` | Guests |
| Staff dashboard | `…/exec?view=staff` | Staff (passcode) |
| TV winner board | `…/exec?view=display` | Bar TVs |

**Features:** one entry per person (email *and* phone, alias-aware), 5 unique tickets each, fair atomic
draws, one-win-per-person or per-ticket mode, prize inventory, claim window with expiry, forfeit and
redraw, email winners (optional Twilio SMS) with delivery log and resend, search by name, phone,
email or ticket code, duplicate review, separate versioned marketing consent, unsubscribe links,
consent-filtered export, post-event data purge, and "start new event" without changing the QR code.

## Docs
- [Deployment](docs/DEPLOYMENT.md): set it up in about 20 minutes
- [Staff guide](docs/STAFF_GUIDE.md): one-page cheat sheet for the prize table
- [Bar TV setup](docs/TV_SETUP.md): laptop + wireless HDMI, TV screens, launcher
- [Launch checklist](docs/LAUNCH_CHECKLIST.md): sweepstakes, alcohol and messaging items to confirm
- [Test plan](docs/TEST_PLAN.md): automated tests, browser walkthrough, rehearsal, live load test
- [Review of the February system](docs/LEGACY_REVIEW.md)

## Development
```
npm test                       # 56 tests against an in-memory fake of Google's services
node tools/preview.js out/     # real pages in headless Chromium + screenshots
npm run loadtest -- <url> 20   # live concurrency test against a TEST deployment
```
Source lives in `apps-script/`. Push it with `clasp` or paste it into the editor (see Deployment).
