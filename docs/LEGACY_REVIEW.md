# Review of the February 2026 system

Reviewed from Google Drive: the form "Skye Bar Big Game Raffle", its response sheet, and the bound
script "Skye Super Bowl" (`Code.gs` + `Winner.gs`). Event data: ~114 form submissions on Feb 8,
~104 unique guests, 10 logged duplicates, **88 winners (62 claimed, 25 unclaimed, 1 blank)**, registrations peaking at ~9/minute.

| # | Issue in the old script | Evidence from Feb 8 | Fix in the new system |
|---|---|---|---|
| 1 | No `LockService`: simultaneous submissions both pass the duplicate check; two simultaneous draws can pick the same ticket | Two submissions arrived in the same second (18:49:57) | All read-check-write runs under one script lock; tested |
| 2 | `claimWinnerByTicketId` marks *any* ID as claimed (even non-winners), never checks "already claimed", and says "Claimed" even if the ID isn't found | 25 of 88 winners left at `FALSE`; one prize row with blank Claimed | Claim only valid draws; second claim refused with who and when; search by name, phone, email or code |
| 3 | Winner email sent inside the draw. If Gmail throws, staff see an error after the win is already recorded, and are likely to draw again. No notification log | No notification records exist | Notify after commit; every attempt logged; one-tap resend; quota checked |
| 4 | Duplicates checked by exact email only; phone not checked or normalized | One guest appears to have entered twice with different email and phone and won twice | Email dedupe key (`+tags`, Gmail dots), normalized phone check, same-name flag for staff review |
| 5 | Google Form always says "submitted", so duplicates are silent | One guest submitted 3 times | Custom page says "already registered" before anything is written |
| 6 | Marketing consent bundled into the required acknowledgement | Acknowledgement column text | Separate, optional, unticked email (and SMS) consent with timestamp and version |
| 7 | `Math.random()` selection | n/a | Unbiased rejection sampling over UUID randomness; pool size logged per draw |
| 8 | 36-char UUID ticket IDs pasted by hand | n/a | 8-character codes without look-alike letters (`K7QM-4XZ2`) |
| 9 | Prize names optional free text; no inventory | Prize column blank on almost every winner | Prize inventory with sponsor, remaining count, redraws reuse expired stock |
| 10 | No claim deadline, redraw or forfeit | n/a | Configurable claim window, Expired/Forfeited statuses, Redraw prize |
| 11 | Sheet menus require the owner's Google login on a laptop | n/a | Passcode-protected tablet/phone dashboard plus TV board |

The February spreadsheet is left untouched as the historical record. The new system runs in a new
spreadsheet.
