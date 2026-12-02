/* ============================================================================
 * props.js — player props: which lines to offer, and how each one settles.
 * Pure.
 *
 * WHERE THE LINES COME FROM. ESPN's core API republishes the sportsbook's
 * player prop LINES ("Travis Kelce receiving yards 47.5") but strips the
 * prices. That suits this app: a prop line is set where the book expects
 * half the action on each side, so it is offered at exactly 50/50 (×2.00).
 *
 * ANYTIME TOUCHDOWN has no line at all, so its probability is ESTIMATED from
 * the player's own yardage lines: roughly one rushing TD per 130 yards and
 * one receiving TD per 145 (league-wide NFL rates, tilted slightly because a
 * prop line is a median and sits below the mean), as a Poisson rate. A 70-
 * yard receiver comes out near 38%, a lead back with 70 rushing yards near
 * 42% — close to what books post. Shown as "estimated" in the app.
 *
 * WHAT SETTLES. The final box score (espn.js parseBox). A player missing
 * from it, or marked did-not-play, voids the prop and returns the stake —
 * the usual book rule, and the only honest one when the box cannot tell
 * "played and did nothing" from "did not play".
 * ========================================================================= */

import { athleteIdFromRef } from "./espn.js";
import { decimalFor } from "./odds.js";

/* ESPN prop type name, minus " (incl. overtime)" → what to read from the box.
 * Every name and every box key below was seen in a real response on
 * 2026-12-02 EXCEPT "Total Passing Yards", which that day's game did not
 * list — the name is an assumption following the pattern of the others. */
const FOOTBALL = {
  "Total Passing Yards": { label: "Passing yards", stat: ["passing.passingYards"] },
  "Total Passing Touchdowns": { label: "Passing TDs", stat: ["passing.passingTouchdowns"] },
  "Total Passing Interceptions": { label: "Interceptions thrown", stat: ["passing.interceptions"] },
  "Total Pass Completions": { label: "Completions", stat: ["passing.completions"] },
  "Total Passing Attempts": { label: "Pass attempts", stat: ["passing.passingAttempts"] },
  "Total Rushing Yards": { label: "Rushing yards", stat: ["rushing.rushingYards"] },
  "Total Carries": { label: "Carries", stat: ["rushing.rushingAttempts"] },
  "Total Receiving Yards": { label: "Receiving yards", stat: ["receiving.receivingYards"] },
  "Total Receptions": { label: "Receptions", stat: ["receiving.receptions"] },
  "Total Rushing Plus Receiving Yards": { label: "Rush + rec yards", stat: ["rushing.rushingYards", "receiving.receivingYards"] },
  "Total Passing Plus Rushing Yards": { label: "Pass + rush yards", stat: ["passing.passingYards", "rushing.rushingYards"] },
};

const BASKETBALL = {
  "Total Points": { label: "Points", stat: ["stats.points"] },
  "Total Rebounds": { label: "Rebounds", stat: ["stats.rebounds"] },
  "Total Assists": { label: "Assists", stat: ["stats.assists"] },
  "Total 3-Point Field Goals": { label: "3-pointers made", stat: ["stats.threePointFieldGoalsMade"] },
  "Total Points, Rebounds, and Assists": { label: "Pts + reb + ast", stat: ["stats.points", "stats.rebounds", "stats.assists"] },
  "Total Points and Rebounds": { label: "Pts + reb", stat: ["stats.points", "stats.rebounds"] },
  "Total Points and Assists": { label: "Pts + ast", stat: ["stats.points", "stats.assists"] },
};

export const PROP_TYPES = { football: FOOTBALL, basketball: BASKETBALL };

/* Every way a football player scores a touchdown himself (a thrown TD is
 * the passer's stat, not his). */
export const TD_STATS = [
  "rushing.rushingTouchdowns", "receiving.receivingTouchdowns",
  "kickReturns.kickReturnTouchdowns", "puntReturns.puntReturnTouchdowns",
];

export const ANYTIME_TD = "Anytime Touchdown Scorer";
const YDS_PER_TD = { "Total Rushing Yards": 130, "Total Receiving Yards": 145 };

const ORDER = ["QB", "RB", "WR", "TE", "FB", "PG", "SG", "G", "SF", "PF", "F", "C"];

export const baseName = (n) => String(n ?? "").replace(/\s*\(incl\. overtime\)\s*$/i, "").trim();

export function anytimeTdProb(lines) {
  let lambda = 0;
  for (const [type, per] of Object.entries(YDS_PER_TD)) if (lines[type] > 0) lambda += lines[type] / per;
  if (lambda <= 0) return null;
  return Math.min(0.7, Math.max(0.05, 1 - Math.exp(-lambda)));
}

/**
 * Prop items + the two rosters → players with their markets, home team's
 * players and away team's listed separately. A player in neither roster is
 * skipped (cannot be named or placed on a team). Each line is listed twice
 * by ESPN (over row and under row); the first valid one is used.
 */
export function buildProps(items, sport, rosters) {
  const defs = PROP_TYPES[sport];
  if (!defs || !Array.isArray(items)) return [];
  const byPlayer = new Map();
  const tdWanted = new Set();
  for (const it of items) {
    const id = athleteIdFromRef(it?.athlete?.$ref);
    if (!id) continue;
    const type = baseName(it.type?.name);
    if (type === ANYTIME_TD && sport === "football") { tdWanted.add(id); continue; }
    if (!defs[type]) continue;
    const v = Number(it.current?.target?.value ?? it.open?.target?.value);
    if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v * 2)) continue;
    const lines = byPlayer.get(id) ?? {};
    if (lines[type] === undefined) lines[type] = v;
    byPlayer.set(id, lines);
  }
  const players = [];
  for (const id of new Set([...byPlayer.keys(), ...tdWanted])) {
    const lines = byPlayer.get(id) ?? {};
    const side = rosters.home?.has(id) ? "home" : rosters.away?.has(id) ? "away" : null;
    if (!side) continue;
    const who = rosters[side].get(id);
    const markets = Object.entries(lines)
      .sort(([a], [b]) => Object.keys(defs).indexOf(a) - Object.keys(defs).indexOf(b))
      .map(([type, line]) => ({
        key: type, label: defs[type].label, line, stat: defs[type].stat,
        options: [
          { pick: "over", label: `Over ${line}`, p: 0.5, dec: decimalFor(0.5), line },
          { pick: "under", label: `Under ${line}`, p: 0.5, dec: decimalFor(0.5), line },
        ],
      }));
    if (tdWanted.has(id)) {
      const p = anytimeTdProb(lines);
      if (p !== null) {
        markets.push({
          key: "td", label: "Anytime touchdown", estimated: true, stat: TD_STATS,
          options: [{ pick: "yes", label: "Scores a TD", p, dec: decimalFor(p) }],
        });
      }
    }
    if (markets.length) players.push({ id, side, name: who.name, short: who.short, pos: who.pos, markets });
  }
  const rank = (pos) => (ORDER.indexOf(pos) + 1) || 99;
  players.sort((a, b) => rank(a.pos) - rank(b.pos) || b.markets.length - a.markets.length || a.name.localeCompare(b.name));
  return players;
}

/** The value a prop settled on, or null if the player did not play. */
export function propValue(box, athleteId, stat) {
  const e = box?.get(String(athleteId));
  if (!e || !e.played) return null;
  return stat.reduce((sum, k) => sum + (e.stats[k] ?? 0), 0);
}

/** "won" | "lost" | "push" | "void" for a prop, against a final box score. */
export function gradeProp(bet, box) {
  const v = propValue(box, bet.prop?.athlete, bet.prop?.stat ?? []);
  if (v === null) return "void";
  if (bet.market === "td") return v >= 1 ? "won" : "lost";
  if (v === bet.line) return "push";
  return (v > bet.line) === (bet.pick === "over") ? "won" : "lost";
}
