/* ============================================================================
 * settle.js — turning finished games into paid (or lost) bets.
 *
 * There is no server, so nothing settles while the app is closed: the
 * first time the app runs after a game ends, it fetches that game's board
 * (and, for props, its box score), grades every open bet on it, and pays.
 * The result is the same whenever that happens — a bet is graded on the
 * final, once, and never revisited.
 *
 * WHEN TO LOOK. A bet is not checked until its game could plausibly be
 * over (MIN_LENGTH after the start), so a live NFL game costs no requests
 * for its first two and a half hours. After that, the board is fetched at
 * most every couple of minutes while the app is open.
 *
 * WHEN TO GIVE UP. A game that vanishes from its board for three days, or
 * stays postponed for seven, is voided and the stake returned. ESPN moves a
 * rescheduled game to a new date under the same id, so a bet on it simply
 * waits; but a bet must not ride forever on a game that is never coming.
 * ========================================================================= */

import { league } from "./sports.js";
import { gradeGame, finalLine } from "./odds.js";
import { gradeProp, propValue } from "./props.js";
import { openBets, settleBet, refillIfBroke } from "./wallet.js";
import { loadBoard, loadBox } from "./data.js";
import { shiftKey } from "./format.js";

const MIN = 60_000;
const MIN_LENGTH = { football: 150 * MIN, basketball: 100 * MIN, baseball: 120 * MIN, hockey: 120 * MIN, soccer: 105 * MIN, mma: 10 * MIN };
const GONE_AFTER = 3 * 864e5;
const POSTPONED_AFTER = 7 * 864e5;

export function due(bet, now) {
  const lg = league(bet.league);
  const t = Date.parse(bet.start);
  if (!lg || !Number.isFinite(t)) return true;
  return now >= t + (MIN_LENGTH[lg.sport] ?? 60 * MIN);
}

/**
 * Settle whatever can be settled. Mutates `state` (wallet, bets, history)
 * and returns { settled: [bet…], refilled }. Never throws on a network
 * failure: a board that cannot be fetched just leaves its bets open.
 */
export async function settleOpen(state, now = Date.now()) {
  const settled = [];
  const groups = new Map();
  for (const b of openBets(state.bets)) {
    if (!due(b, now)) continue;
    const key = `${b.league}|${b.date}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(b);
  }

  for (const [key, bets] of groups) {
    const [lid, date] = key.split("|");
    const lg = league(lid);
    if (!lg) continue;
    const board = await loadBoard(lg, date);
    if (!board.ok || board.stale) continue;
    const byId = new Map(board.events.map((e) => [e.id, e]));

    // A game ESPN moved to the neighbouring day (a late finish, a time-zone
    // edge) is looked for there before anyone concludes it has vanished.
    const missing = bets.filter((b) => !byId.has(b.event));
    if (missing.length) {
      for (const d of [shiftKey(date, 1), shiftKey(date, -1)]) {
        const near = await loadBoard(lg, d);
        if (near.ok && !near.stale) for (const e of near.events) if (!byId.has(e.id)) byId.set(e.id, e);
      }
    }

    const boxes = new Map();
    for (const bet of bets) {
      const ev = byId.get(bet.event);
      const age = now - Date.parse(bet.start);
      if (!ev) {
        if (age > GONE_AFTER) pay(bet, "void", "Game no longer listed — stake returned");
        continue;
      }
      if (ev.status === "postponed") {
        if (age > POSTPONED_AFTER) pay(bet, "void", "Postponed — stake returned");
        continue;
      }
      if (bet.market === "ml" || bet.market === "spread" || bet.market === "total") {
        const outcome = gradeGame(bet, ev, lg);
        if (outcome) pay(bet, outcome, finalLine(ev) || (outcome === "void" ? "Stake returned" : ""));
        continue;
      }
      // A prop: cancelled is void; final needs the box score.
      if (ev.status === "cancelled") { pay(bet, "void", "Cancelled — stake returned"); continue; }
      if (ev.status !== "final") continue;
      if (!boxes.has(ev.id)) boxes.set(ev.id, await loadBox(lg, ev.id));
      const box = boxes.get(ev.id);
      if (!box) continue;
      const outcome = gradeProp(bet, box);
      const v = propValue(box, bet.prop?.athlete, bet.prop?.stat ?? []);
      pay(bet, outcome, v === null ? `${bet.prop?.name ?? "Player"} did not play — stake returned`
        : `${bet.prop?.name ?? "Player"}: ${v} ${bet.prop?.unit ?? ""}`.trim());
    }
  }

  function pay(bet, outcome, result) {
    settleBet(state, bet.id, outcome, now, result);
    settled.push(bet);
  }

  const refilled = refillIfBroke(state, now);
  return { settled, refilled };
}

/** "3 bets settled · +45 gold" for the toast. */
export function settleSummary(bets) {
  if (!bets.length) return "";
  const net = bets.reduce((s, b) => s + b.payout - b.stake, 0);
  const sign = net > 0 ? `+${net}` : net < 0 ? `−${-net}` : "±0";
  return `${bets.length} bet${bets.length === 1 ? "" : "s"} settled · ${sign} gold`;
}
