/* ============================================================================
 * sports.js — every league the app knows, and how each one behaves.
 *
 * One row per league. Adding a league that ESPN serves in the standard
 * scoreboard shape (two competitors per game) is one row here and nothing
 * else: the adapter, the odds and the settlement are shared.
 *
 *   path     ESPN's sport/league path, used in every URL.
 *   kind     "match"  — head-to-head games, team or fighter (the default)
 *            "field"  — a tournament leaderboard (golf). View only; see
 *                       docs/PLAN.md D4 for why golf has no markets.
 *   draws    three-way winner market (soccer). A draw is an outcome you can
 *            back, not a push.
 *   props    player props from ESPN's prop lines, settled from the box
 *            score. Only where the box-score keys have been checked against
 *            a real response (docs/DATA.md).
 *   model    the fallback price when ESPN has no odds for a game: how many
 *            games of a .500 record to blend into each team's record
 *            (`shrink`, so a 2-0 team is not a 100% favourite) and the home
 *            edge in log-odds (`home`). The shrink sizes are roughly the
 *            regression-to-the-mean constants sports analysts use (NFL ≈ 11
 *            games, NBA ≈ 14, NHL ≈ 36, MLB ≈ 70 — approximate, verify before
 *            leaning on them); home edges are long-run home win rates. Only
 *            ever used when the market is silent.
 *   ot       how a record's third number reads: "tie" counts as half a win
 *            (NFL, MMA draws), "loss" counts as a loss (NHL OT losses).
 *
 * The seven sports asked for: soccer, football, basketball, baseball,
 * hockey, golf and "one other" — read as MMA (UFC) because it fits a
 * head-to-head prediction game best; swapping it is one row.
 * ========================================================================= */

export const LEAGUES = [
  { id: "nfl",   path: "football/nfl",              sport: "football",   name: "NFL",              short: "NFL",   emoji: "🏈", props: true,  model: { shrink: 11, home: 0.20 }, ot: "tie" },
  { id: "ncaaf", path: "football/college-football", sport: "football",   name: "College Football", short: "NCAAF", emoji: "🏈", props: false, model: { shrink: 6,  home: 0.35 }, ot: "tie" },
  { id: "nba",   path: "basketball/nba",            sport: "basketball", name: "NBA",              short: "NBA",   emoji: "🏀", props: true,  model: { shrink: 14, home: 0.25 } },
  { id: "ncaam", path: "basketball/mens-college-basketball", sport: "basketball", name: "College Basketball", short: "NCAAM", emoji: "🏀", props: false, model: { shrink: 10, home: 0.45 } },
  { id: "wnba",  path: "basketball/wnba",           sport: "basketball", name: "WNBA",             short: "WNBA",  emoji: "🏀", props: false, model: { shrink: 10, home: 0.25 } },
  { id: "mlb",   path: "baseball/mlb",              sport: "baseball",   name: "MLB",              short: "MLB",   emoji: "⚾", props: false, model: { shrink: 70, home: 0.15 } },
  { id: "nhl",   path: "hockey/nhl",                sport: "hockey",     name: "NHL",              short: "NHL",   emoji: "🏒", props: false, model: { shrink: 36, home: 0.15 }, ot: "loss" },
  { id: "mls",   path: "soccer/usa.1",              sport: "soccer",     name: "MLS",              short: "MLS",   emoji: "⚽", draws: true },
  { id: "epl",   path: "soccer/eng.1",              sport: "soccer",     name: "Premier League",   short: "EPL",   emoji: "⚽", draws: true },
  { id: "ucl",   path: "soccer/uefa.champions",     sport: "soccer",     name: "Champions League", short: "UCL",   emoji: "⚽", draws: true },
  { id: "ufc",   path: "mma/ufc",                   sport: "mma",        name: "UFC",              short: "UFC",   emoji: "🥊", props: false, model: { shrink: 10, home: 0 }, ot: "tie", fights: true },
  { id: "pga",   path: "golf/pga",                  sport: "golf",       name: "PGA Tour",         short: "PGA",   emoji: "⛳", kind: "field" },
];

const BY_ID = new Map(LEAGUES.map((l) => [l.id, l]));

export function league(id) {
  return BY_ID.get(id) ?? null;
}

/* Soccer with no prices: long-run top-flight base rates (home / draw /
 * away). Used only when ESPN has no odds for a match, which in the recorded
 * data never happened for EPL or UCL and happened for some MLS games. */
export const SOCCER_BASE = { home: 0.45, draw: 0.26, away: 0.29 };
