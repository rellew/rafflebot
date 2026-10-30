/**
 * Draws.gs — winner selection, claiming, forfeits, expiry and redraws.
 *
 * Every state change happens inside withLock_, so two staff members tapping
 * "Draw" at the same moment can never pick the same ticket, and a prize can
 * never be claimed twice.
 */

/** Persists Expired status for draws whose claim deadline has passed. Call inside the lock. */
function expireOverdue_(nowMs) {
  var draws = readTable_('Draws');
  var expired = 0;
  for (var i = 0; i < draws.length; i++) {
    var d = draws[i];
    if (d.Status === DRAW_STATUS.AWAITING && effectiveDrawStatus(d, nowMs) === DRAW_STATUS.EXPIRED) {
      updateRow_('Draws', d, { Status: DRAW_STATUS.EXPIRED, ResolvedAt: new Date(toMs(d.ClaimDeadline)), ResolvedBy: 'system' });
      expired++;
    }
  }
  return expired;
}

/**
 * Picks a winner. Must be called inside the lock.
 * @param {{prizeId?:string, customPrize?:string, round?:string}} opts
 * @return {Object} the new draw row
 */
function drawLocked_(opts, actor, redrawOf) {
  var settings = getSettings_();
  var now = new Date();
  var nowMs = now.getTime();
  expireOverdue_(nowMs);

  var draws = readTable_('Draws');
  var prizeId = '', prizeName = '';
  if (opts.prizeId) {
    var prize = indexBy_(readTable_('Prizes'), 'PrizeId')[opts.prizeId];
    if (!prize) throw userError_('That prize no longer exists. Refresh and try again.');
    if (!isTruthy(prize.Active) && !redrawOf) throw userError_(prize.Name + ' is not active.');
    if (prizeRemaining(prize, draws, nowMs) < 1) throw userError_('No ' + prize.Name + ' left in inventory.');
    prizeId = prize.PrizeId;
    prizeName = prize.Name;
  } else {
    prizeName = String(opts.customPrize || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!prizeName) throw userError_('Choose a prize or type a prize description.');
  }

  var guestsById = indexBy_(readTable_('Guests'), 'GuestId');
  var tickets = readTable_('Tickets');
  var eligible = eligibleTickets(tickets, guestsById, draws, settings.winMode);
  if (!eligible.length) throw userError_('No eligible tickets left to draw.');

  var ticket = eligible[randomIntBelow(eligible.length, randomHex_)];
  var guest = guestsById[ticket.GuestId];
  var drawIds = indexBy_(draws, 'DrawId');
  var drawId = uniqueCode('D', drawIds, randomHex_);
  var deadline = settings.claimMinutes > 0 ? new Date(nowMs + settings.claimMinutes * 60000) : '';

  updateRow_('Tickets', ticket, { Status: TICKET_STATUS.WON, DrawId: drawId });
  var draw = {
    DrawId: drawId, DrawnAt: now, Round: String(opts.round || '').slice(0, 40),
    PrizeId: prizeId, PrizeName: prizeName, TicketId: ticket.TicketId, GuestId: guest.GuestId,
    WinnerName: guest.FirstName + ' ' + guest.LastName, WinMode: settings.winMode,
    EligibleTickets: eligible.length, Status: DRAW_STATUS.AWAITING, ClaimDeadline: deadline,
    ResolvedAt: '', ResolvedBy: '', LateClaim: '', RedrawOf: redrawOf || '', RedrawnAs: '', DrawnBy: actor
  };
  appendRows_('Draws', [draw]);
  audit_(actor, redrawOf ? 'redraw' : 'draw', {
    drawId: drawId, ticketId: ticket.TicketId, prize: prizeName, eligible: eligible.length, redrawOf: redrawOf || ''
  });
  return draw;
}

function findDraw_(drawId) {
  var d = indexBy_(readTable_('Draws'), 'DrawId')[drawId];
  if (!d) throw userError_('Winner record not found. Refresh and try again.');
  return d;
}

/**
 * Marks a prize claimed.
 * @param {boolean} allowLate staff confirmed claiming after the deadline
 */
function claimLocked_(drawId, actor, allowLate) {
  var nowMs = Date.now();
  var d = findDraw_(drawId);
  var status = effectiveDrawStatus(d, nowMs);
  if (status === DRAW_STATUS.CLAIMED) {
    throw userError_('Already claimed at ' + formatTime_(d.ResolvedAt) + ' (by ' + (d.ResolvedBy || 'staff') + ').');
  }
  if (status === DRAW_STATUS.FORFEITED) throw userError_('This prize was forfeited and cannot be claimed.');
  var late = false;
  if (status === DRAW_STATUS.EXPIRED) {
    if (d.RedrawnAs) throw userError_('The claim window passed and this prize was already redrawn.');
    if (!allowLate) return { needsLateConfirm: true, deadline: formatTime_(d.ClaimDeadline) };
    if (d.PrizeId) {
      var prize = indexBy_(readTable_('Prizes'), 'PrizeId')[d.PrizeId];
      if (prize && prizeRemaining(prize, readTable_('Draws'), nowMs) < 1) {
        throw userError_('The claim window passed and no ' + prize.Name + ' is left in inventory.');
      }
    }
    late = true;
  }
  updateRow_('Draws', d, {
    Status: DRAW_STATUS.CLAIMED, ResolvedAt: new Date(nowMs), ResolvedBy: actor, LateClaim: late ? 'Yes' : ''
  });
  audit_(actor, 'claim', { drawId: drawId, late: late });
  return { ok: true, draw: drawView_(d, nowMs) };
}

function forfeitLocked_(drawId, actor) {
  var nowMs = Date.now();
  var d = findDraw_(drawId);
  var status = effectiveDrawStatus(d, nowMs);
  if (status !== DRAW_STATUS.AWAITING && status !== DRAW_STATUS.EXPIRED) {
    throw userError_('Only unclaimed prizes can be forfeited (this one is ' + status + ').');
  }
  updateRow_('Draws', d, { Status: DRAW_STATUS.FORFEITED, ResolvedAt: new Date(nowMs), ResolvedBy: actor });
  audit_(actor, 'forfeit', { drawId: drawId });
  return { ok: true, draw: drawView_(d, nowMs) };
}

/**
 * Draws a new winner for an expired/forfeited prize. The original winning
 * ticket stays used; it is never returned to the pool.
 */
function redrawLocked_(drawId, actor) {
  var nowMs = Date.now();
  expireOverdue_(nowMs);
  var d = findDraw_(drawId);
  var status = effectiveDrawStatus(d, nowMs);
  if (status !== DRAW_STATUS.EXPIRED && status !== DRAW_STATUS.FORFEITED) {
    throw userError_('Only expired or forfeited prizes can be redrawn.');
  }
  if (d.RedrawnAs) throw userError_('Already redrawn (' + d.RedrawnAs + ').');
  var draw = drawLocked_({ prizeId: d.PrizeId, customPrize: d.PrizeName, round: d.Round }, actor, d.DrawId);
  updateRow_('Draws', findDraw_(drawId), { RedrawnAs: draw.DrawId });
  return draw;
}

/** Client-safe view of a draw row (no Date objects; google.script.run can't return them). */
function drawView_(d, nowMs) {
  return {
    drawId: d.DrawId,
    drawnAt: toMs(d.DrawnAt),
    round: d.Round,
    prize: d.PrizeName,
    ticketId: d.TicketId,
    guestId: d.GuestId,
    winnerName: d.WinnerName,
    status: effectiveDrawStatus(d, nowMs),
    claimDeadline: toMs(d.ClaimDeadline),
    resolvedAt: toMs(d.ResolvedAt),
    resolvedBy: d.ResolvedBy,
    lateClaim: d.LateClaim === 'Yes',
    redrawOf: d.RedrawOf,
    redrawnAs: d.RedrawnAs,
    drawnBy: d.DrawnBy,
    eligible: Number(d.EligibleTickets) || 0
  };
}

function userError_(msg) {
  var e = new Error(msg);
  e.user = true;
  return e;
}

function formatTime_(v) {
  var ms = toMs(v);
  if (!ms) return '';
  return Utilities.formatDate(new Date(ms), Session.getScriptTimeZone(), 'h:mm a');
}
