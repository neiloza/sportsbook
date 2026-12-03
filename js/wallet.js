/* ============================================================================
 * wallet.js — gold, bets and the record. Pure: every function takes the
 * state (and the clock) it needs and returns or mutates only that.
 *
 * The rules, in one place:
 *
 * - Everyone starts with 100 gold. A stake is whole gold, at least 1, and
 *   leaves the wallet the moment the bet is placed.
 * - A win pays stake × the multiplier shown when the bet was placed (the
 *   price is locked in; later line moves do not touch it). A push or a void
 *   returns the stake. A loss returns nothing.
 * - A bet can be cancelled for a full refund until its game starts.
 *   Refunding only the stake gives nothing away: there is no "cash out" at
 *   a moved price, which is the one thing that could be gamed.
 * - OUT OF GOLD → BACK TO 100, but only when the wallet is empty AND nothing
 *   is still riding. Refilling while bets are open would make "stake it all
 *   on a long shot" free: lose, refill, and the long shot can still come in.
 *   Each refill starts a new RUN; the record keeps runs apart so the peak of
 *   a run means something.
 * ========================================================================= */

export const START_GOLD = 100;
export const MIN_STAKE = 1;
export const HISTORY_CAP = 2000;

export function newWallet(now) {
  return { gold: START_GOLD, peak: START_GOLD, run: 1, runPeak: START_GOLD, resets: 0, since: now };
}

const OPEN = "open";
export const isOpen = (b) => b?.status === OPEN;
export const openBets = (bets) => Object.values(bets ?? {}).filter(isOpen);

function track(state, now) {
  const w = state.wallet;
  w.peak = Math.max(w.peak, w.gold);
  w.runPeak = Math.max(w.runPeak, w.gold);
  state.history.push([now, w.gold]);
  if (state.history.length > HISTORY_CAP) state.history.splice(0, state.history.length - HISTORY_CAP);
}

/** Has the game this bet is on started, by the device clock or by ESPN? */
export function started(ev, now) {
  if (!ev) return true;
  if (ev.status !== "scheduled") return true;
  const t = Date.parse(ev.start);
  return !Number.isFinite(t) || t <= now;
}

/** Why this stake cannot go on this event right now, or null if it can. */
export function whyNot(state, ev, stake, now) {
  if (started(ev, now)) return "Betting closed at the start.";
  if (!Number.isInteger(stake) || stake < MIN_STAKE) return "Stake at least 1 gold.";
  if (stake > state.wallet.gold) return `You have ${state.wallet.gold} gold.`;
  return null;
}

/**
 * Place a bet. `pick` is everything that identifies the selection and its
 * price: { market, pick, p, dec, label, dnb? }. Returns the bet, or
 * throws with the reason (callers check whyNot first; the throw is the
 * backstop so no path can spend gold that is not there).
 */
export function placeBet(state, { ev, date, pick, stake }, now) {
  const why = whyNot(state, ev, stake, now);
  if (why) throw new Error(why);
  const id = `b${now.toString(36)}${Object.keys(state.bets).length.toString(36)}`;
  const bet = {
    id,
    at: now,
    run: state.wallet.run,
    league: ev.league,
    event: ev.id,
    card: ev.cardId ?? null,
    date,
    start: ev.start,
    game: ev.short,
    market: pick.market,
    pick: pick.pick,
    line: pick.line ?? null,
    label: pick.label,
    prop: pick.prop ?? null,
    // Draw no bet (soccer, since 2026-12-03): a draw returns the stake. A bet
    // without the flag, from before then, keeps the three-way rules (odds.js).
    dnb: pick.dnb === true,
    p: pick.p,
    dec: pick.dec,
    stake,
    status: OPEN,
    payout: 0,
    settledAt: null,
    result: null,
  };
  state.bets[id] = bet;
  state.wallet.gold -= stake;
  track(state, now);
  return bet;
}

/** Cancel an open bet whose game has not started. Returns true if done. */
export function cancelBet(state, id, now) {
  const bet = state.bets[id];
  if (!isOpen(bet)) return false;
  const t = Date.parse(bet.start);
  if (!Number.isFinite(t) || t <= now) return false;
  delete state.bets[id];
  state.wallet.gold += bet.stake;
  track(state, now);
  return true;
}

export function payoutFor(bet, outcome) {
  if (outcome === "won") return Math.round(bet.stake * bet.dec);
  if (outcome === "push" || outcome === "void") return bet.stake;
  return 0;
}

/** Settle an open bet: written ONCE, never revisited (a stat correction a
 *  day later does not flip a result back and forth). Returns the gold paid. */
export function settleBet(state, id, outcome, now, result = null) {
  const bet = state.bets[id];
  if (!isOpen(bet) || !["won", "lost", "push", "void"].includes(outcome)) return 0;
  bet.status = outcome;
  bet.payout = payoutFor(bet, outcome);
  bet.settledAt = now;
  bet.result = result;
  state.wallet.gold += bet.payout;
  track(state, now);
  return bet.payout;
}

/** Out of gold with nothing riding → a fresh 100 and a new run. Returns
 *  true when it refilled. */
export function refillIfBroke(state, now) {
  const w = state.wallet;
  if (w.gold >= MIN_STAKE || openBets(state.bets).length) return false;
  w.gold = START_GOLD;
  w.resets += 1;
  w.run += 1;
  w.runPeak = START_GOLD;
  track(state, now);
  return true;
}

/* --- the record ------------------------------------------------------------ */

export const BUCKETS = [
  { key: "fav", label: "Favorites", sub: "60% or more", min: 0.6, max: 1.01 },
  { key: "even", label: "Toss-ups", sub: "40–60%", min: 0.4, max: 0.6 },
  { key: "dog", label: "Underdogs", sub: "under 40%", min: 0, max: 0.4 },
];

/**
 * Everything the Record screen shows, from the bets alone.
 *
 * `edge` is the headline number: wins minus the wins the prices expected,
 * as a share of decided bets. Zero means "exactly as good as the market";
 * the market is hard to beat, so anything positive over a real sample is a
 * genuine achievement — and the number is honest about luck because it is
 * measured against what each bet's own price said.
 */
export function betStats(bets) {
  const all = Object.values(bets ?? {});
  const settled = all.filter((b) => b.status !== OPEN).sort((a, b) => (a.settledAt ?? 0) - (b.settledAt ?? 0));
  const decided = settled.filter((b) => b.status === "won" || b.status === "lost");
  const wins = decided.filter((b) => b.status === "won").length;
  const expected = decided.reduce((s, b) => s + (b.p ?? 0), 0);
  const staked = decided.reduce((s, b) => s + b.stake, 0);
  const returned = decided.reduce((s, b) => s + b.payout, 0);

  let streak = 0;
  for (let i = decided.length - 1; i >= 0; i--) {
    const w = decided[i].status === "won";
    if (streak === 0) streak = w ? 1 : -1;
    else if ((streak > 0) === w) streak += w ? 1 : -1;
    else break;
  }

  const byLeague = {};
  for (const b of decided) {
    const r = (byLeague[b.league] ??= { wins: 0, losses: 0, net: 0, expected: 0 });
    if (b.status === "won") r.wins++; else r.losses++;
    r.net += b.payout - b.stake;
    r.expected += b.p ?? 0;
  }

  const buckets = BUCKETS.map((k) => {
    const xs = decided.filter((b) => (b.p ?? 0) >= k.min && (b.p ?? 0) < k.max);
    return { ...k, n: xs.length, wins: xs.filter((b) => b.status === "won").length, expected: xs.reduce((s, b) => s + b.p, 0) };
  });

  const best = decided.reduce((m, b) => (b.status === "won" && b.payout - b.stake > (m?.payout - m?.stake || 0) ? b : m), null);

  return {
    bets: all.length,
    open: all.length - settled.length,
    wins,
    losses: decided.length - wins,
    pushes: settled.length - decided.length,
    decided: decided.length,
    winRate: decided.length ? wins / decided.length : null,
    expectedRate: decided.length ? expected / decided.length : null,
    edge: decided.length ? (wins - expected) / decided.length : null,
    staked,
    net: returned - staked,
    roi: staked ? (returned - staked) / staked : null,
    streak,
    best,
    byLeague,
    buckets,
  };
}
