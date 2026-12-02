/* ============================================================================
 * store.js — the user's data, on the user's device.
 *
 * Two things this module exists to enforce:
 *
 * 1. ONE namespaced, versioned key: "<app>:v1". When the shape changes
 *    incompatibly you bump the version and add a migration; you never
 *    silently reinterpret old bytes as new ones. Forest carries live
 *    migrations for five prior versions of its store and has never lost a
 *    user's forest.
 *
 * 2. EVERY access is guarded. A disabled store (Safari private mode), a quota
 *    error, or corrupt JSON must never be able to crash the app. Reads fall
 *    back to a default; writes silently no-op. The `typeof window` guards are
 *    there so the same module can be imported during SSR.
 * ========================================================================= */

import { newWallet, START_GOLD } from "./wallet.js";

/* The app's INTERNAL id, not its name. The app was called Sportsbook and is
 * now Sports King (2026-12-02); this stays "sportsbook" on purpose. It is the
 * storage key and the id inside every backup file, so changing it would
 * strand everyone's gold and bets and make every old backup unrestorable.
 * Same for the cache names in sw.js and the install flag in install.js. */
const APP = "sportsbook";
const VERSION = 2;
export const STORAGE_KEY = `${APP}:v${VERSION}`;

/* Saves written under an older key, read only when the current key is
 * genuinely absent (CLAUDE.md, The store). The version is part of the key,
 * so every bump adds the previous key here. The old key is left in place,
 * never deleted: it is the only copy if the new one ever turns out bad. */
const LEGACY_KEYS = [`${APP}:v1`];

const HISTORY_START = (now) => [[now, START_GOLD]];

/* The shape of a brand-new user. Keep it a function, not a shared object —
 * a shared default gets mutated by the first thing that touches it. */
function defaultState(now = Date.now()) {
  return {
    v: VERSION,
    createdAt: now,
    settings: {
      // `sound` is unused but kept: the kit's smoke test round-trips it to
      // prove the store works, and a key nobody reads costs nothing.
      sound: true,
      league: "all",      // Games tab filter chip: "all" or a league id
      hidden: [],         // league ids switched off in Settings. A list of
                          // what is OFF, so a league added later is on.
      stake: 10,          // the stake the bet slip opens with
    },
    /* Gold, the run, the peaks. See js/wallet.js for every rule. */
    wallet: newWallet(now),
    /* bet id -> bet. A bet carries everything needed to draw it (labels,
     * the locked price, the final line) so history never refetches. */
    bets: {},
    /* [time, gold] after every change, for the chart. Capped in wallet.js. */
    history: HISTORY_START(now),
  };
}

/* ---------------------------------------------------------------------------
 * Migrations. Keyed by the version being migrated FROM. Each returns the next
 * version's shape. They chain, so a v1 save walks all the way to current.
 *
 * Add one every time you bump VERSION. Deleting an old migration strands
 * anyone who has not opened the app since — which, for a local-first app with
 * no backup, means losing their data permanently.
 * ------------------------------------------------------------------------- */
const MIGRATIONS = {
  /* v1 was the pick'em / fantasy app (favorites, picks, a squad handle).
   * None of it means anything to the gold game, and it never shipped to a
   * real device, so v2 starts everyone on a fresh 100-gold wallet. The one
   * setting that still means the same thing is kept. */
  1: (old, now = Date.now()) => {
    const d = defaultState(now);
    return { ...d, createdAt: old.createdAt ?? d.createdAt, settings: { ...d.settings, sound: old.settings?.sound ?? true } };
  },
};

function migrate(data, now) {
  let state = data;
  while (state.v < VERSION && MIGRATIONS[state.v]) {
    state = MIGRATIONS[state.v](state, now);
  }
  // A save from a FUTURE version (user opened a newer deploy on another
  // device, then an older cached one here) is not migratable. Leave it alone
  // rather than corrupting it — worst case this session runs on defaults.
  if (state.v !== VERSION) return null;
  return state;
}

/** For the unit tests: migrate a parsed save without touching storage. */
export function migrateForTest(data, now) {
  const m = migrate(data, now);
  return m ? normalise(m) : null;
}

/* --- raw, guarded primitives --------------------------------------------- */

export function readString(key) {
  if (typeof window === "undefined") return null;
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writeString(key, value) {
  if (typeof window === "undefined") return;
  try { localStorage.setItem(key, value); } catch { /* store unavailable */ }
}

export function readFlag(key) {
  return readString(key) === "1";
}

export function writeFlag(key, value = true) {
  if (typeof window === "undefined") return;
  try {
    if (value) localStorage.setItem(key, "1");
    else localStorage.removeItem(key);
  } catch { /* store unavailable */ }
}

/* --- the app's state ------------------------------------------------------ */

export function loadState() {
  let raw = readString(STORAGE_KEY);
  // An older key, only when the current one is genuinely absent.
  for (const k of LEGACY_KEYS) { if (raw) break; raw = readString(k); }
  if (!raw) return defaultState();

  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return defaultState();  // corrupt JSON — start clean rather than crash
  }

  if (!parsed || typeof parsed !== "object") return defaultState();
  if (typeof parsed.v !== "number") return defaultState();

  const migrated = migrate(parsed, Date.now());
  if (!migrated) return defaultState();

  // Merge over the defaults so a field added since this save was written
  // exists rather than being undefined at every read site.
  return normalise(migrated);
}

/* Spread the defaults UNDER the stored state (CLAUDE.md invariant), one
 * level deeper for the objects whose keys the app reads directly, so a field
 * added to `settings` or `wallet` exists on an old save instead of being
 * undefined at every read site. */
function normalise(saved) {
  const d = defaultState();
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const settings = { ...d.settings, ...obj(saved.settings) };
  if (!Array.isArray(settings.hidden)) settings.hidden = [];
  const wallet = { ...d.wallet, ...obj(saved.wallet) };
  if (!Number.isFinite(wallet.gold) || wallet.gold < 0) wallet.gold = 0;
  return {
    ...d,
    ...saved,
    v: VERSION,
    settings,
    wallet,
    bets: obj(saved.bets),
    history: Array.isArray(saved.history) && saved.history.length ? saved.history : d.history,
  };
}

/** A brand-new state: what "Start over" in Settings writes. */
export function freshState() {
  return defaultState();
}

export function saveState(state) {
  writeString(STORAGE_KEY, JSON.stringify(state));
}

/* ---------------------------------------------------------------------------
 * Ask the browser not to evict this data.
 *
 * What this does and does not buy you, because the difference matters:
 *
 *   DOES  — exempt the origin from automatic eviction when the device is
 *           short on space. Chrome generally grants this to an installed PWA
 *           without being asked, but "generally" is not a guarantee and
 *           asking costs three lines.
 *
 *   DOES NOT — survive a user deliberately clearing site data. On iOS an
 *           installed app has its own container, so clearing Safari's history
 *           leaves it alone; on Android an installed PWA shares origin
 *           storage with Chrome, so "clear cookies and site data" takes it.
 *           Nothing here changes that.
 *
 *   DOES NOT — survive deleting the app, switching phones, or losing the
 *           device.
 *
 * So this is a floor, not a safety net. The safety net is exportState() below,
 * and this function existing is not a reason to skip it.
 * ------------------------------------------------------------------------- */
export async function requestPersistence() {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
  try {
    if (await navigator.storage.persisted?.()) return true;
    return await navigator.storage.persist();
  } catch {
    return false;  // unsupported or blocked — nothing to do about it
  }
}

/* Export/import, so taste/progress data survives a device switch or a cache
 * clear. A local-first app with no export is one "clear browsing data" away
 * from losing everything the user built — worth the twenty lines. */
export function exportState(state) {
  return JSON.stringify({ app: APP, v: VERSION, exportedAt: Date.now(), state }, null, 2);
}

export function importState(json) {
  try {
    const parsed = JSON.parse(json);
    if (!parsed || parsed.app !== APP) return null;
    const migrated = migrate(parsed.state, Date.now());
    return migrated ? normalise(migrated) : null;
  } catch {
    return null;
  }
}
