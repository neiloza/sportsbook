/* ============================================================================
 * data.js — what the screens ask for, in this app's shapes: a league's
 * board for a day, and a finished game's box score (which only a player-prop
 * bet placed before 2026-12-03 still needs, to settle).
 *
 * A short in-memory cache sits in front of api.js so that switching tabs,
 * reopening a game, and the settlement loop asking for the board the Games
 * screen just drew all cost one request, not three. `fresh: true` skips it.
 * ========================================================================= */

import { getJson } from "./api.js";
import { boardUrl, summaryUrl, fightOddsUrl, parseBoard, parseBox, parseFightOdds } from "./espn.js";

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
