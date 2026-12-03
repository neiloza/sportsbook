#!/usr/bin/env node
/* ============================================================================
 * The ESPN probe:  npm run probe
 *
 * Runs the app's OWN parsers (js/espn.js and js/odds.js — imported, not
 * copied) against live ESPN and prints, per league, how many of each field
 * parsed. It is the one check that can falsify the adapter: the unit tests run
 * on recorded fixtures, which prove the app reads what ESPN sent on the day
 * they were recorded and nothing about what ESPN sends today.
 *
 * Read the COUNTS, not just the exit code. A field that silently parses to
 * nothing — prices that are all null, logos that never parse — is the
 * failure this exists to catch, and it looks healthy from a distance.
 *
 * Needs a machine that can reach site.api.espn.com and
 * sports.core.api.espn.com. Exits 1 on a hard failure: a league that could
 * not be fetched, or events whose teams, prices or final scores did not parse.
 * ========================================================================= */

import { LEAGUES } from "../js/sports.js";
import { boardUrl, fightOddsUrl, dateKey, parseBoard, parseFightOdds } from "../js/espn.js";
import { winnerProbs, winnerMarket } from "../js/odds.js";

const only = new Set(process.argv.slice(2));
const failures = [];
const notes = [];

async function get(url) {
  const res = await fetch(url, { headers: { accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

const day = (offset) => { const d = new Date(); d.setDate(d.getDate() + offset); return dateKey(d); };
const pct = (n, d) => (d ? `${n}/${d}` : "–");

for (const lg of LEAGUES) {
  if (only.size && !only.has(lg.id)) continue;
  console.log(`\n${lg.emoji} ${lg.name}  (${lg.path})`);

  // Yesterday for finals, today and tomorrow for prices: the same dated
  // boards the Games tab asks for.
  const boards = [];
  for (const offset of [-1, 0, 1]) {
    const date = day(offset);
    try {
      boards.push({ date, ...parseBoard(await get(boardUrl(lg, date)), lg) });
    } catch (err) {
      failures.push(`${lg.id} ${date}: ${err.message}`);
      console.log(`  ${date}  ✗ ${err.message}`);
    }
  }
  if (!boards.length) continue;

  if (lg.kind === "field") {
    for (const b of boards) {
      const t = b.tournaments[0];
      console.log(`  ${b.date}  ${t ? `${t.name} · ${t.status} · ${t.rows.length} golfers · ${t.rows.filter((r) => r.score).length} with a score` : "no tournament"}`);
    }
    continue;
  }

  const events = [...new Map(boards.flatMap((b) => b.events.map((e) => [e.id, { ...e, date: b.date }]))).values()];
  if (lg.fights) {
    // Fight odds come from the core API one fight at a time, as in js/data.js.
    for (const e of events.filter((x) => x.status === "scheduled")) {
      try {
        const o = parseFightOdds(await get(fightOddsUrl(lg, e.cardId, e.id)), e);
        if (o) e.odds = o;
      } catch { /* counted below as a fight without odds */ }
    }
  }
  const by = (s) => events.filter((e) => e.status === s);
  const scheduled = by("scheduled"), live = by("live"), final = by("final");
  const named = events.filter((e) => e.home.name && e.away.name && e.home.id && e.away.id);
  const withOdds = events.filter((e) => e.odds);
  const mlParsed = withOdds.filter((e) => Number.isFinite(e.odds.ml?.home) && Number.isFinite(e.odds.ml?.away));
  const drawParsed = withOdds.filter((e) => Number.isFinite(e.odds.ml?.draw));
  const market = scheduled.filter((e) => winnerProbs(e, lg).source === "market");
  const records = events.filter((e) => e.home.record && e.away.record);
  const scored = [...live, ...final].filter((e) => Number.isFinite(e.home.score) && Number.isFinite(e.away.score));
  const decided = final.filter((e) => e.home.winner !== null || e.away.winner !== null);
  const fair = scheduled.every((e) => Math.abs(winnerMarket(e, lg).options.reduce((s, o) => s + o.p, 0) - 1) < 1e-9);

  console.log(`  events ${events.length} (${scheduled.length} scheduled, ${live.length} live, ${final.length} final, ${events.length - scheduled.length - live.length - final.length} postponed/cancelled)`);
  console.log(`  teams named ${pct(named.length, events.length)} · records ${pct(records.length, events.length)}`);
  console.log(`  odds objects ${withOdds.length} · moneyline parsed ${pct(mlParsed.length, withOdds.length)}${lg.draws ? ` · draw parsed ${pct(drawParsed.length, withOdds.length)}` : ""}`);
  console.log(`  scheduled priced from the market ${pct(market.length, scheduled.length)} (the rest use the records model) · every market fair: ${fair ? "yes" : "NO"}`);
  console.log(`  live/final with scores ${pct(scored.length, live.length + final.length)} · finals with a winner flag ${pct(decided.length, final.length)}`);

  if (named.length < events.length) failures.push(`${lg.id}: ${events.length - named.length} events without both teams`);
  // A book takes the moneyline off a big mismatch ("OFF": seen 2026-12-03
  // on a 37.5-point college game), so one or two odds objects without one is
  // normal; a whole day of them is the parser breaking.
  if (withOdds.length >= 3 && mlParsed.length === 0) failures.push(`${lg.id}: ${withOdds.length} odds objects, no moneyline parsed`);
  else if (withOdds.length && mlParsed.length === 0) notes.push(`${lg.id}: ${withOdds.length} odds object(s) with no moneyline (taken off the board?) — priced by the records model`);
  if (lg.draws && withOdds.length && drawParsed.length === 0) failures.push(`${lg.id}: soccer odds without a draw price`);
  if (scored.length < live.length + final.length) failures.push(`${lg.id}: ${live.length + final.length - scored.length} live/final games without scores`);
  if (!fair) failures.push(`${lg.id}: a market whose chances do not sum to 1`);

  // Pictures. Never a failure: a missing logo or photo leaves the badge as
  // letters on colour, which is how the app looked before it had any. But a
  // drop to zero means ESPN moved `team.logo`, or the image host changed.
  const sides = events.flatMap((e) => [e.home, e.away]);
  const pics = sides.map((s) => s.logo ?? s.photo).filter(Boolean);
  if (sides.length) {
    const tries = await Promise.all(pics.slice(0, lg.fights ? 6 : 2).map((u) => fetch(u).then(
      (r) => (r.ok && /^image\//.test(r.headers.get("content-type") ?? "") ? "ok" : String(r.status)), (e) => e.message)));
    console.log(`  ${lg.fights ? "photos" : "logos"} ${pct(pics.length, sides.length)} · fetched ${tries.filter((t) => t === "ok").length}/${tries.length}${tries.some((t) => t !== "ok") ? ` (${tries.filter((t) => t !== "ok").join(", ")})` : ""}`);
    if (!pics.length) notes.push(`${lg.id}: no ${lg.fights ? "photo" : "logo"} URLs parsed — badges fall back to letters`);
  }
  const odd = events.filter((e) => !["scheduled", "live", "final", "postponed", "cancelled"].includes(e.status));
  if (odd.length) notes.push(`${lg.id}: unmapped statuses ${[...new Set(odd.map((e) => e.detail))].join(", ")}`);
  const et = final.filter((e) => e.extraTime);
  if (et.length) notes.push(`${lg.id}: ${et.length} final(s) flagged as extra time / penalties: ${et.map((e) => `${e.short} (${e.detail})`).join(", ")}`);
}

if (notes.length) console.log(`\nNotes:\n  ${notes.join("\n  ")}`);
if (failures.length) {
  console.log(`\nFAILED:\n  ${failures.join("\n  ")}\n`);
  process.exit(1);
}
console.log("\nEvery league answered and parsed. Read the counts above before trusting that.\n");
