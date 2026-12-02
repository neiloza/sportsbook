/* ============================================================================
 * data.js — what the screens ask for, in this app's shapes: a league's
 * board for a day, a game's box score, a game's player props.
 *
 * A short in-memory cache sits in front of api.js so that switching tabs,
 * reopening a game, and the settlement loop asking for the board the Games
 * screen just drew all cost one request, not three. `fresh: true` skips it.
 * ========================================================================= */

import { getJson } from "./api.js";
import {
  boardUrl, summaryUrl, rosterUrl, propsUrl, fightOddsUrl,
  parseBoard, parseBox, parseRoster, parseFightOdds,
} from "./espn.js";
import { buildProps } from "./props.js";

const mem = new Map();   // url → { fetched, value }

async function load(url, ttl, opts) {
  if (!url) return { data: null, stale: false, at: null, error: new Error("bad id") };
  const hit = mem.get(url);
  if (hit && Date.now() - hit.fetched < ttl && !hit.value.stale) return hit.value;
  const value = await getJson(url, opts);
  if (value.data && !value.stale) mem.set(url, { fetched: Date.now(), value });
  return value;
}

/** Forget everything cached in memory (pull-to-refresh, "Refresh" button). */
export function dropMemory() {
  mem.clear();
}

/**
 * A league's board for a day ("YYYYMMDD"). Resolves to
 * { ok, events, tournaments, stale, at }. `ok: false` means nothing at all
 * came back — not even an offline copy.
 */
export async function loadBoard(lg, date, { fresh = false } = {}) {
  const r = await load(boardUrl(lg, date), fresh ? 0 : 30_000);
  if (!r.data) return { ok: false, events: [], tournaments: [], stale: false, at: null };
  const parsed = parseBoard(r.data, lg);
  if (lg.fights) await attachFightOdds(lg, parsed.events);
  return { ok: true, ...parsed, stale: r.stale, at: r.at };
}

/* The UFC scoreboard has no odds; each fight's are one small request to the
 * core API. Only fights not yet started are asked about. A failure leaves
 * the fight on the records model, never without a price. Not stored for
 * offline: offline, the board is stale and takes no bets anyway. */
async function attachFightOdds(lg, events) {
  const pre = events.filter((e) => e.status === "scheduled");
  await Promise.all(pre.map(async (e) => {
    const r = await load(fightOddsUrl(lg, e.cardId, e.id), 5 * 60_000, { store: false });
    const odds = r.data ? parseFightOdds(r.data, e) : null;
    if (odds) e.odds = odds;
  }));
}

/** A finished game's box score as Map(athleteId → { played, stats }), or
 *  null if it could not be fetched. Never cached for offline: it is only
 *  read to settle, and settling on an offline copy would be fine but
 *  settling on a half-finished one is not. */
export async function loadBox(lg, eventId) {
  const r = await load(summaryUrl(lg, eventId), 60_000, { store: false });
  if (!r.data || r.stale) return null;
  const box = parseBox(r.data);
  return box.size ? box : null;
}

async function loadRoster(lg, teamId) {
  const r = await load(rosterUrl(lg, teamId), 6 * 3600_000);
  return r.data ? parseRoster(r.data) : new Map();
}

/**
 * Player props for a game: { ok, players, stale }. ESPN pages the prop
 * list (a single NFL game had 1,591 entries over two pages, ~900 KB), so
 * this is only ever called when someone opens the props section, and is
 * never stored for offline: a prop line from the cache must not take a bet.
 */
export async function loadProps(lg, ev) {
  const provider = ev.odds?.providerId ?? "100";
  const first = await load(propsUrl(lg, ev.id, provider, 1), 5 * 60_000, { store: false });
  if (!first.data) return { ok: false, players: [], stale: false };
  const pages = Math.min(4, Number(first.data.pageCount) || 1);
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) =>
    load(propsUrl(lg, ev.id, provider, i + 2), 5 * 60_000, { store: false })));
  const items = [first, ...rest].flatMap((r) => r.data?.items ?? []);
  const [home, away] = await Promise.all([loadRoster(lg, ev.home.id), loadRoster(lg, ev.away.id)]);
  return { ok: true, players: buildProps(items, lg.sport, { home, away }), stale: false };
}
