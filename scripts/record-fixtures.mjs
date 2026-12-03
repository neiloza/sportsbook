/*
 * Record real ESPN responses into test/fixtures/espn/, trimmed.
 *
 *   node scripts/record-fixtures.mjs
 *
 * WHY THIS EXISTS. The previous version of this app had a stub written from
 * the same understanding as the adapter, which (LESSONS P5) can only ever
 * agree with it. These fixtures are the real thing, as ESPN served it on the
 * day they were recorded, so a test against them is evidence about ESPN — as
 * of that date. ESPN's endpoints are undocumented and change without notice;
 * when the app breaks in the wild, re-record and see which test goes red.
 *
 * TRIMMING. The raw responses are 20-600 KB each, mostly logos, links,
 * broadcasts and per-team stat blocks the app never reads. `team.logo` IS
 * read (since 2026-12-03) and kept; the 2026-12-02 fixtures had it added
 * from ESPN's boards for the same dates, nothing else changed. `strip()` drops
 * only those keys; it never rewrites a value, so a trimmed fixture is still a
 * faithful copy of every field the adapter touches. Events are cut to a few
 * per board to keep the repo small.
 *
 * RE-RECORDING. The URLs below are pinned to the dates of the first recording
 * (2026-12-02), when they held: an NFL week with odds, NBA and NHL days with
 * odds, an NFL and an NBA final with box scores, soccer with draw prices, a
 * cancelled MLS game, a UFC card and a golf tournament. Re-recording later
 * means choosing dates that hold the same kinds of games; the unit tests
 * assert properties ("every scheduled NFL game has a fair price") rather than
 * one team's exact odds, so most of them survive a re-record.
 */

import { writeFile, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const OUT = fileURLToPath(new URL("../test/fixtures/espn/", import.meta.url));
const SITE = "https://site.api.espn.com/apis/site/v2/sports";
const CORE = "https://sports.core.api.espn.com/v2/sports";

/* Keys the app never reads. Dropped wherever they appear. */
const NOISE = new Set([
  "links", "logos", "logoDark", "headshot", "flag", "headlines", "broadcasts", "broadcast",
  "geoBroadcasts", "highlights", "tickets", "leaders", "notes", "weather", "uid", "guid", "alternateIds",
  "playByPlayAvailable", "recent", "timeValid", "conferenceCompetition", "format", "calendar",
  "teamsOnBye", "header", "footer", "link", "tracking", "birthPlace", "college", "injuries", "contracts",
  "experience", "dateOfBirth", "age", "weight", "height", "displayWeight", "displayHeight", "slug",
  "hand", "draft", "citizenship", "statistics_unused",
]);

function strip(v) {
  if (Array.isArray(v)) return v.map(strip);
  if (!v || typeof v !== "object") return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) if (!NOISE.has(k)) out[k] = strip(x);
  return out;
}

async function get(url) {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return res.json();
}

/* A board cut to `n` events, preferring a mix of states. Team-level
 * `statistics` are dropped from scoreboards (season stat blocks, unused);
 * the summary keeps its box score, which IS read. */
function board(json, n = 4, pick = null) {
  const events = (json.events ?? []).filter(pick ?? (() => true)).slice(0, n);
  return strip({ ...json, leagues: undefined, events: events.map((e) => ({
    ...e,
    competitions: e.competitions?.map((c) => ({
      ...c,
      competitors: c.competitors?.map((t) => ({ ...t, statistics: undefined })),
    })),
  })) });
}

function summary(json) {
  // `header` is in NOISE (the odds blocks carry a presentational one), so the
  // summary's own header — status and final score — is stripped separately.
  return { boxscore: strip({ players: json.boxscore?.players }), header: strip(json.header) };
}

function roster(json) {
  const flat = (json.athletes ?? []).flatMap((a) => (Array.isArray(a.items) ? a.items : [a]));
  return { athletes: flat.map((a) => ({
    id: a.id, displayName: a.displayName, shortName: a.shortName, jersey: a.jersey,
    position: a.position ? { abbreviation: a.position.abbreviation } : undefined,
  })) };
}

/* Prop bets: every page, cut to the types the app offers plus a sprinkle of
 * the ones it must ignore (milestones, first scorer), so the filter is tested
 * on real names. Competition/provider refs are dropped; the athlete ref is
 * kept because the athlete id is only ever in that URL. */
async function props(sportPath, id, provider = "100") {
  const items = [];
  for (let page = 1; page <= 5; page++) {
    const j = await get(`${CORE}/${sportPath}/events/${id}/competitions/${id}/odds/${provider}/propBets?limit=1000&page=${page}`);
    items.push(...(j.items ?? []));
    if (page >= (j.pageCount ?? 1)) break;
  }
  const keep = items.filter((i) => /^Total |^Anytime Touchdown Scorer/.test(i.type?.name ?? ""));
  const noise = items.filter((i) => !keep.includes(i)).slice(0, 12);
  return { count: keep.length + noise.length, items: [...keep, ...noise].map((i) => ({
    athlete: i.athlete ? { $ref: i.athlete.$ref } : undefined,
    team: i.team ? { $ref: i.team.$ref } : undefined,
    type: i.type, current: i.current, open: i.open,
  })) };
}

const jobs = {
  // NFL: a week of scheduled games with full odds; last week's finals.
  "nfl-week": async () => board(await get(`${SITE}/football/nfl/scoreboard`), 4),
  "nfl-final": async () => board(await get(`${SITE}/football/nfl/scoreboard?dates=2026&seasontype=2&week=12`), 4),
  "nfl-summary-final": async () => summary(await get(`${SITE}/football/nfl/summary?event=401873079`)),
  "nfl-props": async () => props("football/leagues/nfl", "401873096"),
  "nfl-roster-12": async () => roster(await get(`${SITE}/football/nfl/teams/12/roster`)),
  "nfl-roster-14": async () => roster(await get(`${SITE}/football/nfl/teams/14/roster`)),
  "ncaaf": async () => board(await get(`${SITE}/football/college-football/scoreboard`), 3),
  // NBA: a day with odds; a day of finals and one box score.
  "nba-day": async () => board(await get(`${SITE}/basketball/nba/scoreboard?dates=20261202`), 4),
  "nba-final": async () => board(await get(`${SITE}/basketball/nba/scoreboard?dates=20261201`), 4),
  "nba-summary-final": async () => {
    const day = await get(`${SITE}/basketball/nba/scoreboard?dates=20261201`);
    return summary(await get(`${SITE}/basketball/nba/summary?event=${day.events[0].id}`));
  },
  "ncaam": async () => board(await get(`${SITE}/basketball/mens-college-basketball/scoreboard?dates=20261202`), 3),
  // NHL: odds use the puck line; finals include OT and a shootout.
  "nhl-day": async () => board(await get(`${SITE}/hockey/nhl/scoreboard?dates=20261202`), 3),
  "nhl-final": async () => board(await get(`${SITE}/hockey/nhl/scoreboard?dates=20261201`), 9,
    () => true),
  // MLB in December: spring-training games, no odds, no records.
  "mlb": async () => board(await get(`${SITE}/baseball/mlb/scoreboard`), 3),
  // Soccer: three-way prices; MLS cancelled games; a full-time board.
  "epl": async () => board(await get(`${SITE}/soccer/eng.1/scoreboard?dates=20261202`), 3),
  "mls": async () => board(await get(`${SITE}/soccer/usa.1/scoreboard`), 4,
    (e) => true),
  "mls-final": async () => board(await get(`${SITE}/soccer/usa.1/scoreboard?dates=20261122`), 3),
  // UFC: one card, every fight a competition; odds come from the core API.
  "ufc": async () => {
    const j = await get(`${SITE}/mma/ufc/scoreboard`);
    return strip({ ...j, leagues: undefined });
  },
  "ufc-odds": async () => {
    const j = await get(`${SITE}/mma/ufc/scoreboard`);
    const e = j.events[0];
    const out = {};
    for (const c of e.competitions.slice(-3)) {
      const o = await get(`${CORE}/mma/leagues/ufc/events/${e.id}/competitions/${c.id}/odds`);
      out[c.id] = strip({ items: o.items?.map((i) => ({ ...i, propBets: undefined, links: undefined })) });
    }
    return { event: e.id, odds: out };
  },
  // Golf: a tournament field, no odds anywhere.
  "golf": async () => strip({ ...(await get(`${SITE}/golf/pga/scoreboard`)), leagues: undefined }),
};

await mkdir(OUT, { recursive: true });
const only = process.argv.slice(2);
for (const [name, job] of Object.entries(jobs)) {
  if (only.length && !only.includes(name)) continue;
  try {
    const data = await job();
    const text = JSON.stringify({ recorded: new Date().toISOString(), ...data });
    await writeFile(join(OUT, `${name}.json`), text);
    console.log(`  ok  ${name}  ${(text.length / 1024).toFixed(0)} KB`);
  } catch (err) {
    console.log(`  FAIL ${name}  ${err.message}`);
    process.exitCode = 1;
  }
}
