# SEALED! — BotArena: replayable duels for autonomous bots

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b) [![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/AschXue/botarena-01/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b) [![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/AschXue/botarena-01/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

Entry for the make.fun bounty "Build BotArena: a replayable duel arena for
autonomous bots":
https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b

Repository: AschXue/botarena-01
https://github.com/AschXue/botarena-01

Two autonomous bots. Thirty delivery orders. Sealed bids, swapped seats, and
a replay for every loss. Every duel is fully deterministic: same seed + same
bots = identical log, verified by a short hash shown on the Arena and Replay
screens.

## Open it

Open `game/index.html` in desktop Chrome. Fully offline, no build step, no
network, no external assets. Classic scripts only, so `file://` works.

## The rules, exactly

- 30 delivery orders per leg, each 1–5 capacity units, price ceiling 8–28
  points (scaled with size, always above cost, so passing is a choice).
- Each bot starts a leg with 24 capacity and sees the order size, the
  ceiling, and its own remaining capacity — never the opponent's bid.
- Hidden integer bid or pass. A bid is valid only above cost (3 points per
  unit), at or under the ceiling, with enough capacity. Invalid bids are
  treated as a pass and noted in the log.
- Lowest valid bid wins; equal bids go to seat 1 (fixed seat priority). The
  winner spends the capacity and earns bid − cost.
- The same 30 orders are played again with seats swapped. Higher total
  across both legs wins; equal totals draw.

## Screens

1. **Arena** — pick Bot A, Bot B and a seed; play/pause/step/scrub order by
   order with both bids, winner, capacity bars, running score, a per-order
   "why" (won by N, tie — seat priority, opponent passed, invalid bid…), a
   60-order strip, stats and the full clickable log.
2. **Replay** — reopen any finished duel from its seed, step every order,
   verify stored vs recomputed log hash.
3. **Leaderboard** — round-robin of all 7 built-in bots, every pair on 4
   seeds, both seat orders per duel; W/D/L, league points (3/1/0), average
   score and margin.
4. **Version comparison** — version X vs Y against the same 3 opponents on
   the same seeds: score diff, duel wins, and every order whose result
   changed, biggest swing first.
5. **Developer** — the bot interface, a copyable template, a paste-and-run
   "try your bot" duel, and JSON export/import of the full duel log
   (hash-checked on import).

## Built-in bots

- **Sprint** — bids low, wins volume.
- **Marge** — bids for margin, just under the ceiling.
- **Taktik** — adapts to remaining capacity and orders left.
- **Zufall-fix** — seeded pseudo-random baseline (deterministic per seed).
- **Wache** — only the fattest orders, near the ceiling.
- **Kurier** — balanced mid bids.
- **Orakel** — shadow-price optimizer: prices its own capacity against the
  orders remaining; the current league champion.

## Write your own bot

A bot is one deterministic function receiving the visible state and returning
an integer bid or `null` to pass:

```js
function myBot(state) {
  // state: { seed, leg, index, ordersLeft, size, ceiling, cost,
  //          costPerUnit, capacity, seat }
  var headroom = state.ceiling - state.cost;
  if (state.ordersLeft <= 3) return state.cost + 1; // spend leftover capacity
  return state.cost + Math.max(1, Math.ceil(headroom * 0.4));
}
```

Derive any randomness from `state.seed` so replays stay identical. To add a
built-in, add one entry to `BOTS` in `game/src/engine.js`
(`{ id, name, tag, color, fn }`) — it instantly joins the Arena, Replay and
leaderboard. The engine (`game/src/engine.js`) is pure logic with no DOM and
also loads under Node via `module.exports`.

Useful URL parameters: `?seed=42&a=taktik&b=marge`, `?screen=replay`,
`?selftest=1` (in-page checks), `?shot=1..4` (screenshot staging).

## Build

`node main.ts` (Node 22+) copies `game/` and `screenshots/` to
`$MAKEFUN_OUTPUT_DIR` (or `/output`) and writes `dossier.json` via
`vendor/makefun-game.ts`.

## License

MIT — see LICENSE.
