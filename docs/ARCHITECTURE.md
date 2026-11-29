# Architecture & decisions

## 1. Options evaluated

| | A. Improve Google Form + Sheet + script | B. Custom web app (e.g. Supabase/Firebase + Vercel/Netlify) | **C. Hybrid: Apps Script web app + Sheets (chosen)** |
|---|---|---|---|
| Cost | $0 | $0 on free tiers, but limits apply (Supabase pauses idle free projects; SMS still costs money) | **$0** |
| Accounts / infrastructure to maintain | Google only | Google + hosting + database + API keys + domain/DNS | **Google only** |
| Block duplicates *before* "submitted" | ❌ Forms always says "submitted" | ✅ | **✅** |
| Show tickets on a confirmation screen | ❌ | ✅ | **✅** |
| Staff dashboard on a tablet | ❌ (Sheet menus need the owner's Google login on a laptop) | ✅ | **✅** |
| Atomic draws / no double registration | Possible with LockService | ✅ DB transactions | **✅ LockService** |
| Data visible as a plain spreadsheet | ✅ | ❌ (needs export) | **✅** |
| Free email to winners | ✅ Gmail | Needs a mail provider | **✅ Gmail** |
| Complexity for a non-technical owner | Low | High | **Low/medium (paste files once, deploy)** |

**Silent winner alerts** (no microphone): (1) the guest's own confirmation screen keeps checking and turns
full-screen gold with "YOU WON" (Android phones also vibrate); (2) the TV board; (3) email; (4) optional texts
(Twilio). Only texts reliably buzz a phone in a pocket: iPhones pause web pages while locked, so the live
screen alerts guests the moment they look at their phone.

**Recommendation: C.** It keeps everything in the Google account you already use and costs nothing.
Owners and staff can still open the data as a normal spreadsheet, and it fixes every problem the
February event exposed (see `LEGACY_REVIEW.md`). Option B only adds value at a scale far beyond a
single bar: February peaked at about 9 sign-ups per minute with about 104 guests.

## 2. Stack & realistic limits

| Piece | Service | Cost | Limit that matters |
|---|---|---|---|
| Registration page, staff dashboard, TV board | Apps Script web app (`HtmlService`) | Free | ~30 simultaneous executions per script; each registration takes about 0.5–1.5 s under the lock |
| Database | The bound Google Sheet | Free | 10M cells; this event uses well under 1% |
| Concurrency control | `LockService` script lock | Free | Waits up to 25 s, then the guest sees "busy, tap again" (no data written) |
| Sessions, idempotency | `CacheService` | Free | 6-hour max TTL, enough for one game |
| Winner email | `MailApp` (Gmail) | Free | **100 emails/day on a personal Gmail account**, 1,500/day on Google Workspace. Only winners are emailed, never every registrant. **February had 88 winners, close to the personal-account cap**, so keep resends and tests low, or use a Workspace account |
| Winner SMS (optional) | Twilio via `UrlFetchApp` | Paid (see below) | Needs A2P 10DLC or toll-free verification before US carriers will deliver |
| QR code | Bundled generator (`QrLib.html`, MIT), no CDN needed | Free | URL stays the same across redeploys |

### SMS cost reality
Automated SMS is not free. Carrier email-to-text gateways are unreliable and are being shut
down (AT&T discontinued its gateway in 2025), so they are not a dependable channel. Twilio
pricing changes, so check current prices; ballpark figures:
- US number: about $1–2/month
- Per text: about $0.01 including carrier fees (about 90 winner texts ≈ $1/event)
- **A2P 10DLC registration** (brand plus campaign): one-time fees of roughly $20–50 plus a small monthly campaign fee. Approval can take **days to weeks**, so start early. A verified toll-free number is an alternative.

The **TV winner display** is the free, reliable way to replace the microphone, and email is the
free direct notice. SMS is optional and off by default.

## 3. Components

```
Guest phone ──QR──▶  /exec                 Register.html  ─▶ submitRegistration()
TV / laptop ───────▶ /exec?view=display    Display.html   ─▶ getDisplayData()  (polls every 10 s)
Staff tablet ──────▶ /exec?view=staff      Admin.html     ─▶ staffLogin() / admin*(token, …)
Owner (Sheet) ─────▶ Raffle menu           setup, passcode, new event, export, purge
                               │
                               ▼
       withLock_()  ──▶  Google Sheet tabs: Guests · Tickets · Draws · Prizes ·
                                            Notifications · Duplicates · AuditLog
       after commit ──▶  MailApp / Twilio  ──▶ Notifications tab
```

| File | Responsibility |
|---|---|
| `Core.gs` | Pure logic: validation, normalization, unbiased RNG, eligibility, privacy masks (unit-tested) |
| `Config.gs` | Settings (Script Properties) and **versioned consent wording** |
| `Db.gs` | Header-keyed table layer over Sheets, formula-injection-safe writes, `withLock_` |
| `Registration.gs` | Registration, duplicate detection, ticket issuing |
| `Draws.gs` | Draw, claim, forfeit, expiry, redraw |
| `Notify.gs` | Email and SMS notifications plus logging |
| `Auth.gs` | Staff passcode, sessions, brute-force throttling, menu guard |
| `Admin.gs` | Dashboard API (every call requires a staff session) |
| `Status.gs` | Guest "live ticket" screen: signed per-guest status checks, cached so 100+ phones can poll cheaply |
| `Privacy.gs` | TV data, unsubscribe links, consent-filtered export, post-event purge |
| `Code.gs` | `doGet` routing, Sheet menu, new-event archiving |

## 4. Data model (one tab per table)

**Guests**: one row per person. `GuestId`, `RegisteredAt`, `FirstName`, `LastName`, `Phone` (E.164
`+1XXXXXXXXXX`), `Email` (lowercased), `EmailKey` (dedupe key: `+tag` removed, Gmail dots removed),
`RulesAcceptedAt`, `AgeConfirmed`, `EmailConsent`/`EmailConsentAt`, `SmsConsent`/`SmsConsentAt`,
`ConsentVersion`, `UnsubscribedAt`, `Status` (Active/Disqualified), `Notes`.

**Tickets**: `TicketId` (e.g. `K7QM-4XZ2`, 40 random bits, no look-alike letters), `GuestId`,
`GuestName`, `IssuedAt`, `Status` (Eligible/Won/Void), `DrawId`.

**Draws** (the permanent winners record): `DrawId`, `DrawnAt`, `Round`, `PrizeId`, `PrizeName`, `TicketId`,
`GuestId`, `WinnerName`, `WinMode`, `EligibleTickets` (pool size, for auditing), `Status`
(Awaiting Claim / Claimed / Expired / Forfeited), `ClaimDeadline`, `ResolvedAt`, `ResolvedBy`,
`LateClaim`, `RedrawOf`, `RedrawnAs`, `DrawnBy`.

**Prizes**: `PrizeId`, `Name`, `Description`, `Sponsor`, `Quantity`, `Active`. *Remaining* is always
computed (`Quantity` − draws Awaiting/Claimed), so it can never drift. Expired or forfeited prizes go
back into inventory automatically.

**Notifications** (every attempt, with masked recipient), **Duplicates** (rejected and flagged
registrations), **AuditLog** (logins, draws, claims, settings changes, exports).

## 5. Correctness & fairness guarantees

- **Atomicity.** Every read-check-write (register, draw, claim, forfeit, redraw, prize edit) runs inside
  one script-wide lock. Two tablets drawing at the same instant cannot pick the same ticket, and
  two phones registering the same email at the same instant cannot both succeed. The test harness
  fails if any data write happens without the lock.
- **Crash safety.** Tickets are written before the guest row, and a ticket is only drawable once its
  guest row exists. A failure between the two writes can never put a half-registered guest in the draw.
- **Idempotency.** The registration form and Draw button send a request ID. A double-tap or a retry
  after a dropped connection returns the *original* result instead of a duplicate error or a second draw.
- **Fair selection.** Each draw picks uniformly from *all* eligible tickets using rejection sampling over
  52 random bits taken from `Utilities.getUuid()` (a random v4 UUID). There is no modulo bias, and no
  `Math.random()`. Chi-square tests over thousands of samples are part of the test suite. The pool
  size is recorded on every draw.
- **Winning tickets are never reused.** A winning ticket is marked `Won` permanently. Redraws of
  expired or forfeited prizes pick a *new* ticket, and the original never returns to the pool.
- **Win modes.** `PER_PERSON` excludes anyone who has been drawn. `PER_TICKET` excludes only won
  tickets. Eligibility is computed at draw time, so switching modes mid-event takes effect immediately.
- **Notifications can't break draws.** They are sent after the draw commits. Failures are logged
  and can be resent with one tap.

## 6. Security & privacy

- Web app runs as the owner; guests are anonymous. Only these functions are callable from a
  browser: `getPublicConfig`, `submitRegistration`, `getDisplayData`, `staffLogin`, `staffLogout`,
  and `admin*` functions, which all require a server-side session token. Everything internal ends
  in `_`, which Apps Script makes private. The Sheet-menu functions refuse to run outside the
  spreadsheet UI.
- Staff passcode is at least 8 characters, salted and hashed (500 rounds of SHA-256), compared in
  constant time, and throttled after 20 failures per 10 minutes. Sessions last 6 hours, and
  changing the passcode signs everyone out.
- Guest-facing responses never reveal other guests' data. The duplicate message is generic, and the
  TV shows only first name, last initial and ticket code.
- All cell writes are protected against formula injection and Sheets' automatic type conversion.
- Least-privilege OAuth scopes: `spreadsheets.currentonly` (this sheet only), `send_mail`,
  `external_request` (Twilio only), `container.ui`, `userinfo.email`.
- Consent: the rules acknowledgement is required. Email and SMS marketing consent are **separate,
  optional, unticked** boxes, stored with timestamp and wording version. Every export row includes a
  signed one-click unsubscribe link. After the event, the "Remove personal data" menu strips contact
  details of guests who did not opt in, and keeps the anonymized draw audit trail.
