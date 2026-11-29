# Test plan

## 1. Automated tests (`npm test`, Node 18+)
`test/harness.js` fakes the Google services (Sheets, Lock, Cache, Properties, Mail, UrlFetch, Session)
and loads every `.gs` file into one shared scope, the way Apps Script does. The fake Sheets layer
reproduces the behaviour that causes real bugs: number and date coercion, formula injection, and
the apostrophe text prefix. It also **records any data write made without the script lock**.

| Area | What is verified |
|---|---|
| Validation | Required email/phone regexes; E.164 normalization; NANP rules; junk names; required rules box; optional consent stays optional |
| Duplicates | Same email in other case/whitespace, `+tag`, Gmail dots; same phone in another format; generic message leaks nothing; same-name flagged but allowed |
| Simultaneous submissions | Lock contention returns "busy" and writes nothing; double-tap/retry with the same submission ID returns the original success; every write in a simulated full event happens under the lock; orphan tickets (crash mid-registration) are never drawable |
| Tickets | Exactly N unique tickets per guest; IDs unique across thousands |
| Drawing | Winning ticket marked and linked; inventory decremented; out-of-stock refused; PER_PERSON never repeats a guest; PER_TICKET never repeats a ticket; mode switch mid-event; disqualified guests excluded; same request ID never draws twice |
| Fairness | Chi-square test on the RNG (70k samples) and on whole draws (600 events, 6 guests); rejection sampling verified (no modulo bias) |
| Notifications | Email failure keeps the draw, logs Failed, and resend succeeds; Gmail quota exhausted reported cleanly; Twilio skipped/sent/failed paths; recipient masked in logs; claim location in message |
| Claims | Single claim; second claim refused with who and when; late claim needs confirmation; expired → redraw keeps the original ticket out and reuses inventory; no double redraw; forfeit rules; prize quantity can't go below awarded |
| Security | All admin APIs reject bad tokens; wrong passcode, throttling, passcode change revokes sessions; passcode never stored in plain text; menu-only functions refuse web calls; settings validation (incl. `javascript:` URLs) |
| Privacy | TV shows first name + initial only; unsubscribe link works and tampered links fail; export only includes opt-ins; purge strips non-consenting contacts and keeps the audit trail |
| Reuse | "Start new event" archives tabs, keeps settings and prizes, and lets returning guests re-enter |

Mutation check: removing the lock from registration makes 5 tests fail, and introducing modulo bias
makes the RNG test fail. The suite catches both.

## 2. Browser walkthrough (`node tools/preview.js [outDir]`)
Renders the real HTML pages in headless Chromium, bridged to the in-memory backend. It registers on
a phone-size screen, triggers validation errors and a duplicate, signs into the dashboard (wrong
passcode first), adds a prize, draws twice, claims by ticket-code search, and opens settings,
duplicates, the phone layout and the TV board. It fails on any browser console error, any
horizontal scrolling on phones, or personal data on the TV. Screenshots go to `outDir`.

## 3. Event-day rehearsal (real deployment, ~15 min, 2 people)
| # | Step | Expected |
|---|---|---|
| 1 | Scan the printed QR on iPhone and Android | Registration page opens, no login needed |
| 2 | Register phone A | Confirmation with 5 ticket codes |
| 3 | Tap Enter twice quickly on phone B | One entry, confirmation screen, no error |
| 4 | Register again on phone A with the same email | "Already registered" message |
| 5 | Register with A's phone number but a new email | "Already registered" |
| 6 | Tablet: sign in with the wrong passcode, then the right one | Error, then dashboard |
| 7 | Add a prize (qty 2) → Draw | Winner shown; email arrives within ~1 min; TV updates within 10 s |
| 8 | Draw again on two devices at the same moment | Two different winners, inventory 0, a third draw is refused |
| 8b | Leave phone A's confirmation screen open, then draw until A wins | Phone A turns gold with "YOU WON" within ~20 s (vibrates on Android) |
| 8c | Close the browser on phone A, then rescan the QR | Goes straight to A's tickets and win, not the form |
| 8d | Dashboard → TV: tap each screen, then type a message | TV switches within ~5 s; a new draw takes over the TV for 10 s whatever it shows |
| 8e | Scan the QR **on the TV** from the far end of the bar | Opens registration |
| 9 | Search the winner by ticket code → Claim → Claim again | Second claim refused |
| 10 | Settings: claim window 1 min → draw → wait | Status becomes Expired → Redraw picks someone else |
| 11 | Turn Wi-Fi off on the tablet → Draw | Friendly connection error; Winners tab shows the truth after reconnect |
| 12 | Settings: close registration → scan QR | "Registration is closed" |
| 13 | Raffle → Start new event | Rehearsal archived; dashboard shows 0 guests; QR still works |

## 4. Live concurrency (optional, on a test copy)
`npm run loadtest -- "<test URL>" 20`. Pass criteria are in `tools/loadtest.js`. Then check the Tickets
tab: 5 × successes rows and no duplicate Ticket IDs (Data → Data cleanup → Remove duplicates → 0 found).
