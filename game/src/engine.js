// BotArena engine — deterministic sealed-bid delivery duels.
// Pure logic, no DOM, no network. Loaded by index.html as a classic
// script (window.BotArena) and by the Node tests via module.exports.
(function (root) {
  'use strict';

  var ORDERS_PER_LEG = 30;
  var START_CAPACITY = 24;
  var COST_PER_UNIT = 3;

  // --- deterministic randomness -------------------------------------------
  // A seed may be a number or any string; it is folded to a uint32, then
  // mulberry32 produces the order sequence. Same seed => same orders,
  // on every machine, forever. Math.random is never used anywhere.
  function hashSeed(seed) {
    var s = String(seed);
    var h = 2166136261 >>> 0;
    for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // 30 orders: size 1..5 capacity units, price ceiling 8..28 points.
  // The ceiling is lifted just enough that a profitable bid always
  // exists (ceiling > cost), so passing is a choice, never forced
  // by an impossible order.
  function makeOrders(seed) {
    var rnd = mulberry32(hashSeed(seed));
    var orders = [];
    for (var i = 0; i < ORDERS_PER_LEG; i++) {
      var size = 1 + Math.floor(rnd() * 5);
      // Ceiling 8..28, scaled with size: a 1-unit order never pays
      // 28, a 5-unit order is where the big ceilings live. The
      // margin pool above cost grows with size, so profit-per-unit
      // stays a real decision instead of a lottery on small orders.
      var marginPool = 3 + Math.floor(rnd() * (3 + size * 1.6));
      var ceiling = Math.min(28, Math.max(8, size * COST_PER_UNIT + marginPool));
      orders.push({ n: i + 1, size: size, ceiling: ceiling, cost: size * COST_PER_UNIT });
    }
    return orders;
  }

  // --- the bot interface ----------------------------------------------------
  // A bot is a function(state) -> integer bid | null (pass).
  // state = { seed, leg, index, ordersLeft, size, ceiling, cost,
  //           costPerUnit, capacity, seat }
  // It sees the order and its OWN remaining capacity, exactly as the
  // brief specifies. It must be deterministic: derive any randomness
  // from state.seed + state.index (see Zufall-fix).

  function clampBid(state, bid) {
    if (bid === null || bid === undefined) return null;
    bid = Math.round(bid);
    if (bid <= state.cost) bid = state.cost + 1;
    if (bid > state.ceiling) bid = state.ceiling;
    if (bid <= state.cost || state.capacity < state.size) return null;
    return bid;
  }

  // Sprint: bids the floor to win volume. Profit is thin but it
  // almost never leaves an order on the table while capacity lasts.
  function sprint(state) {
    var headroom = state.ceiling - state.cost;
    if (headroom / state.size < 1.6 && state.ordersLeft > 6) return null;
    return clampBid(state, state.cost + Math.max(1, Math.ceil(headroom * 0.45)));
  }

  // Marge: bids for margin. Only plays when the ceiling leaves real
  // profit, then bids just under the ceiling and accepts losing
  // cheap orders to volume bots.
  function marge(state) {
    var headroom = state.ceiling - state.cost;
    if (headroom < 6) return null;
    return clampBid(state, state.ceiling - 2);
  }

  // Taktik: adapts to remaining capacity and orders left. When
  // capacity is plentiful relative to the orders remaining it bids
  // low to spend it; when capacity is scarce it protects it for
  // high profit-per-unit orders and bids with margin.
  function makeTaktik(aggression) {
    return function taktik(state) {
      var density = (state.ceiling - state.cost) / state.size; // profit/unit at ceiling
      var pressure = state.capacity / Math.max(1, state.ordersLeft); // cap per order left
      // Late game with capacity to burn: take almost anything.
      if (state.ordersLeft <= 4 && state.capacity >= state.size) {
        return clampBid(state, state.cost + 1);
      }
      // Scarce capacity: only dense orders, bid mid-margin.
      if (pressure < 0.55) {
        if (density < 2.2) return null;
        return clampBid(state, state.cost + Math.ceil((state.ceiling - state.cost) * 0.55));
      }
      // Comfortable: value-priced bid, keener when density is high.
      var frac = density >= 3 ? 0.18 : density >= 2 ? 0.34 : 0.52;
      frac *= aggression;
      return clampBid(state, state.cost + Math.max(1, Math.ceil((state.ceiling - state.cost) * frac)));
    };
  }

  // Zufall-fix: seeded pseudo-random. The stream is derived from
  // seed + leg + index + seat, so a replay reproduces every bid.
  function zufall(state) {
    var rnd = mulberry32(hashSeed(state.seed + ':' + state.leg + ':' + state.index + ':' + state.seat));
    if (rnd() < 0.18) return null;
    var span = state.ceiling - state.cost;
    return clampBid(state, state.cost + 1 + Math.floor(rnd() * span));
  }

  // Wache: the guard. Only the fattest orders, bid near the ceiling.
  function wache(state) {
    var density = (state.ceiling - state.cost) / state.size;
    if (density < 2.6) return null;
    return clampBid(state, state.ceiling - 3);
  }

  // Kurier: balanced courier. Mid bids, skips only the thinnest.
  function kurier(state) {
    var headroom = state.ceiling - state.cost;
    if (headroom / state.size < 1.4 && state.ordersLeft > 5) return null;
    var late = state.ordersLeft <= 6 && state.capacity > 8;
    return clampBid(state, state.cost + Math.max(1, Math.ceil(headroom * (late ? 0.25 : 0.45))));
  }

  // Orakel: shadow-price optimizer. It prices its own capacity: the
  // scarcer capacity is versus orders left, the more profit per unit
  // an order must offer, and the higher it bids to protect the win.
  // In the endgame the shadow price collapses — leftover capacity is
  // worthless, so it takes almost anything.
  function orakel(state) {
    if (state.capacity < state.size) return null;
    var density = (state.ceiling - state.cost) / state.size;
    var pressure = state.capacity / Math.max(1, state.ordersLeft);
    var lambda = 1.1 + 2.0 * Math.max(0, 1 - pressure * 2.2);
    if (state.ordersLeft <= 3) lambda *= 0.3;
    if (density < lambda * 1.3) return null;
    var bid = state.cost + Math.max(1, Math.ceil(state.size * lambda));
    return clampBid(state, Math.min(bid, state.ceiling - 1));
  }

  var BOTS = [
    { id: 'sprint', name: 'Sprint', tag: 'bids low, wins volume', color: '#e4572e', fn: sprint },
    { id: 'marge', name: 'Marge', tag: 'bids for margin', color: '#7b2d8b', fn: marge },
    { id: 'taktik', name: 'Taktik', tag: 'adapts to capacity & orders left', color: '#0e7c7b', fn: makeTaktik(1) },
    { id: 'zufall', name: 'Zufall-fix', tag: 'seeded pseudo-random', color: '#b8860b', fn: zufall },
    { id: 'wache', name: 'Wache', tag: 'only the fattest orders', color: '#2456a6', fn: wache },
    { id: 'kurier', name: 'Kurier', tag: 'balanced mid bids', color: '#c2185b', fn: kurier },
    { id: 'orakel', name: 'Orakel', tag: 'shadow-price optimizer', color: '#1b7a43', fn: orakel }
  ];

  // Named versions for the comparison screen: same family, tuned
  // parameters, so X vs Y on identical seeds shows what a change did.
  var VERSIONS = [
    { id: 'taktik-v1', name: 'Taktik v1 · keen (bids low)', fn: makeTaktik(0.7) },
    { id: 'taktik-v2', name: 'Taktik v2 · patient (bids for margin)', fn: makeTaktik(1.35) },
    { id: 'sprint-v1', name: 'Sprint v1 · volume', fn: sprint },
    { id: 'sprint-v2', name: 'Sprint v2 · pickier, pricier', fn: function (s) {
        var h = s.ceiling - s.cost;
        if (h / s.size < 1.8 && s.ordersLeft > 6) return null;
        return clampBid(s, s.cost + Math.max(1, Math.ceil(h * 0.55)));
      } },
    { id: 'marge-v1', name: 'Marge v1 · ceiling-2', fn: marge },
    { id: 'marge-v2', name: 'Marge v2 · ceiling-1, plays thinner', fn: function (s) {
        if (s.ceiling - s.cost < 5) return null;
        return clampBid(s, s.ceiling - 1);
      } },
    { id: 'kurier-v1', name: 'Kurier v1 · balanced', fn: kurier },
    { id: 'kurier-v2', name: 'Kurier v2 · patient', fn: function (s) {
        var h = s.ceiling - s.cost;
        if (h / s.size < 1.7 && s.ordersLeft > 5) return null;
        return clampBid(s, s.cost + Math.max(1, Math.ceil(h * 0.55)));
      } }
  ];

  function botById(id) {
    for (var i = 0; i < BOTS.length; i++) if (BOTS[i].id === id) return BOTS[i];
    return null;
  }
  function versionById(id) {
    for (var i = 0; i < VERSIONS.length; i++) if (VERSIONS[i].id === id) return VERSIONS[i];
    return null;
  }

  // --- one leg --------------------------------------------------------------
  // seat0 / seat1 are {id, name, fn}. Seat 0 wins ties (fixed seat
  // priority). Every bid is validated here, never trusted: integer,
  // above cost, at or under the ceiling, capacity enough.
  function validateBid(raw, order, capacity) {
    if (raw === null || raw === undefined) return { bid: null, note: 'pass' };
    if (typeof raw !== 'number' || !isFinite(raw) || Math.round(raw) !== raw) {
      return { bid: null, note: 'invalid bid (not an integer) — treated as pass' };
    }
    if (capacity < order.size) return { bid: null, note: 'not enough capacity — treated as pass' };
    if (raw <= order.cost) return { bid: null, note: 'bid not above cost ' + order.cost + ' — treated as pass' };
    if (raw > order.ceiling) return { bid: null, note: 'bid above ceiling ' + order.ceiling + ' — treated as pass' };
    return { bid: raw, note: 'valid' };
  }

  function playLeg(seed, legNo, seat0, seat1, orders) {
    var seats = [seat0, seat1];
    var capacity = [START_CAPACITY, START_CAPACITY];
    var score = [0, 0];
    var rows = [];
    for (var i = 0; i < orders.length; i++) {
      var order = orders[i];
      var checked = seats.map(function (bot, seat) {
        var state = {
          seed: seed, leg: legNo, index: i, ordersLeft: orders.length - i,
          size: order.size, ceiling: order.ceiling, cost: order.cost,
          costPerUnit: COST_PER_UNIT, capacity: capacity[seat], seat: seat
        };
        var raw;
        try { raw = bot.fn(state); } catch (e) { raw = null; }
        return validateBid(raw, order, capacity[seat]);
      });
      var bids = [checked[0].bid, checked[1].bid];
      var winner = null, why;
      if (bids[0] === null && bids[1] === null) {
        why = 'Both passed — order unfilled, nobody spends capacity.';
      } else if (bids[1] === null || (bids[0] !== null && bids[0] < bids[1])) {
        winner = 0;
        why = bids[1] === null
          ? seat0.name + ' was the only valid bid.'
          : seat0.name + ' bid lower (' + bids[0] + ' < ' + bids[1] + ').';
      } else if (bids[0] === null || bids[1] < bids[0]) {
        winner = 1;
        why = bids[0] === null
          ? seat1.name + ' was the only valid bid.'
          : seat1.name + ' bid lower (' + bids[1] + ' < ' + bids[0] + ').';
      } else {
        winner = 0; // equal bids: fixed seat priority
        why = 'Equal bids at ' + bids[0] + ' — seat priority gives it to seat 1 (' + seat0.name + ').';
      }
      var profit = 0;
      if (winner !== null) {
        profit = bids[winner] - order.cost;
        capacity[winner] -= order.size;
        score[winner] += profit;
      }
      rows.push({
        leg: legNo, n: order.n, size: order.size, ceiling: order.ceiling, cost: order.cost,
        bids: bids, notes: [checked[0].note, checked[1].note],
        winnerSeat: winner, winnerId: winner === null ? null : seats[winner].id,
        profit: profit, why: why,
        capacityAfter: [capacity[0], capacity[1]],
        scoreAfter: [score[0], score[1]]
      });
    }
    return { leg: legNo, seatIds: [seat0.id, seat1.id], rows: rows, score: score, capacityLeft: capacity };
  }

  // --- a full duel ------------------------------------------------------------
  // The same 30-order sequence is played twice with the seats
  // swapped, so seat priority cannot decide the duel. Higher total
  // wins; equal totals draw.
  function playDuel(seed, botA, botB) {
    var orders = makeOrders(seed);
    var leg1 = playLeg(seed, 1, botA, botB, orders);
    var leg2 = playLeg(seed, 2, botB, botA, orders);
    // Totals from botA's and botB's point of view, across both legs.
    var totalA = leg1.score[0] + leg2.score[1];
    var totalB = leg1.score[1] + leg2.score[0];
    var log = {
      format: 'botarena-duel/1', seed: String(seed),
      botA: botA.id, botB: botB.id, botAName: botA.name, botBName: botB.name,
      orders: orders, legs: [leg1, leg2],
      totals: { a: totalA, b: totalB },
      result: totalA > totalB ? 'a' : totalB > totalA ? 'b' : 'draw'
    };
    log.hash = logHash(log);
    return log;
  }

  // Short, stable hash of the duel log (canonical JSON, FNV-1a 64-bit
  // folded to 12 hex chars). Shown on Arena and Replay so two runs
  // can be compared at a glance.
  function canonical(value) {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    return '{' + Object.keys(value).sort().map(function (k) {
      return JSON.stringify(k) + ':' + canonical(value[k]);
    }).join(',') + '}';
  }

  function logHash(log) {
    var copy = {};
    Object.keys(log).forEach(function (k) { if (k !== 'hash') copy[k] = log[k]; });
    var s = canonical(copy);
    var h1 = 0xcbf29ce4, h2 = 0x84222325;
    for (var i = 0; i < s.length; i++) {
      h1 ^= s.charCodeAt(i); h1 = Math.imul(h1, 0x01000193);
      h2 ^= s.charCodeAt(i) + i; h2 = Math.imul(h2, 0x01000193);
    }
    function hex(h) { return ('0000000' + (h >>> 0).toString(16)).slice(-8); }
    return (hex(h1) + hex(h2)).slice(0, 12);
  }

  // Flatten a duel into 60 steps (leg 1 orders, then leg 2), each
  // step carrying running totals from botA/botB's point of view.
  function stepsOf(log) {
    var steps = [], runA = 0, runB = 0;
    log.legs.forEach(function (leg) {
      leg.rows.forEach(function (row) {
        // Bot A holds seat 0 in leg 1 and seat 1 in leg 2 (seats swap).
        // Attribute by seat, not bot id, so a mirror duel (same bot on
        // both sides) still scores each side correctly.
        var aSeat = leg.leg === 1 ? 0 : 1;
        if (row.winnerSeat === aSeat) runA += row.profit;
        if (row.winnerSeat === 1 - aSeat) runB += row.profit;
        steps.push({
          leg: leg.leg, n: row.n, size: row.size, ceiling: row.ceiling, cost: row.cost,
          bidA: row.bids[aSeat], bidB: row.bids[1 - aSeat],
          noteA: row.notes[aSeat], noteB: row.notes[1 - aSeat],
          winner: row.winnerSeat === null ? null : row.winnerSeat === aSeat ? 'a' : 'b',
          profit: row.profit, why: row.why,
          capA: row.capacityAfter[aSeat], capB: row.capacityAfter[1 - aSeat],
          scoreA: runA, scoreB: runB
        });
      });
    });
    return steps;
  }

  function duelStats(log) {
    var steps = stepsOf(log);
    function side(key) {
      var won = steps.filter(function (s) { return s.winner === key; });
      var capSpent = won.reduce(function (t, s) { return t + s.size; }, 0);
      var profit = won.reduce(function (t, s) { return t + s.profit; }, 0);
      return {
        ordersWon: won.length, capacitySpent: capSpent, profit: profit,
        profitPerUnit: capSpent ? Math.round((profit / capSpent) * 100) / 100 : 0,
        passes: steps.filter(function (s) { return (key === 'a' ? s.bidA : s.bidB) === null; }).length
      };
    }
    return { a: side('a'), b: side('b'), unfilled: steps.filter(function (s) { return !s.winner; }).length };
  }

  // --- leaderboard ------------------------------------------------------------
  // Round-robin of all built-in bots: every pair, several seeds.
  // Each duel already swaps seats for leg 2. 3 league points per
  // win, 1 per draw; average score is the mean duel total.
  var LEAGUE_SEEDS = ['11', '22', '33', '44'];
  function leaderboard(bots) {
    bots = bots || BOTS;
    var table = {};
    bots.forEach(function (b) {
      table[b.id] = { id: b.id, name: b.name, color: b.color, played: 0, wins: 0, draws: 0,
        losses: 0, points: 0, scoreSum: 0, marginSum: 0, ordersWon: 0 };
    });
    for (var i = 0; i < bots.length; i++) {
      for (var j = i + 1; j < bots.length; j++) {
        LEAGUE_SEEDS.forEach(function (seed) {
          var log = playDuel(seed, bots[i], bots[j]);
          var A = table[bots[i].id], B = table[bots[j].id];
          A.played++; B.played++;
          A.scoreSum += log.totals.a; B.scoreSum += log.totals.b;
          A.marginSum += log.totals.a - log.totals.b;
          B.marginSum += log.totals.b - log.totals.a;
          var st = duelStats(log);
          A.ordersWon += st.a.ordersWon; B.ordersWon += st.b.ordersWon;
          if (log.result === 'a') { A.wins++; B.losses++; A.points += 3; }
          else if (log.result === 'b') { B.wins++; A.losses++; B.points += 3; }
          else { A.draws++; B.draws++; A.points += 1; B.points += 1; }
        });
      }
    }
    return Object.keys(table).map(function (k) {
      var r = table[k];
      r.avgScore = Math.round((r.scoreSum / r.played) * 10) / 10;
      r.avgMargin = Math.round((r.marginSum / r.played) * 10) / 10;
      return r;
    }).sort(function (x, y) {
      return y.points - x.points || y.avgMargin - x.avgMargin || y.avgScore - x.avgScore;
    });
  }

  // --- version comparison -------------------------------------------------------
  // X and Y face the same three opponents on the same seeds. The
  // report carries per-opponent totals, the overall delta, and every
  // order whose outcome changed between the two versions.
  var COMPARE_SEEDS = ['101', '202', '303'];
  function compareVersions(versionX, versionY, opponents, seeds) {
    seeds = seeds || COMPARE_SEEDS;
    var rows = [], changed = [];
    var totalX = 0, totalY = 0, winsX = 0, winsY = 0;
    opponents.forEach(function (opp) {
      var row = { opponent: opp.name, opponentId: opp.id, xScore: 0, yScore: 0,
        xOppScore: 0, yOppScore: 0, xWins: 0, yWins: 0, drawsX: 0, drawsY: 0 };
      seeds.forEach(function (seed) {
        var logX = playDuel(seed, versionX, opp);
        var logY = playDuel(seed, versionY, opp);
        row.xScore += logX.totals.a; row.yScore += logY.totals.a;
        row.xOppScore += logX.totals.b; row.yOppScore += logY.totals.b;
        if (logX.result === 'a') { row.xWins++; winsX++; } else if (logX.result === 'draw') row.drawsX++;
        if (logY.result === 'a') { row.yWins++; winsY++; } else if (logY.result === 'draw') row.drawsY++;
        var sx = stepsOf(logX), sy = stepsOf(logY);
        for (var k = 0; k < sx.length; k++) {
          var a = sx[k], b = sy[k];
          var aProfit = a.winner === 'a' ? a.profit : 0;
          var bProfit = b.winner === 'a' ? b.profit : 0;
          if (a.winner !== b.winner || aProfit !== bProfit) {
            changed.push({
              opponent: opp.name, seed: seed, leg: a.leg, n: a.n,
              size: a.size, ceiling: a.ceiling,
              xBid: a.bidA, yBid: b.bidA,
              xOutcome: a.winner === 'a' ? 'won +' + a.profit : a.winner === 'b' ? 'lost' : 'unfilled',
              yOutcome: b.winner === 'a' ? 'won +' + b.profit : b.winner === 'b' ? 'lost' : 'unfilled',
              delta: bProfit - aProfit
            });
          }
        }
      });
      row.delta = row.yScore - row.xScore;
      totalX += row.xScore; totalY += row.yScore;
      rows.push(row);
    });
    changed.sort(function (p, q) { return Math.abs(q.delta) - Math.abs(p.delta); });
    return { rows: rows, changed: changed, totalX: totalX, totalY: totalY,
      delta: totalY - totalX, winsX: winsX, winsY: winsY, seeds: seeds };
  }

  // Validate an imported duel log enough to replay it safely, and
  // re-check its hash. Returns {ok, log|error}.
  function parseLog(text) {
    var log;
    try { log = JSON.parse(text); } catch (e) { return { ok: false, error: 'Not valid JSON.' }; }
    if (!log || typeof log !== 'object' || log.format !== 'botarena-duel/1') {
      return { ok: false, error: 'Missing format "botarena-duel/1".' };
    }
    if (typeof log.seed !== 'string' || !log.botA || !log.botB) {
      return { ok: false, error: 'Log needs seed, botA and botB.' };
    }
    if (!Array.isArray(log.orders) || log.orders.length !== ORDERS_PER_LEG) {
      return { ok: false, error: 'Log needs exactly ' + ORDERS_PER_LEG + ' orders.' };
    }
    for (var o = 0; o < log.orders.length; o++) {
      var ord = log.orders[o];
      if (!ord || !(ord.size >= 1 && ord.size <= 5) || !(ord.ceiling >= 8 && ord.ceiling <= 28)
          || ord.cost !== ord.size * COST_PER_UNIT) {
        return { ok: false, error: 'Order ' + (o + 1) + ' breaks the rules (size 1-5, ceiling 8-28, cost 3/unit).' };
      }
    }
    if (!Array.isArray(log.legs) || log.legs.length !== 2) return { ok: false, error: 'A duel log needs exactly 2 legs.' };
    for (var i = 0; i < 2; i++) {
      if (!Array.isArray(log.legs[i].rows) || log.legs[i].rows.length !== ORDERS_PER_LEG) {
        return { ok: false, error: 'Leg ' + (i + 1) + ' must hold ' + ORDERS_PER_LEG + ' orders.' };
      }
      for (var r = 0; r < ORDERS_PER_LEG; r++) {
        var row = log.legs[i].rows[r];
        if (!row || !Array.isArray(row.bids) || row.bids.length !== 2
            || !Array.isArray(row.capacityAfter) || !Array.isArray(row.scoreAfter)) {
          return { ok: false, error: 'Leg ' + (i + 1) + ' order ' + (r + 1) + ' is malformed.' };
        }
      }
    }
    if (!log.totals || typeof log.totals.a !== 'number' || typeof log.totals.b !== 'number') {
      return { ok: false, error: 'Log needs numeric totals {a, b}.' };
    }
    if (log.hash && logHash(log) !== log.hash) {
      return { ok: false, error: 'Hash mismatch: log says ' + log.hash + ', recomputed ' + logHash(log) + '. The log was altered.' };
    }
    return { ok: true, log: log };
  }

  var api = {
    ORDERS_PER_LEG: ORDERS_PER_LEG, START_CAPACITY: START_CAPACITY, COST_PER_UNIT: COST_PER_UNIT,
    BOTS: BOTS, VERSIONS: VERSIONS, LEAGUE_SEEDS: LEAGUE_SEEDS, COMPARE_SEEDS: COMPARE_SEEDS,
    makeOrders: makeOrders, playDuel: playDuel, stepsOf: stepsOf, duelStats: duelStats,
    leaderboard: leaderboard, compareVersions: compareVersions,
    botById: botById, versionById: versionById, logHash: logHash, parseLog: parseLog,
    validateBid: validateBid, clampBid: clampBid, hashSeed: hashSeed
  };
  root.BotArena = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
