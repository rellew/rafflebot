/**
 * Admin.gs — the staff dashboard API. Every function requires a valid staff
 * session token (see Auth.gs) and returns {ok:true,...} or {ok:false,error}.
 */

function api_(token, fn) {
  try {
    var actor = requireStaff_(token);
    var out = fn(actor) || {};
    if (out.ok === undefined) out.ok = true;
    return out;
  } catch (e) {
    if (e.auth) return { ok: false, auth: true, error: 'Your session expired. Please sign in again.' };
    if (e.busy) return { ok: false, error: 'The system is busy for a moment. Please try again.' };
    if (e.user) return { ok: false, error: e.message };
    console.error(e && e.stack || e);
    return { ok: false, error: 'Unexpected error: ' + (e && e.message || e) };
  }
}

function adminDashboard(token) {
  return api_(token, function () { return dashboardData_(); });
}

function dashboardData_() {
  var settings = getSettings_();
  var nowMs = Date.now();
  var guests = readTable_('Guests');
  var tickets = readTable_('Tickets');
  var draws = readTable_('Draws');
  var prizes = readTable_('Prizes');
  var guestsById = indexBy_(guests, 'GuestId');

  var counts = {};
  counts[DRAW_STATUS.AWAITING] = 0; counts[DRAW_STATUS.CLAIMED] = 0;
  counts[DRAW_STATUS.EXPIRED] = 0; counts[DRAW_STATUS.FORFEITED] = 0;
  var views = draws.map(function (d) {
    var v = drawView_(d, nowMs);
    counts[v.status] = (counts[v.status] || 0) + 1;
    var g = guestsById[d.GuestId];
    v.flag = g && g.Notes ? g.Notes : '';
    v.needsRedraw = (v.status === DRAW_STATUS.EXPIRED || v.status === DRAW_STATUS.FORFEITED) && !v.redrawnAs;
    return v;
  }).reverse();

  var prizeViews = prizes.map(function (p) {
    return {
      prizeId: p.PrizeId, name: p.Name, description: p.Description, sponsor: p.Sponsor,
      quantity: Number(p.Quantity) || 0, active: isTruthy(p.Active),
      remaining: prizeRemaining(p, draws, nowMs),
      claimed: draws.filter(function (d) { return d.PrizeId === p.PrizeId && effectiveDrawStatus(d, nowMs) === DRAW_STATUS.CLAIMED; }).length
    };
  });

  return {
    settings: settings,
    stats: {
      guests: guests.length,
      tickets: tickets.length,
      eligible: eligibleTickets(tickets, guestsById, draws, settings.winMode).length,
      winners: draws.length,
      claimed: counts[DRAW_STATUS.CLAIMED],
      awaiting: counts[DRAW_STATUS.AWAITING],
      expired: counts[DRAW_STATUS.EXPIRED],
      forfeited: counts[DRAW_STATUS.FORFEITED],
      inventory: prizeViews.reduce(function (s, p) { return s + (p.active ? p.remaining : 0); }, 0)
    },
    draws: views,
    prizes: prizeViews,
    serverTime: nowMs
  };
}

/**
 * @param {{prizeId?:string, customPrize?:string, round?:string, requestId:string}} opts
 */
function adminDraw(token, opts) {
  return api_(token, function (actor) {
    opts = opts || {};
    var cache = CacheService.getScriptCache();
    var reqKey = /^[A-Za-z0-9-]{8,64}$/.test(opts.requestId || '') ? 'draw_' + opts.requestId : null;
    if (reqKey) {
      var prior = cache.get(reqKey);
      if (prior) return JSON.parse(prior); // double-tap / network retry: same winner, no second draw
    }
    var draw = withLock_(20000, function () { return drawLocked_(opts, actor, ''); });
    var out = { draw: drawView_(draw, Date.now()), notifications: notifyWinner_(draw.DrawId, actor) };
    out.ok = true;
    if (reqKey) cache.put(reqKey, JSON.stringify(out), 600);
    return out;
  });
}

function adminClaim(token, drawId, allowLate) {
  return api_(token, function (actor) {
    return withLock_(20000, function () { return claimLocked_(String(drawId), actor, !!allowLate); });
  });
}

function adminForfeit(token, drawId) {
  return api_(token, function (actor) {
    return withLock_(20000, function () { return forfeitLocked_(String(drawId), actor); });
  });
}

function adminRedraw(token, drawId, requestId) {
  return api_(token, function (actor) {
    var cache = CacheService.getScriptCache();
    var reqKey = /^[A-Za-z0-9-]{8,64}$/.test(requestId || '') ? 'redraw_' + requestId : null;
    if (reqKey && cache.get(reqKey)) return JSON.parse(cache.get(reqKey));
    var draw = withLock_(20000, function () { return redrawLocked_(String(drawId), actor); });
    var out = { ok: true, draw: drawView_(draw, Date.now()), notifications: notifyWinner_(draw.DrawId, actor) };
    if (reqKey) cache.put(reqKey, JSON.stringify(out), 600);
    return out;
  });
}

function adminResend(token, drawId) {
  return api_(token, function (actor) {
    return { notifications: notifyWinner_(String(drawId), actor) };
  });
}

/** Search guests by name, email, phone, guest ID or ticket code. */
function adminSearch(token, query) {
  return api_(token, function () {
    var q = searchKey(query);
    if (q.length < 2) return { results: [] };
    var nowMs = Date.now();
    var guests = readTable_('Guests');
    var tickets = readTable_('Tickets');
    var draws = readTable_('Draws');
    var ticketsByGuest = {}, drawsByGuest = {};
    tickets.forEach(function (t) { (ticketsByGuest[t.GuestId] = ticketsByGuest[t.GuestId] || []).push(t); });
    draws.forEach(function (d) { (drawsByGuest[d.GuestId] = drawsByGuest[d.GuestId] || []).push(d); });

    var hits = guests.filter(function (g) {
      var hay = [g.FirstName + g.LastName, g.LastName + g.FirstName, g.Email, g.Phone, formatPhone(g.Phone), g.GuestId]
        .map(searchKey);
      if (hay.some(function (h) { return h.indexOf(q) >= 0; })) return true;
      return (ticketsByGuest[g.GuestId] || []).some(function (t) { return searchKey(t.TicketId).indexOf(q) >= 0; });
    }).slice(0, 25);

    return {
      results: hits.map(function (g) {
        return {
          guestId: g.GuestId,
          name: g.FirstName + ' ' + g.LastName,
          email: g.Email,
          phone: formatPhone(g.Phone),
          status: g.Status,
          notes: g.Notes,
          registeredAt: toMs(g.RegisteredAt),
          tickets: (ticketsByGuest[g.GuestId] || []).map(function (t) { return { id: t.TicketId, status: t.Status }; }),
          draws: (drawsByGuest[g.GuestId] || []).map(function (d) { return drawView_(d, nowMs); })
        };
      })
    };
  });
}

function adminSetGuestStatus(token, guestId, status, note) {
  return api_(token, function (actor) {
    if (status !== GUEST_STATUS.ACTIVE && status !== GUEST_STATUS.DISQUALIFIED) throw userError_('Invalid status');
    return withLock_(20000, function () {
      var g = indexBy_(readTable_('Guests'), 'GuestId')[guestId];
      if (!g) throw userError_('Guest not found');
      var notes = String(note || '').trim().slice(0, 200);
      var patch = { Status: status };
      if (notes) patch.Notes = (g.Notes ? g.Notes + ' | ' : '') + notes;
      updateRow_('Guests', g, patch);
      audit_(actor, 'guest-status', { guestId: guestId, status: status, note: notes });
      return {};
    });
  });
}

/** Creates or updates a prize. */
function adminSavePrize(token, p) {
  return api_(token, function (actor) {
    p = p || {};
    var name = String(p.name || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!name) throw userError_('Prize name is required.');
    var qty = parseInt(p.quantity, 10);
    if (isNaN(qty) || qty < 0 || qty > 10000) throw userError_('Quantity must be a number from 0 to 10000.');
    return withLock_(20000, function () {
      var prizes = readTable_('Prizes');
      var now = new Date();
      var fields = {
        Name: name,
        Description: String(p.description || '').trim().slice(0, 200),
        Sponsor: String(p.sponsor || '').trim().slice(0, 80),
        Quantity: qty,
        Active: p.active === undefined ? true : !!p.active,
        UpdatedAt: now
      };
      if (p.prizeId) {
        var existing = indexBy_(prizes, 'PrizeId')[p.prizeId];
        if (!existing) throw userError_('Prize not found.');
        var awarded = Number(existing.Quantity || 0) - prizeRemaining(existing, readTable_('Draws'), Date.now());
        if (qty < awarded) throw userError_(awarded + ' of this prize are already awarded; quantity cannot be lower.');
        updateRow_('Prizes', existing, fields);
        audit_(actor, 'prize-update', { prizeId: p.prizeId, name: name, quantity: qty });
        return { prizeId: p.prizeId };
      }
      var ids = indexBy_(prizes, 'PrizeId');
      fields.PrizeId = uniqueCode('P', ids, randomHex_);
      fields.CreatedAt = now;
      appendRows_('Prizes', [fields]);
      audit_(actor, 'prize-create', { prizeId: fields.PrizeId, name: name, quantity: qty });
      return { prizeId: fields.PrizeId };
    });
  });
}

function adminDuplicates(token) {
  return api_(token, function () {
    return {
      duplicates: readTable_('Duplicates').slice(-200).reverse().map(function (d) {
        return {
          at: toMs(d.LoggedAt), reason: d.Reason, name: d.FirstName + ' ' + d.LastName,
          email: d.Email, phone: formatPhone(d.Phone), matched: d.MatchedGuestId
        };
      })
    };
  });
}

function adminNotifications(token, drawId) {
  return api_(token, function () {
    var rows = readTable_('Notifications');
    if (drawId) rows = rows.filter(function (n) { return n.DrawId === drawId; });
    return {
      notifications: rows.slice(-200).reverse().map(function (n) {
        return {
          drawId: n.DrawId, channel: n.Channel, recipient: n.Recipient, status: n.Status,
          detail: n.Detail, at: toMs(n.AttemptedAt), actor: n.Actor
        };
      })
    };
  });
}

function adminSaveSettings(token, patch) {
  return api_(token, function (actor) {
    var safe = {};
    for (var k in (patch || {})) if (SETTING_TYPES.hasOwnProperty(k)) safe[k] = patch[k];
    var before = getSettings_();
    var s;
    try {
      s = saveSettings_(safe);
    } catch (e) {
      throw userError_(e.message);
    }
    var changed = {};
    for (var key in safe) if (JSON.stringify(before[key]) !== JSON.stringify(s[key])) changed[key] = s[key];
    withLock_(10000, function () { audit_(actor, 'settings', changed); });
    return { settings: s };
  });
}

/** Switches what the bar TV shows. Separate from Settings so it's one tap. */
function adminSetTv(token, mode, message) {
  return api_(token, function (actor) {
    var patch = { tvMode: mode };
    if (message !== undefined && message !== null) patch.tvMessage = message;
    var s;
    try { s = saveSettings_(patch); } catch (e) { throw userError_(e.message); }
    withLock_(10000, function () { audit_(actor, 'tv', { mode: s.tvMode, message: s.tvMessage }); });
    return { tvMode: s.tvMode, tvMessage: s.tvMessage };
  });
}

/** URLs for the QR code / TV display. */
function adminLinks(token) {
  return api_(token, function () {
    var url = ScriptApp.getService().getUrl();
    return { registerUrl: url, displayUrl: url + '?view=display', adminUrl: url + '?view=staff' };
  });
}
