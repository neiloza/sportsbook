/* ============================================================================
 * props.js — how a player-prop bet settles. Pure.
 *
 * PROPS ARE NO LONGER OFFERED. Until 2026-12-03 the app sold over/unders on
 * the sportsbook's own player lines (yards, receptions, points…) and an
 * estimated anytime-touchdown. The owner cut the app down to "bet on who
 * wins". This file keeps only the grading, so a prop placed before then
 * still settles the first time the app runs after its game: a bet carries
 * its own athlete id, stat keys and line, so nothing here needs the lines,
 * the rosters or the type names any more.
 *
 * WHAT SETTLES. The final box score (espn.js parseBox). A player missing
 * from it, or marked did-not-play, voids the prop and returns the stake —
 * the usual book rule, and the only honest one when the box cannot tell
 * "played and did nothing" from "did not play".
 *
 * Safe to delete with the prop branch of js/settle.js once no device can
 * still hold an open prop bet. Nobody can see every device, so the honest
 * test is time: a prop was only ever offered for a game a day or two out.
 * ========================================================================= */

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
