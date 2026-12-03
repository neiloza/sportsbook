/* ============================================================================
 * odds.js — prices, markets and how a game market settles. Pure.
 *
 * THE ONE RULE: NO HOUSE EDGE. A real sportsbook's prices add up to more
 * than 100% (the "vig"); that margin is how it takes a steady cut of every
 * bettor's money no matter who wins. This app removes it: the bookmaker's
 * implied probabilities are scaled to sum to exactly 100%, and the payout is
 * exactly 1 / probability. A bet's expected value is zero, so gold only
 * moves because someone predicted better or worse than the market — which
 * is the thing the app exists to measure.
 *
 * Where the market says nothing (no odds published for a game), the price
 * comes from the two records instead, shrunk hard toward 50/50 and labelled
 * "estimated" wherever it is shown.
 * ========================================================================= */

import { SOCCER_BASE } from "./sports.js";

/* A price is never more lopsided than 3% / 97% (pays at most ×33.33). A
 * real line past that is a near-certainty, and a bigger multiplier on a
 * stale or mis-parsed line is the one way a bug could mint gold. */
export const P_MIN = 0.03;
export const P_MAX = 0.97;

export const clampP = (p) => Math.min(P_MAX, Math.max(P_MIN, p));

export function impliedProb(am) {
  return am < 0 ? -am / (-am + 100) : 100 / (am + 100);
}

/** Bookmaker prices → fair probabilities (the vig scaled out), or null if
 *  any price is missing. */
export function fairProbs(prices) {
  if (!prices.length || prices.some((p) => typeof p !== "number" || !Number.isFinite(p))) return null;
  const raw = prices.map(impliedProb);
  const sum = raw.reduce((a, b) => a + b, 0);
  return sum > 0 ? raw.map((r) => r / sum) : null;
}

/** The multiplier paid on a win: stake × this comes back, stake included.
 *  Two decimals, because that is what the screen shows and what is paid. */
export function decimalFor(p) {
  return Math.round(100 / clampP(p)) / 100;
}

/* --- the fallback model ---------------------------------------------------- */

/** "7-4" / "7-3-1" / "10-14-3" → { wins, games }. The third number is a tie
 *  (half a win) except in hockey, where it is an overtime LOSS. */
export function parseRecord(summary, ot = "tie") {
  const n = String(summary ?? "").split("-").map((x) => (/^\d+$/.test(x.trim()) ? Number(x) : NaN));
  if (n.length < 2 || n.length > 3 || n.some((x) => !Number.isFinite(x))) return null;
  const [w, l, t = 0] = n;
  return { wins: w + (ot === "loss" ? 0 : t / 2), games: w + l + t };
}

const logit = (p) => Math.log(p / (1 - p));
const sigmoid = (x) => 1 / (1 + Math.exp(-x));

/** Probability the home side wins, from records only: each record shrunk
 *  toward .500 by `shrink` imaginary games, the two combined by log5, then
 *  the home edge added in log-odds (none at a neutral site). Clamped to
 *  10-90%: a record says much less than a betting market does. */
export function modelHomeProb(ev, lg) {
  const m = lg.model ?? { shrink: 10, home: 0 };
  const share = (rec) => {
    const r = parseRecord(rec, lg.ot);
    return r ? (r.wins + m.shrink / 2) / (r.games + m.shrink) : null;
  };
  const a = share(ev.home?.record), b = share(ev.away?.record);
  let p = 0.5;
  if (a !== null && b !== null) p = (a * (1 - b)) / (a * (1 - b) + b * (1 - a));
  const edge = ev.neutral ? 0 : m.home;
  return Math.min(0.9, Math.max(0.1, sigmoid(logit(p) + edge)));
}

/* --- markets --------------------------------------------------------------- */

/** Winner probabilities and where they came from ("market" | "model"). */
export function winnerProbs(ev, lg) {
  const ml = ev.odds?.ml;
  if (lg.draws) {
    const f = ml ? fairProbs([ml.home, ml.draw, ml.away]) : null;
    if (f) return { home: f[0], draw: f[1], away: f[2], source: "market" };
    const split = ev.neutral ? (SOCCER_BASE.home + SOCCER_BASE.away) / 2 : null;
    return { home: split ?? SOCCER_BASE.home, draw: SOCCER_BASE.draw, away: split ?? SOCCER_BASE.away, source: "model" };
  }
  const f = ml ? fairProbs([ml.home, ml.away]) : null;
  if (f) return { home: f[0], away: f[1], source: "market" };
  const p = modelHomeProb(ev, lg);
  return { home: p, away: 1 - p, source: "model" };
}

function option(pick, label, p) {
  return { pick, label, p, dec: decimalFor(p) };
}

/**
 * THE market: who wins. Two options, one per side, each with its fair
 * chance and multiplier.
 *
 * Until 2026-12-03 the app also offered spreads, totals, player props and a
 * three-way soccer result. The owner cut it down to picking winners, so the
 * bet sheet fits on one screen. Bets already placed on those markets still
 * settle (gradeGame below, js/props.js); nothing new can be placed on them.
 *
 * SOCCER IS "DRAW NO BET": you back a team, and a draw at 90 minutes returns
 * the stake. Its fair price is the team's chance given that SOMEONE wins,
 * p(home) / (p(home) + p(away)): still no margin, still sums to 1. Pricing
 * it at the three-way chance instead would hand every soccer backer the draw
 * for free. The bet is flagged `dnb` so it grades this way, while a bet from
 * before the change (no flag) keeps its three-way rules.
 */
export function winnerMarket(ev, lg) {
  const w = winnerProbs(ev, lg);
  const decided = w.home + w.away;   // below 1 only where a draw can happen
  return {
    key: "ml",
    source: w.source,
    dnb: !!lg.draws,
    options: [option("away", ev.away.short, w.away / decided), option("home", ev.home.short, w.home / decided)],
  };
}

/** The words a bet is remembered by in the history, written once at
 *  placement so history never needs the game again to draw itself. */
export function betLabel(ev, opt) {
  return `${opt.pick === "home" ? ev.home.name : ev.away.name} to win`;
}

/* --- settling a game market ------------------------------------------------ */

/**
 * "won" | "lost" | "push" | "void", or null while the game is not over.
 *
 * - Cancelled → void (stake back). Postponed → still open.
 * - A tie in a sport without draws → push on the winner market (an NFL tie
 *   is rare and nobody priced it).
 * - A soccer draw → push on a draw-no-bet bet (`dnb`, every soccer bet since
 *   2026-12-03). A soccer bet from before then was three-way: it wins only
 *   if it backed the draw.
 * - Spread and total markets are no longer offered; their branches stay so
 *   bets placed before 2026-12-03 still settle.
 * - Soccer after extra time → void on winner and total (see espn.js).
 * - A fight is settled on ESPN's `winner` flag; neither flagged (a draw or
 *   no contest) is a push.
 * - Spread and total: landing exactly on a whole-number line is a push.
 */
export function gradeGame(bet, ev, lg) {
  if (!ev) return null;
  if (ev.status === "cancelled") return "void";
  if (ev.status !== "final") return null;
  if (ev.extraTime && (bet.market === "ml" || bet.market === "total")) return "void";
  const h = ev.home?.score, a = ev.away?.score;
  const scored = Number.isFinite(h) && Number.isFinite(a);

  if (bet.market === "ml") {
    let outcome;
    if (scored && !lg.fights) outcome = h > a ? "home" : a > h ? "away" : "draw";
    if (lg.fights || (outcome === "draw" && !lg.draws)) {
      // A fight, or a tied score in a no-draw sport: trust ESPN's winner flag
      // if it set one (a shootout score is already folded in, but be safe).
      outcome = ev.home?.winner ? "home" : ev.away?.winner ? "away" : "draw";
    }
    if (!outcome) return null;
    if (outcome === "draw" && (!lg.draws || bet.dnb)) return "push";
    return bet.pick === outcome ? "won" : "lost";
  }
  if (!scored) return null;
  if (bet.market === "spread") {
    const margin = (bet.pick === "home" ? h - a : a - h) + bet.line;
    return margin > 0 ? "won" : margin < 0 ? "lost" : "push";
  }
  if (bet.market === "total") {
    const total = h + a;
    if (total === bet.line) return "push";
    return (total > bet.line) === (bet.pick === "over") ? "won" : "lost";
  }
  return null;
}

/** The final as a line for the history: "LAR 26 – GB 13". */
export function finalLine(ev) {
  if (!ev || !Number.isFinite(ev.home?.score) || !Number.isFinite(ev.away?.score)) {
    if (ev?.vs && (ev.home?.winner || ev.away?.winner)) return `${ev.home.winner ? ev.home.name : ev.away.name} won`;
    return ev?.status === "cancelled" ? "Cancelled" : "";
  }
  return `${ev.away.abbr} ${ev.away.score} – ${ev.home.abbr} ${ev.home.score}`;
}
