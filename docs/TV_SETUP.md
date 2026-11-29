# Bar TV setup (laptop + wireless HDMI)

The TV is a **second monitor** for the laptop. The laptop screen keeps the staff dashboard, and the TV
shows the board full-screen. Switch what the TV shows from the dashboard's **📺 TV** tab.

## TV screens
| Screen | Shows | When to use |
|---|---|---|
| 🏆 Winners | Latest winner, live claim countdowns, recent winners, QR code to enter | Default, during drawings |
| 📱 Scan to enter | Giant QR code | Before kickoff, slow stretches |
| 🎁 Prizes | Each prize, its sponsor and how many are left | Build excitement, credit sponsors |
| Message | Your text, e.g. "Halftime drawing at 8:15!" | Announcements without a microphone |
| 🔄 Rotate | Cycles Winners → Scan to enter → Prizes every 15 s | Set and forget |

A **new winner always takes over the TV for 10 seconds** (gold screen, name, prize, ticket code, claim
deadline), whatever screen is showing. The TV only ever shows first name + last initial.

## One-time laptop setup
1. **Display mode: Extend, not Mirror** (Windows: `Win+P` → Extend; Mac: System Settings → Displays →
   uncheck Mirror). Mirroring would put the staff dashboard, with guests' phone numbers and emails, on
   the TV.
2. **Never sleep while plugged in.** Windows: Settings → System → Power → Screen and sleep → *Never*.
   Mac: System Settings → Lock Screen / Battery → turn display off *Never* when on power adapter.
   Turn off the screen saver. Keep the charger plugged in all game.
3. **Turn on Do Not Disturb / Focus** so personal messages and pop-ups never appear on the bar TV.
4. Use **Chrome or Edge**. A separate browser profile for the bar keeps bookmarks and tabs clean.
5. Save **`tv/tv.html`** from this repo to the laptop's desktop (download it from GitHub).

## Starting the board (each event)
1. Connect the wireless HDMI and confirm the TV shows your desktop extended.
2. Double-click **tv.html**. The first time, paste the **TV winner display** link
   (Google Sheet → Raffle → Show links). It remembers it.
3. Click **Start TV**. In Chrome or Edge, allow "manage windows" if asked, then press **F**. The board
   goes full screen **on the TV**, with no Google banner and no mouse pointer.
4. Open the **staff dashboard** on the laptop screen as usual.

*No tv.html handy?* Dashboard → 📺 TV → **Open TV window**, drag it onto the TV and press **F11** (Windows)
or **Ctrl+Cmd+F** (Mac). This works the same, but shows Google's gray banner at the top.

## TV settings
- Turn off the TV's **auto power-off / sleep timer / eco mode**, or it may switch off mid-game.
- Set picture size to **Screen Fit / Just Scan / 1:1 pixel** so the edges aren't cropped. (The board
  leaves generous margins either way.)
- Brightness up; turn off the TV's own **motion smoothing** for crisp text.

## Wireless HDMI tips
- **Line of sight** between transmitter and receiver works best. Test from the actual spot, during a
  busy night: bodies absorb signal.
- Many kits use **5 GHz, like Wi-Fi**. Keep the transmitter a few feet from the bar's router.
- If the picture drops, the board itself keeps running. Once the link returns, it's showing current data.
- **Backup:** a long HDMI cable in the drawer.

## Network
The laptop just needs internet (same network as everything else is fine). If the bar Wi-Fi gets
congested, use Ethernet if there's a port, or your phone's hotspot. If the board can't reach Google for
45 seconds it shows **"Reconnecting…"**, and it reloads itself after 5 minutes offline.

## Event-day checklist
- [ ] Laptop charging, sleep off, Do Not Disturb on, display set to Extend
- [ ] tv.html started, board full-screen on the TV, dashboard on the laptop
- [ ] Scan the QR code on the TV from the far end of the bar with an iPhone and an Android phone
- [ ] Dashboard → TV → try each screen, then leave it on **Rotate** or **Scan to enter** until the first drawing
