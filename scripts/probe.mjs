#!/usr/bin/env node
/* ============================================================================
 * The ESPN probe:  npm run probe
 *
 * Runs the app's OWN parsers (js/espn.js, js/odds.js, js/props.js — imported,
 * not copied) against live ESPN and prints, per league, how many of each field
 * parsed. It is the one check that can falsify the adapter: the unit tests run
 * on recorded fixtures, which prove the app reads what ESPN sent on the day
 * they were recorded and nothing about what ESPN sends today.
 *
 * Read the COUNTS, not just the exit code. A field that silently parses to
 * nothing — prices that are all null, a box score with no stat keys — is the
 * failure this exists to catch, and it looks healthy from a distance.
 *
 * Needs a machine that can reach site.api.espn.com and
 * sports.core.api.espn.com. Exits 1 on a hard failure: a league that could
 * not be fetched, or events whose teams, prices or final scores did not parse.
 * ========================================================================= */

import { LEAGUES } from "../js/sports.js";
import {
  boardUrl, summaryUrl, rosterUrl, propsUrl, fightOddsUrl, dateKey,
  parseBoard, parseBox, parseRoster, parseFightOdds,
} from "../js/espn.js";
import { winnerProbs, gameMarkets } from "../js/odds.js";
import { buildProps, PROP_TYPES, ANYTIME_TD, baseName } from "../js/props.js";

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
  const spread = withOdds.filter((e) => e.odds.spread), total = withOdds.filter((e) => e.odds.total);
  const market = scheduled.filter((e) => winnerProbs(e, lg).source === "market");
  const records = events.filter((e) => e.home.record && e.away.record);
  const scored = [...live, ...final].filter((e) => Number.isFinite(e.home.score) && Number.isFinite(e.away.score));
  const decided = final.filter((e) => e.home.winner !== null || e.away.winner !== null);
  const fair = scheduled.every((e) => gameMarkets(e, lg).every((m) => Math.abs(m.options.reduce((s, o) => s + o.p, 0) - 1) < 1e-9));

  console.log(`  events ${events.length} (${scheduled.length} scheduled, ${live.length} live, ${final.length} final, ${events.length - scheduled.length - live.length - final.length} postponed/cancelled)`);
  console.log(`  teams named ${pct(named.length, events.length)} · records ${pct(records.length, events.length)}`);
  console.log(`  odds objects ${withOdds.length} · moneyline parsed ${pct(mlParsed.length, withOdds.length)}${lg.draws ? ` · draw parsed ${pct(drawParsed.length, withOdds.length)}` : ""} · spread ${spread.length} · total ${total.length}`);
  console.log(`  scheduled priced from the market ${pct(market.length, scheduled.length)} (the rest use the records model) · every market fair: ${fair ? "yes" : "NO"}`);
  console.log(`  live/final with scores ${pct(scored.length, live.length + final.length)} · finals with a winner flag ${pct(decided.length, final.length)}`);

  if (named.length < events.length) failures.push(`${lg.id}: ${events.length - named.length} events without both teams`);
  if (withOdds.length && mlParsed.length === 0) failures.push(`${lg.id}: ${withOdds.length} odds objects, no moneyline parsed`);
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

  if (!lg.props) continue;
  const defs = PROP_TYPES[lg.sport];

  // A final's box score: does every stat key a prop settles on exist?
  const done = final[0];
  if (done) {
    try {
      const box = parseBox(await get(summaryUrl(lg, done.id)));
      const keys = new Set([...box.values()].flatMap((p) => Object.keys(p.stats)));
      const wanted = [...new Set(Object.values(defs).flatMap((d) => d.stat))];
      const missing = wanted.filter((k) => !keys.has(k));
      console.log(`  box score (${done.short}): ${box.size} players, ${[...box.values()].filter((p) => p.played).length} played · prop stat keys present ${wanted.length - missing.length}/${wanted.length}`);
      if (!box.size) failures.push(`${lg.id}: box score for ${done.id} parsed empty`);
      if (missing.length) failures.push(`${lg.id}: box score lacks ${missing.join(", ")} — those props could never settle`);
    } catch (err) {
      failures.push(`${lg.id} box score: ${err.message}`);
    }
  } else {
    console.log("  box score: no final in range to read");
  }

  // Props for the first priced game: which type names ESPN uses today.
  const next = scheduled.find((e) => e.odds);
  if (!next) { console.log("  props: no priced upcoming game in range"); continue; }
  try {
    const provider = next.odds.providerId ?? "100";
    const first = await get(propsUrl(lg, next.id, provider, 1));
    const pages = Math.min(4, Number(first.pageCount) || 1);
    const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => get(propsUrl(lg, next.id, provider, i + 2))));
    const items = [first, ...rest].flatMap((r) => r.items ?? []);
    const names = new Map();
    for (const it of items) { const n = baseName(it.type?.name); names.set(n, (names.get(n) ?? 0) + 1); }
    const [home, away] = await Promise.all([next.home.id, next.away.id].map((id) => get(rosterUrl(lg, id)).then(parseRoster).catch(() => new Map())));
    const players = buildProps(items, lg.sport, { home, away });
    const offered = players.reduce((s, p) => s + p.markets.length, 0);
    const seen = Object.keys(defs).filter((n) => names.has(n));
    const unseen = Object.keys(defs).filter((n) => !names.has(n));
    const ignoredTotals = [...names.keys()].filter((n) => /^Total /.test(n) && !defs[n]);
    console.log(`  props (${next.short}): ${items.length} items on ${pages} page(s) · ${players.length} players with ${offered} markets · rosters ${home.size}+${away.size}`);
    console.log(`    types the app reads, seen today ${seen.length}/${Object.keys(defs).length}${unseen.length ? `  — not listed today: ${unseen.join("; ")}` : ""}`);
    if (lg.sport === "football") console.log(`    "${ANYTIME_TD}" entries: ${names.get(ANYTIME_TD) ?? 0}`);
    if (ignoredTotals.length) console.log(`    other "Total …" types ESPN lists (not offered): ${ignoredTotals.join("; ")}`);
    if (items.length && !players.length) failures.push(`${lg.id}: ${items.length} prop items, no players built`);
    if (players.length && players.every((p) => p.name === p.id)) failures.push(`${lg.id}: no prop player names resolved from rosters`);
  } catch (err) {
    failures.push(`${lg.id} props: ${err.message}`);
  }
}

if (notes.length) console.log(`\nNotes:\n  ${notes.join("\n  ")}`);
if (failures.length) {
  console.log(`\nFAILED:\n  ${failures.join("\n  ")}\n`);
  process.exit(1);
}
console.log("\nEvery league answered and parsed. Read the counts above before trusting that.\n");
