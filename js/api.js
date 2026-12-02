/* ============================================================================
 * api.js — every network read the app makes. There are no writes: nothing
 * about the user ever leaves the phone.
 *
 * Three behaviours this module exists to guarantee:
 *
 * 1. THE APP NEVER WAITS FOREVER. Every request has a 20 s deadline
 *    (LESSONS 8.3): on one bar of signal a fetch can hang rather than fail,
 *    and a spinner that never resolves reads as a broken app.
 *
 * 2. LAST GOOD ANSWER, SHOWN AS OLD. Reads are network-first; on failure the
 *    last successful response for the same URL comes back from the
 *    `sportsbook-data` cache with `stale: true`, and the screen says
 *    "as of 2:32 PM · offline". A failed request is never cached, and
 *    neither is an empty answer (LESSONS 8.5) — "the network failed" must
 *    not turn into "there are no games".
 *
 * 3. A STALE ANSWER NEVER PRICES A BET. Callers get `stale` and the bet slip
 *    refuses to take a stake on a price that came from the cache: an old
 *    line is a free look at a result the market has already moved on.
 *
 * The data cache is written from the PAGE, not the service worker, because
 * ESPN is cross-origin and the worker deliberately ignores cross-origin
 * requests. sw.js's activate handler must spare `sportsbook-data`, or every
 * deploy would wipe the offline copy.
 * ========================================================================= */

export const DATA_CACHE = "sportsbook-data";
const TIMEOUT_MS = 20_000;
const CACHE_MAX = 150;   // boards for ~2 weeks of browsing; oldest go first
const FETCHED_AT = "x-sb-fetched-at";

function withTimeout(ms) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  return { signal: ctl.signal, done: () => clearTimeout(timer) };
}

async function openCache() {
  try { return await caches.open(DATA_CACHE); } catch { return null; }
}

function isEmptyAnswer(body) {
  if (!body || typeof body !== "object") return true;
  for (const k of ["events", "items", "athletes"]) {
    if (Array.isArray(body[k])) return body[k].length === 0;
  }
  return false;
}

async function prune(cache) {
  try {
    const keys = await cache.keys();
    for (const k of keys.slice(0, Math.max(0, keys.length - CACHE_MAX))) await cache.delete(k);
  } catch { /* best effort */ }
}

/**
 * GET JSON. Resolves to { data, stale, at, error } and never rejects: every
 * caller renders something either way. `store: false` skips the offline
 * copy, for big answers that are only useful fresh (prop lines).
 */
export async function getJson(url, { store = true } = {}) {
  const t = withTimeout(TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: t.signal, credentials: "omit", cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    const data = JSON.parse(text);
    const at = Date.now();
    if (store && !isEmptyAnswer(data)) {
      const cache = await openCache();
      if (cache) {
        cache.put(url, new Response(text, { headers: { "content-type": "application/json", [FETCHED_AT]: String(at) } }))
          .then(() => prune(cache)).catch(() => {});
      }
    }
    return { data, stale: false, at, error: null };
  } catch (err) {
    const cache = await openCache();
    const hit = await cache?.match(url).catch(() => null);
    if (hit) {
      try {
        const at = Number(hit.headers.get(FETCHED_AT)) || null;
        return { data: await hit.json(), stale: true, at, error: err };
      } catch { /* fall through */ }
    }
    return { data: null, stale: false, at: null, error: err };
  } finally {
    t.done();
  }
}
