/*
 * Unit tests for the app's pure rules, mostly against REAL ESPN responses
 * recorded in test/fixtures/espn/ (scripts/record-fixtures.mjs). Node's
 * built-in runner, no browser, milliseconds.
 *
 *   node --test test/unit.test.mjs
 *
 * What a fixture test proves: the adapter reads ESPN's JSON as ESPN served
 * it on the recording date (2026-12-02). What it cannot prove: that ESPN
 * still serves it that way today. `node scripts/probe.mjs` checks that.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LEAGUES, league } from "../js/sports.js";
import {
  parseBoard, parseOdds, parseFightOdds, parseBox, parseRoster, american, lineValue, eventStatus,
  wentToExtraTime, boardUrl, summaryUrl, propsUrl, fightOddsUrl, rosterUrl, athleteIdFromRef, dateKey,
  logoUrl, fighterPhotoUrl, IMG,
} from "../js/espn.js";
import {
  impliedProb, fairProbs, decimalFor, parseRecord, modelHomeProb, winnerProbs, gameMarkets, gradeGame,
  betLabel, finalLine, P_MAX,
} from "../js/odds.js";
import { buildProps, gradeProp, anytimeTdProb, propValue } from "../js/props.js";
import {
  newWallet, placeBet, cancelBet, settleBet, refillIfBroke, whyNot, betStats, payoutFor, openBets,
} from "../js/wallet.js";
import { kickoffLabel, badgeInk, shiftKey, dayLabel, keyToDate } from "../js/format.js";
import { migrateForTest } from "../js/store.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const fx = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/espn", `${name}.json`), "utf8"));
const board = (name, id) => parseBoard(fx(name), league(id));
const near = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

/* --- the adapter, on real responses ---------------------------------------- */

test("every league in the registry has a unique id and a two-part ESPN path", () => {
  assert.equal(new Set(LEAGUES.map((l) => l.id)).size, LEAGUES.length);
  for (const l of LEAGUES) assert.match(l.path, /^[a-z-]+\/[a-z0-9.-]+$/);
});

test("an NFL week parses: teams, records, colours, kickoff, full odds", () => {
  const { events } = board("nfl-week", "nfl");
  assert.ok(events.length >= 3);
  for (const e of events) {
    assert.equal(e.status, "scheduled");
    assert.match(e.home.abbr, /^[A-Z]{2,4}$/);
    assert.match(e.home.record, /^\d+-\d+(-\d+)?$/);
    assert.match(e.home.color, /^[0-9a-f]{6}$/);
    assert.equal(e.home.score, null, "no score before kickoff, even though ESPN sends \"0\"");
    assert.ok(Number.isFinite(Date.parse(e.start)));
    assert.ok(e.odds.ml.home && e.odds.ml.away, `${e.short}: moneyline`);
    assert.ok(e.odds.spread && Number.isInteger(e.odds.spread.line * 2), `${e.short}: spread`);
    assert.ok(e.odds.total && e.odds.total.line > 20, `${e.short}: total`);
    assert.equal(e.odds.provider, "DraftKings");
  }
});

test("the spread is the HOME line, matching ESPN's own 'details' text", () => {
  const raw = fx("nfl-week");
  for (const ev of raw.events) {
    const o = ev.competitions[0].odds[0];
    const parsed = parseOdds(o);
    const home = ev.competitions[0].competitors.find((c) => c.homeAway === "home").team.abbreviation;
    const [fav, num] = o.details.split(" ");
    const favLine = Number(num);
    // "KC -2.5": the named team gives the points; the home line is that or its negative.
    assert.equal(parsed.spread.line, fav === home ? favLine : -favLine, o.details);
  }
});

test("NFL finals carry scores and a winner", () => {
  const { events } = board("nfl-final", "nfl");
  for (const e of events) {
    assert.equal(e.status, "final");
    assert.ok(Number.isFinite(e.home.score) && Number.isFinite(e.away.score));
    assert.equal(e.home.winner, e.home.score > e.away.score);
  }
});

test("soccer: three-way prices with a draw; full time is final; cancelled is cancelled", () => {
  const epl = board("epl", "epl").events;
  for (const e of epl) assert.ok(e.odds.ml.draw, `${e.short} has a draw price`);
  const fin = board("mls-final", "mls").events;
  assert.ok(fin.length && fin.every((e) => e.status === "final"), "STATUS_FULL_TIME reads as final");
  const mls = board("mls", "mls").events;
  assert.ok(mls.some((e) => e.status === "cancelled"), "STATUS_CANCELED (state post) reads as cancelled, not final");
});

test("NHL: an overtime and a shootout final are final, and the score already includes the shootout goal", () => {
  const { events } = board("nhl-final", "nhl");
  const so = events.filter((e) => /SO/.test(e.detail));
  assert.ok(so.length >= 1);
  for (const e of so) assert.notEqual(e.home.score, e.away.score, "a shootout final is never tied on the board");
  const day = board("nhl-day", "nhl").events;
  assert.ok(day.every((e) => Math.abs(e.odds.spread.line) === 1.5), "the puck line is ±1.5");
});

test("NBA, NCAAF and NCAAM days have prices; MLB spring training has none and still parses", () => {
  for (const [f, id] of [["nba-day", "nba"], ["ncaaf", "ncaaf"], ["ncaam", "ncaam"]]) {
    const { events } = board(f, id);
    assert.ok(events.length && events.every((e) => e.odds?.ml.home), f);
  }
  const mlb = board("mlb", "mlb").events;
  assert.ok(mlb.length);
  assert.ok(mlb.every((e) => !e.odds || e.odds.ml.home === null));
});

test("a UFC card becomes one event per fight, order 1 in the home corner", () => {
  const { events } = board("ufc", "ufc");
  assert.ok(events.length >= 10);
  for (const e of events) {
    assert.ok(e.vs && e.card && e.cardId);
    assert.match(e.home.record, /^\d+-\d+-\d+$/);
    assert.notEqual(e.id, e.cardId);
  }
});

test("UFC odds from the core API land on the right fighter", () => {
  const { events } = board("ufc", "ufc");
  const { odds } = fx("ufc-odds");
  for (const [fightId, json] of Object.entries(odds)) {
    const ev = events.find((e) => e.id === fightId);
    const o = parseFightOdds(json, ev);
    const fav = o.ml.home < o.ml.away ? ev.home : ev.away;
    assert.ok(json.items[0].details.includes(fav.short), `${json.items[0].details} names ${fav.short}`);
  }
  // A response whose corners are reversed is corrected by the details text.
  const ev = events.find((e) => e.id === Object.keys(odds)[0]);
  const flipped = structuredClone(odds[ev.id]);
  const it = flipped.items[0];
  [it.homeAthleteOdds, it.awayAthleteOdds] = [it.awayAthleteOdds, it.homeAthleteOdds];
  const fixed = parseFightOdds(flipped, ev);
  assert.deepEqual(fixed.ml, parseFightOdds(odds[ev.id], ev).ml);
});

test("every team on every recorded board gets a resized logo on ESPN's image host", () => {
  const boards = [["nfl-week", "nfl"], ["nfl-final", "nfl"], ["ncaaf", "ncaaf"], ["nba-day", "nba"],
    ["ncaam", "ncaam"], ["nhl-day", "nhl"], ["mlb", "mlb"], ["epl", "epl"], ["mls", "mls"]];
  for (const [name, id] of boards) {
    for (const e of board(name, id).events) {
      for (const s of [e.home, e.away]) {
        assert.match(s.logo, /^https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/[a-z0-9-]+\/500\/(scoreboard\/)?[a-z0-9-]+\.png&w=96&h=96$/, `${name} ${s.abbr}`);
        assert.equal(s.photo, null);
      }
    }
  }
});

test("UFC fighters get a photo URL built from their id, and no logo", () => {
  const { events } = board("ufc", "ufc");
  assert.ok(events.length >= 3);
  for (const e of events) {
    for (const s of [e.home, e.away]) {
      assert.equal(s.photo, `${IMG}/combiner/i?img=/i/headshots/mma/players/full/${s.id}.png&w=132&h=96`);
      assert.equal(s.logo, null);
    }
  }
});

test("a logo URL from the feed is checked and rebuilt, never used as sent", () => {
  const ok = "https://a.espncdn.com/combiner/i?img=/i/teamlogos/nfl/500/scoreboard/lar.png&w=96&h=96";
  assert.equal(logoUrl("https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/lar.png"), ok);
  assert.equal(logoUrl("https://a.espncdn.com/i/teamlogos/nfl/500/scoreboard/lar.png?utm_source=x#y"), ok, "query and fragment dropped");
  assert.equal(logoUrl("http://a1.espncdn.com/i/teamlogos/nfl/500/scoreboard/lar.png"), ok, "plain http and a numbered host are rebuilt on IMG");
  assert.equal(logoUrl("https://a.espncdn.com/i/teamlogos/ncaa/500/248.png"),
    "https://a.espncdn.com/combiner/i?img=/i/teamlogos/ncaa/500/248.png&w=96&h=96");
  for (const bad of [
    "https://evil.example/i/teamlogos/nfl/500/lar.png",      // another host
    "https://a.espncdn.com.evil.example/i/teamlogos/nfl/500/lar.png",
    "https://a.espncdn.com:8443/i/teamlogos/nfl/500/lar.png", // a port
    "https://x@a.espncdn.com/i/teamlogos/nfl/500/lar.png",    // credentials
    "https://a.espncdn.com/i/headshots/nfl/players/full/1.png", // not a logo
    "https://a.espncdn.com/i/teamlogos/nfl/500/lar.svg",
    "https://a.espncdn.com/i/teamlogos/nfl/500/../../../x/lar.png",
    "https://a.espncdn.com/i/teamlogos/nfl/500/la%22r.png",
    "javascript:alert(1)", "data:image/png;base64,AAAA", "", null, undefined, 42,
  ]) assert.equal(logoUrl(bad), null, String(bad));
  assert.equal(fighterPhotoUrl("4285679"), `${IMG}/combiner/i?img=/i/headshots/mma/players/full/4285679.png&w=132&h=96`);
  for (const bad of ["12a", "../1", "", null, "1".repeat(13)]) assert.equal(fighterPhotoUrl(bad), null, String(bad));
});

test("golf parses to a tournament leaderboard, not to bettable events", () => {
  const { events, tournaments } = board("golf", "pga");
  assert.equal(events.length, 0);
  assert.equal(tournaments.length, 1);
  assert.ok(tournaments[0].rows.length >= 10);
  assert.ok(tournaments[0].rows.every((r, i, a) => i === 0 || a[i - 1].order <= r.order));
});

test("status: completed decides final, not the status name", () => {
  assert.equal(eventStatus({ type: { name: "STATUS_FULL_TIME", state: "post", completed: true } }), "final");
  assert.equal(eventStatus({ type: { name: "STATUS_CANCELED", state: "post", completed: false } }), "cancelled");
  assert.equal(eventStatus({ type: { name: "STATUS_POSTPONED", state: "pre" } }), "postponed");
  assert.equal(eventStatus({ type: { name: "STATUS_SOMETHING_NEW", state: "post", completed: false } }), "cancelled");
  assert.equal(eventStatus({ type: { name: "STATUS_HALFTIME", state: "in" } }), "live");
  assert.equal(eventStatus(undefined), "scheduled");
  assert.equal(wentToExtraTime({ type: { name: "STATUS_FULL_TIME", shortDetail: "FT" } }), false);
  assert.equal(wentToExtraTime({ type: { name: "STATUS_SUSPENDED", shortDetail: "Suspended" } }), false);
  assert.equal(wentToExtraTime({ type: { name: "STATUS_FINAL_PEN", shortDetail: "FT-Pens" } }), true);
  assert.equal(wentToExtraTime({ type: { name: "STATUS_FINAL_AET", shortDetail: "AET" } }), true);
});

test("prices and lines parse strictly", () => {
  assert.equal(american("+111"), 111);
  assert.equal(american("-131"), -131);
  assert.equal(american("EVEN"), 100);
  assert.equal(american("OFF"), null);
  assert.equal(american("+50"), null, "not a valid American price");
  assert.equal(american(330), 330);
  assert.equal(lineValue("o42.5"), 42.5);
  assert.equal(lineValue("+2.5"), 2.5);
  assert.equal(lineValue("-0.5"), -0.5);
  assert.equal(lineValue("2.33"), null);
  assert.equal(parseOdds(null), null);
});

/* --- URLs: the one seam ---------------------------------------------------- */

test("every URL is https on ESPN's hosts, and ids must be digits", () => {
  const nfl = league("nfl");
  assert.equal(boardUrl(nfl, "20261203"), "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard?dates=20261203");
  assert.equal(boardUrl(nfl, "2026-12-03"), "https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard");
  assert.equal(summaryUrl(nfl, "401873079"), "https://site.api.espn.com/apis/site/v2/sports/football/nfl/summary?event=401873079");
  assert.equal(summaryUrl(nfl, "1&x=2"), null);
  assert.equal(rosterUrl(nfl, "../x"), null);
  assert.equal(propsUrl(nfl, "401873096", "100", 2),
    "https://sports.core.api.espn.com/v2/sports/football/leagues/nfl/events/401873096/competitions/401873096/odds/100/propBets?limit=1000&page=2");
  assert.match(propsUrl(nfl, "401873096", "evil.com"), /\/odds\/100\//, "a bad provider id falls back");
  assert.match(fightOddsUrl(league("ufc"), "600062700", "401933595"), /^https:\/\/sports\.core\.api\.espn\.com\/v2\/sports\/mma\/leagues\/ufc\//);
  assert.equal(athleteIdFromRef("http://sports.core.api.espn.com/v2/sports/football/leagues/nfl/seasons/2026/athletes/15847?lang=en"), "15847");
  assert.equal(athleteIdFromRef("http://evil/athletes/x"), null);
  assert.equal(dateKey(new Date(2026, 0, 5, 23, 59)), "20260105");
});

/* --- prices ------------------------------------------------------------------ */

test("fair prices: the vig is removed, so probabilities sum to exactly 1", () => {
  assert.ok(near(impliedProb(-110), 110 / 210));
  assert.ok(near(impliedProb(150), 0.4));
  const f = fairProbs([-110, -110]);
  assert.ok(near(f[0], 0.5) && near(f[1], 0.5));
  for (const [file, id] of [["nfl-week", "nfl"], ["nba-day", "nba"], ["epl", "epl"], ["nhl-day", "nhl"]]) {
    for (const e of board(file, id).events) {
      const w = winnerProbs(e, league(id));
      assert.equal(w.source, "market");
      assert.ok(near(w.home + w.away + (w.draw ?? 0), 1), `${e.short}`);
    }
  }
  assert.equal(fairProbs([-110, null]), null);
});

test("no house edge: every option on every recorded market pays back its stake in expectation", () => {
  for (const [file, id] of [["nfl-week", "nfl"], ["nba-day", "nba"], ["epl", "epl"], ["nhl-day", "nhl"], ["ncaam", "ncaam"], ["mlb", "mlb"]]) {
    for (const e of board(file, id).events) {
      for (const m of gameMarkets(e, league(id))) {
        const ev = m.options.reduce((s, o) => s + o.p * o.dec, 0) / m.options.length;
        assert.ok(Math.abs(ev - 1) < 0.01, `${e.short} ${m.key}: expected return ${ev.toFixed(4)}`);
        assert.ok(near(m.options.reduce((s, o) => s + o.p, 0), 1), `${e.short} ${m.key} probabilities sum to 1`);
      }
    }
  }
});

test("markets: spread and total only where ESPN has a line; no spread in soccer", () => {
  const nfl = board("nfl-week", "nfl").events[0];
  assert.deepEqual(gameMarkets(nfl, league("nfl")).map((m) => m.key), ["ml", "spread", "total"]);
  const epl = board("epl", "epl").events[0];
  const em = gameMarkets(epl, league("epl"));
  assert.deepEqual(em.map((m) => m.key), ["ml", "total"]);
  assert.deepEqual(em[0].options.map((o) => o.pick), ["away", "draw", "home"]);
  const mlb = board("mlb", "mlb").events[0];
  const mm = gameMarkets(mlb, league("mlb"));
  assert.deepEqual(mm.map((m) => m.key), ["ml"]);
  assert.equal(mm[0].source, "model");
  // The two spread options are the same line from each side.
  const sp = gameMarkets(nfl, league("nfl"))[1];
  assert.equal(sp.options[0].line, -sp.options[1].line);
});

test("the fallback model: records, shrinkage, home edge, clamped", () => {
  const nfl = league("nfl");
  const even = { home: { record: "5-5" }, away: { record: "5-5" } };
  assert.ok(modelHomeProb(even, nfl) > 0.5, "home edge");
  assert.ok(near(modelHomeProb({ ...even, neutral: true }, nfl), 0.5));
  const lopsided = { home: { record: "11-0" }, away: { record: "0-11" } };
  const p = modelHomeProb(lopsided, nfl);
  assert.ok(p > 0.8 && p <= 0.9, `11-0 vs 0-11 at home: ${p}`);
  const early = { home: { record: "2-0" }, away: { record: "0-2" }, neutral: true };
  assert.ok(modelHomeProb(early, nfl) < 0.75, "two games say little");
  assert.deepEqual(parseRecord("10-14-3", "loss"), { wins: 10, games: 27 });
  assert.deepEqual(parseRecord("7-3-1"), { wins: 7.5, games: 11 });
  assert.equal(parseRecord("abc"), null);
  assert.equal(decimalFor(0.5), 2);
  assert.equal(decimalFor(0.999), Math.round(100 / P_MAX) / 100, "clamped");
});

/* --- settling game markets --------------------------------------------------- */

test("winner, spread and total settle on real finals", () => {
  const nfl = league("nfl");
  const e = board("nfl-final", "nfl").events[0];
  const homeWon = e.home.score > e.away.score;
  assert.equal(gradeGame({ market: "ml", pick: "home" }, e, nfl), homeWon ? "won" : "lost");
  assert.equal(gradeGame({ market: "ml", pick: "away" }, e, nfl), homeWon ? "lost" : "won");
  const margin = e.home.score - e.away.score;
  assert.equal(gradeGame({ market: "spread", pick: "home", line: -margin + 0.5 }, e, nfl), "won");
  assert.equal(gradeGame({ market: "spread", pick: "home", line: -margin - 0.5 }, e, nfl), "lost");
  assert.equal(gradeGame({ market: "spread", pick: "home", line: -margin }, e, nfl), "push");
  const total = e.home.score + e.away.score;
  assert.equal(gradeGame({ market: "total", pick: "over", line: total - 0.5 }, e, nfl), "won");
  assert.equal(gradeGame({ market: "total", pick: "under", line: total - 0.5 }, e, nfl), "lost");
  assert.equal(gradeGame({ market: "total", pick: "over", line: total }, e, nfl), "push");
  assert.match(finalLine(e), /^[A-Z]+ \d+ – [A-Z]+ \d+$/);
});

test("not over → no result; cancelled → void; an NFL tie → push; a soccer draw wins the draw", () => {
  const nfl = league("nfl"), epl = league("epl");
  const sched = board("nfl-week", "nfl").events[0];
  assert.equal(gradeGame({ market: "ml", pick: "home" }, sched, nfl), null);
  const cancelled = board("mls", "mls").events.find((e) => e.status === "cancelled");
  assert.equal(gradeGame({ market: "ml", pick: "home" }, cancelled, league("mls")), "void");
  const tie = { status: "final", home: { score: 20 }, away: { score: 20 } };
  assert.equal(gradeGame({ market: "ml", pick: "home" }, tie, nfl), "push");
  const draw = { status: "final", home: { score: 1 }, away: { score: 1 } };
  assert.equal(gradeGame({ market: "ml", pick: "draw" }, draw, epl), "won");
  assert.equal(gradeGame({ market: "ml", pick: "home" }, draw, epl), "lost");
  const aet = { ...draw, extraTime: true };
  assert.equal(gradeGame({ market: "ml", pick: "draw" }, aet, epl), "void");
  assert.equal(gradeGame({ market: "total", pick: "over", line: 1.5 }, aet, epl), "void");
});

test("a fight settles on ESPN's winner flag; no winner is a push", () => {
  const ufc = league("ufc");
  const won = { status: "final", vs: true, home: { score: null, winner: false }, away: { score: null, winner: true } };
  assert.equal(gradeGame({ market: "ml", pick: "away" }, won, ufc), "won");
  assert.equal(gradeGame({ market: "ml", pick: "home" }, won, ufc), "lost");
  const nc = { status: "final", vs: true, home: { winner: false }, away: { winner: false } };
  assert.equal(gradeGame({ market: "ml", pick: "home" }, nc, ufc), "push");
});

/* --- props ------------------------------------------------------------------- */

function nflProps() {
  const rosters = {
    home: parseRoster(fx("nfl-roster-14")),
    away: parseRoster(fx("nfl-roster-12")),
  };
  return buildProps(fx("nfl-props").items, "football", rosters);
}

test("NFL props: real lines, named and placed on a team, even money, milestones ignored", () => {
  const players = nflProps();
  assert.ok(players.length >= 6, `${players.length} players`);
  const kelce = players.find((p) => p.name === "Travis Kelce");
  assert.ok(kelce, "Kelce has props");
  assert.equal(kelce.side, "away");
  const rec = kelce.markets.find((m) => m.label === "Receiving yards");
  assert.ok(rec && Number.isInteger(rec.line * 2));
  assert.deepEqual(rec.options.map((o) => [o.pick, o.dec]), [["over", 2], ["under", 2]]);
  for (const p of players) for (const m of p.markets) assert.ok(!/Milestone|1st/.test(m.label));
  const qb = players.find((p) => p.pos === "QB");
  assert.equal(players[0].pos, "QB", "quarterbacks first");
  assert.ok(qb.markets.some((m) => m.label === "Interceptions thrown"));
});

test("anytime TD is estimated from the yardage lines and only offered with one", () => {
  const players = nflProps();
  const td = players.flatMap((p) => p.markets.filter((m) => m.key === "td").map((m) => [p, m]));
  assert.ok(td.length >= 3);
  for (const [, m] of td) {
    assert.equal(m.options.length, 1);
    assert.ok(m.options[0].p >= 0.05 && m.options[0].p <= 0.7);
    assert.ok(m.estimated);
  }
  assert.ok(near(anytimeTdProb({ "Total Receiving Yards": 70 }), 1 - Math.exp(-70 / 145)));
  assert.equal(anytimeTdProb({}), null);
});

test("props settle from a real NFL box score: over, under, push, and void for a player who did not play", () => {
  const box = parseBox(fx("nfl-summary-final"));
  const raw = fx("nfl-summary-final").boxscore.players;
  const recv = raw[0].statistics.find((g) => g.name === "receiving").athletes[0];
  const id = recv.athlete.id;
  const yds = Number(recv.stats[1]);
  const stat = ["receiving.receivingYards"];
  assert.equal(propValue(box, id, stat), yds);
  const bet = (pick, line) => ({ market: "prop", pick, line, prop: { athlete: id, stat } });
  assert.equal(gradeProp(bet("over", yds - 0.5), box), "won");
  assert.equal(gradeProp(bet("under", yds - 0.5), box), "lost");
  assert.equal(gradeProp(bet("over", yds), box), "push");
  assert.equal(gradeProp({ ...bet("over", 10.5), prop: { athlete: "999999999", stat } }, box), "void");
  // A stat the player has no line in (a receiver with no carries) reads as 0, not void.
  assert.equal(propValue(box, id, ["rushing.rushingYards"]) >= 0, true);
  // Interceptions THROWN come from the passing group, not the defence's.
  const qb = raw[0].statistics.find((g) => g.name === "passing").athletes[0];
  assert.equal(propValue(box, qb.athlete.id, ["passing.interceptions"]), Number(qb.stats[4]));
  const [cmp, att] = qb.stats[0].split("/").map(Number);
  assert.equal(propValue(box, qb.athlete.id, ["passing.completions"]), cmp);
  assert.equal(propValue(box, qb.athlete.id, ["passing.passingAttempts"]), att);
});

test("NBA box: compound keys split; a did-not-play voids", () => {
  const box = parseBox(fx("nba-summary-final"));
  const raw = fx("nba-summary-final").boxscore.players[0].statistics[0];
  const starter = raw.athletes.find((a) => !a.didNotPlay);
  const keys = raw.keys;
  assert.equal(propValue(box, starter.athlete.id, ["stats.points"]), Number(starter.stats[keys.indexOf("points")]));
  const threes = starter.stats[keys.indexOf("threePointFieldGoalsMade-threePointFieldGoalsAttempted")];
  assert.equal(propValue(box, starter.athlete.id, ["stats.threePointFieldGoalsMade"]), Number(threes.split("-")[0]));
  const dnp = raw.athletes.find((a) => a.didNotPlay);
  assert.ok(dnp, "fixture has a DNP");
  assert.equal(gradeProp({ market: "prop", pick: "over", line: 0.5, prop: { athlete: dnp.athlete.id, stat: ["stats.points"] } }, box), "void");
});

/* --- the wallet -------------------------------------------------------------- */

const T0 = Date.parse("2026-12-03T12:00:00Z");
const game = (over = {}) => ({ id: "401", league: "nfl", short: "KC @ LAR", start: "2026-12-04T01:15Z", status: "scheduled", home: {}, away: {}, ...over });
const fresh = () => ({ wallet: newWallet(T0), bets: {}, history: [] });
const pick = (p = 0.5) => ({ market: "ml", pick: "home", p, dec: decimalFor(p), label: "Rams to win" });

test("placing a bet takes the stake; a win pays stake × the locked multiplier", () => {
  const s = fresh();
  const b = placeBet(s, { ev: game(), date: "20261203", pick: pick(0.4), stake: 40 }, T0);
  assert.equal(s.wallet.gold, 60);
  assert.equal(b.dec, 2.5);
  assert.equal(settleBet(s, b.id, "won", T0 + 1), 100);
  assert.equal(s.wallet.gold, 160);
  assert.equal(s.wallet.peak, 160);
  assert.equal(settleBet(s, b.id, "lost", T0 + 2), 0, "settled once, never again");
  assert.equal(s.wallet.gold, 160);
});

test("push and void return the stake; a loss returns nothing", () => {
  const b = { stake: 30, dec: 1.85 };
  assert.equal(payoutFor(b, "won"), 56);
  assert.equal(payoutFor(b, "push"), 30);
  assert.equal(payoutFor(b, "void"), 30);
  assert.equal(payoutFor(b, "lost"), 0);
});

test("no bet after the start, none over the balance, none under 1 gold", () => {
  const s = fresh();
  const start = Date.parse(game().start);
  assert.match(whyNot(s, game(), 10, start), /closed/);
  assert.match(whyNot(s, game({ status: "live" }), 10, T0), /closed/);
  assert.match(whyNot(s, game(), 101, T0), /100 gold/);
  assert.match(whyNot(s, game(), 0, T0), /at least 1/);
  assert.match(whyNot(s, game(), 2.5, T0), /at least 1/);
  assert.equal(whyNot(s, game(), 100, T0), null);
  assert.throws(() => placeBet(s, { ev: game(), pick: pick(), stake: 500 }, T0));
  assert.equal(s.wallet.gold, 100);
});

test("a bet can be cancelled for its stake until the start, not after", () => {
  const s = fresh();
  const b = placeBet(s, { ev: game(), pick: pick(), stake: 25 }, T0);
  assert.equal(cancelBet(s, b.id, Date.parse(game().start)), false);
  assert.equal(cancelBet(s, b.id, T0 + 1000), true);
  assert.equal(s.wallet.gold, 100);
  assert.equal(Object.keys(s.bets).length, 0);
});

test("out of gold refills to 100 only once nothing is riding, and starts a new run", () => {
  const s = fresh();
  const a = placeBet(s, { ev: game({ id: "1" }), pick: pick(), stake: 60 }, T0);
  const b = placeBet(s, { ev: game({ id: "2" }), pick: pick(), stake: 40 }, T0);
  assert.equal(s.wallet.gold, 0);
  assert.equal(refillIfBroke(s, T0), false, "two bets still open");
  settleBet(s, a.id, "lost", T0 + 1);
  assert.equal(refillIfBroke(s, T0 + 1), false, "one still open — it could come in");
  settleBet(s, b.id, "lost", T0 + 2);
  assert.equal(refillIfBroke(s, T0 + 2), true);
  assert.equal(s.wallet.gold, 100);
  assert.equal(s.wallet.run, 2);
  assert.equal(s.wallet.resets, 1);
  assert.equal(refillIfBroke(s, T0 + 3), false, "not twice");
  assert.equal(openBets(s.bets).length, 0);
});

test("the record: wins, edge over the prices, buckets, streak", () => {
  const s = fresh();
  const mk = (p, outcome, i) => {
    const b = placeBet(s, { ev: game({ id: String(i) }), pick: pick(p), stake: 10 }, T0 + i);
    settleBet(s, b.id, outcome, T0 + 100 + i);
  };
  mk(0.5, "won", 1); mk(0.5, "won", 2); mk(0.25, "won", 3); mk(0.75, "lost", 4); mk(0.5, "push", 5);
  const st = betStats(s.bets);
  assert.equal(st.wins, 3);
  assert.equal(st.losses, 1);
  assert.equal(st.pushes, 1);
  assert.ok(near(st.winRate, 0.75));
  assert.ok(near(st.expectedRate, 0.5), "prices expected 2 of 4");
  assert.ok(near(st.edge, 0.25));
  assert.equal(st.streak, -1);
  assert.equal(st.net, 10 + 10 + 30 - 10, "two even-money wins, a ×4 win, one loss");
  assert.equal(st.buckets.find((b) => b.key === "dog").wins, 1);
  assert.equal(st.best.p, 0.25);
  assert.deepEqual(Object.keys(st.byLeague), ["nfl"]);
});

/* --- labels and dates ---------------------------------------------------------- */

test("bet labels read as sentences", () => {
  const e = board("nfl-week", "nfl").events[0];
  const ms = gameMarkets(e, league("nfl"));
  assert.match(betLabel(e, league("nfl"), ms[0], ms[0].options[1]), / to win$/);
  assert.match(betLabel(e, league("nfl"), ms[2], ms[2].options[0]), /^Over \d+(\.5)? points — /);
});

test("dates are keys, never parsed as UTC midnight", () => {
  assert.equal(shiftKey("20261231", 1), "20270101");
  assert.equal(shiftKey("20260301", -1), "20260228");
  assert.equal(dayLabel("20261203", "20261202"), "Tomorrow");
  assert.equal(dayLabel("20261201", "20261202"), "Yesterday");
  assert.equal(keyToDate("20261202").getHours(), 12);
  const now = Date.parse("2026-12-02T15:00:00Z");
  assert.equal(kickoffLabel("2026-12-02T23:00:00Z", now, "America/New_York"), "6:00 PM");
  assert.equal(badgeInk("ffffff"), "#2b1d13");
  assert.equal(badgeInk("003594"), "#ffffff");
});

/* --- the store ---------------------------------------------------------------- */

test("a v1 save (the old pick'em app) migrates to a fresh 100-gold wallet", () => {
  const v1 = { v: 1, createdAt: 1, settings: { sound: false, newsComp: "nfl" }, favorites: {}, picks: { x: {} }, squad: {} };
  const s = migrateForTest(v1, T0);
  assert.equal(s.v, 2);
  assert.equal(s.wallet.gold, 100);
  assert.deepEqual(s.bets, {});
  assert.equal(s.settings.sound, false, "a setting that still means something survives");
  assert.equal(s.picks, undefined);
});

/* --- the worker -------------------------------------------------------------- */

/*
 * LESSONS 1.4: on a first visit the page imports its modules BEFORE the
 * worker controls it, so the fetch handler never sees them, and a module
 * missing from SHELL is missing offline — the app works until someone opens
 * it on a plane. So walk the real import graph from js/app.js and require
 * every file in it to be in SHELL.
 */
test("every module the app imports is in the service worker's SHELL", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  const shell = new Set([...sw.matchAll(/"\.\/([^"]+)"/g)].map((m) => m[1]));
  const seen = new Set();
  const walk = (rel) => {
    if (seen.has(rel)) return;
    seen.add(rel);
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    for (const m of src.matchAll(/(?:import|export)\s[^"'`]*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g)) {
      const spec = m[1] ?? m[2];
      if (!spec.startsWith(".")) continue;
      walk(path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec)));
    }
  };
  walk("js/app.js");
  const missing = [...seen].filter((f) => !shell.has(f));
  assert.deepEqual(missing, [], `missing from SHELL: ${missing.join(", ")}`);
  assert.ok(seen.size >= 15, `walked only ${seen.size} modules — is the import regex still matching?`);
  const stale = [...shell].filter((f) => f.startsWith("js/") && !seen.has(f));
  assert.deepEqual(stale, [], `in SHELL but never imported: ${stale.join(", ")}`);
});

test("the worker spares the data cache on activate", () => {
  const sw = fs.readFileSync(path.join(ROOT, "sw.js"), "utf8");
  assert.match(sw, /k !== CACHE && k !== DATA_CACHE/);
  assert.match(sw, /DATA_CACHE = "sportsbook-data"/);
});

test("the CSP lets the app reach exactly the ESPN hosts espn.js builds URLs for", () => {
  // The policy LINE only: the file's comments name these directives too.
  const headers = /^\s*Content-Security-Policy:(.*)$/m.exec(fs.readFileSync(path.join(ROOT, "_headers"), "utf8"))[1];
  const connect = /connect-src ([^;]+)/.exec(headers)[1].trim().split(/\s+/);
  const src = fs.readFileSync(path.join(ROOT, "js/espn.js"), "utf8");
  const hosts = [...src.matchAll(/"(https:\/\/[^/"]+)/g)].map((m) => m[1]);
  assert.ok(hosts.length >= 2);
  for (const h of hosts) assert.ok(connect.includes(h), `${h} missing from connect-src`);
  // Pictures: the image host must be in img-src, or every logo is blocked —
  // in production only, with nothing in the page to say so.
  const img = /img-src ([^;]+)/.exec(headers)[1].trim().split(/\s+/);
  assert.ok(img.includes(IMG), `${IMG} missing from img-src`);
  assert.ok(img.includes("'self'") && img.includes("data:"));
});
