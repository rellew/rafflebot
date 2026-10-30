/**
 * Status.gs — the guest's "live ticket" view: their confirmation screen
 * polls getMyStatus() and lights up (and vibrates, where supported) when one
 * of their tickets wins. Silent: no sound or microphone involved.
 *
 * Access uses a signed per-guest token issued at registration, so nobody can
 * look up another guest's status by guessing IDs.
 */

var WINS_CACHE_KEY = 'winsmap';

function statusToken_(guestId) {
  var sig = Utilities.computeHmacSha256Signature('status:' + guestId, unsubscribeSecret_());
  return Utilities.base64EncodeWebSafe(sig).replace(/=+$/, '').slice(0, 32);
}

/**
 * Compact map of guestId -> draws, cached briefly so 100+ phones polling
 * doesn't mean 100+ spreadsheet reads. withLock_ clears it on every write.
 */
function winsMap_() {
  var cache = CacheService.getScriptCache();
  var raw = cache.get(WINS_CACHE_KEY);
  if (raw) return JSON.parse(raw);
  var map = {};
  readTable_('Draws').forEach(function (d) {
    (map[d.GuestId] = map[d.GuestId] || []).push({
      prize: d.PrizeName, ticket: d.TicketId, status: d.Status,
      deadline: toMs(d.ClaimDeadline), drawnAt: toMs(d.DrawnAt), redrawnAs: d.RedrawnAs ? 1 : 0
    });
  });
  try { cache.put(WINS_CACHE_KEY, JSON.stringify(map), 20); } catch (e) { /* too large to cache: fine */ }
  return map;
}

function invalidateWins_() {
  try { CacheService.getScriptCache().remove(WINS_CACHE_KEY); } catch (e) { /* ignore */ }
}

/**
 * Public (guest confirmation screen). includeTickets is used once when a
 * returning guest reopens the page; polling calls omit it to stay cheap.
 */
function getMyStatus(guestId, token, includeTickets) {
  guestId = String(guestId || '');
  if (!/^G-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(guestId) || !token ||
      !constantTimeEquals_(String(token), statusToken_(guestId))) {
    return { ok: false };
  }
  var settings = getSettings_();
  var nowMs = Date.now();
  var wins = (winsMap_()[guestId] || []).map(function (w) {
    var status = effectiveDrawStatus({ Status: w.status, ClaimDeadline: w.deadline }, nowMs);
    return { prize: w.prize, ticket: w.ticket, status: status, deadline: w.deadline, drawnAt: w.drawnAt, redrawn: !!w.redrawnAs };
  });
  var out = {
    ok: true,
    wins: wins,
    claimLocation: settings.claimLocation || 'the prize table',
    registrationOpen: settings.registrationOpen,
    serverTime: nowMs
  };
  if (includeTickets) {
    var g = indexBy_(readTable_('Guests'), 'GuestId')[guestId];
    if (!g) return { ok: false, unknown: true }; // e.g. saved from a previous, archived event
    out.firstName = g.FirstName;
    out.tickets = readTable_('Tickets').filter(function (t) { return t.GuestId === guestId; })
      .map(function (t) { return t.TicketId; });
  }
  return out;
}
