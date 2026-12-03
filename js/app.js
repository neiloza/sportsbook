/* ============================================================================
 * app.js — Sports King starts here.
 *
 * Owns the one `ctx` object every view receives: the state and persist(),
 * the leagues the user has switched on, the detail sheet, the gold pill in
 * the topbar, and the settlement loop. Views never import each other; they
 * talk through ctx, so a tab can be rewritten without touching the others.
 *
 * Everything lives on this phone. There are no accounts, no server and no
 * writes to any network: the only requests the app makes are reads of
 * ESPN's public scores, odds and box scores.
 * ========================================================================= */

import { initTabs, initSheets, showView, openSheet, closeSheet, toast } from "./ui.js";
import { goldBar } from "./dom.js";
import { initInstall } from "./install.js";
import { loadState, saveState, requestPersistence } from "./store.js";
import { LEAGUES } from "./sports.js";
import { openBets } from "./wallet.js";
import { settleOpen, settleSummary, due } from "./settle.js";
import { fmtGold } from "./format.js";
import { createGamesView } from "./views/games.js";
import { createBetsView } from "./views/bets.js";
import { createRecordView } from "./views/record.js";
import { createSettingsView } from "./views/settings.js";
import { createGameSheet } from "./views/game.js";

let state = loadState();

function persist() {
  saveState(state);
  refreshGold();
}

function refreshGold() {
  const n = document.getElementById("gold-amount");
  if (n) n.textContent = fmtGold(state.wallet.gold);
  const riding = openBets(state.bets).reduce((s, b) => s + b.stake, 0);
  document.getElementById("gold-btn")?.setAttribute("aria-label",
    `${fmtGold(state.wallet.gold)} gold${riding ? `, ${fmtGold(riding)} riding on open bets` : ""}. Open your record.`);
}

/* --- the context every view gets ------------------------------------------ */

let activeView = "games";
let detailOnClose = null;

const ctx = {
  get state() { return state; },
  persist,
  toast,

  /** The leagues switched on in Settings, in registry order. */
  leagues: () => LEAGUES.filter((l) => !state.settings.hidden.includes(l.id)),
  isActive: (name) => activeView === name,

  openDetail(title, content, onClose) {
    document.getElementById("detail-title").textContent = title;
    document.getElementById("detail-body").replaceChildren(content);
    detailOnClose = onClose ?? null;
    openSheet("detail-sheet");
  },
  setDetailTitle(title) {
    document.getElementById("detail-title").textContent = title;
  },
  closeDetail() {
    closeSheet("detail-sheet");
    fireDetailClose();
  },
  detailOpen: () => !document.getElementById("detail-sheet").hidden,

  refreshActive() {
    views[activeView]?.render();
  },

  replaceState(next) {
    state = next;
    persist();
    ctx.refreshActive();
  },

  /** Settle what can be settled now; resolves to the number settled.
   *  settleNow says so even when nothing settled (a button press);
   *  settleQuiet only speaks when something did (a background refresh). */
  settleNow: () => runSettle(true),
  settleQuiet: () => runSettle(false),

  showBuildNumber,
  openGame: (...a) => gameSheet.open(...a),
  openTournament: (...a) => gameSheet.openTournament(...a),
};

function fireDetailClose() {
  const fn = detailOnClose;
  detailOnClose = null;
  try { fn?.(); } catch { /* a close hook must never break the sheet */ }
  // A bet placed in the sheet changes what the view underneath should show.
  try { views[activeView]?.refreshBets?.(); } catch { /* cosmetic */ }
}

const gameSheet = createGameSheet(ctx);
const views = {
  games: createGamesView(ctx),
  bets: createBetsView(ctx),
  record: createRecordView(ctx),
  settings: createSettingsView(ctx),
};

/* --- settlement ------------------------------------------------------------
 * Runs at launch, whenever the app comes back to the foreground, and every
 * two minutes while it is open with a bet that could be over. One run at a
 * time: two overlapping runs would both see a bet as open and both pay it
 * (settleBet refuses the second, but there is no reason to race). */

let settling = null;

function runSettle(announceNone = false) {
  settling ??= (async () => {
    try {
      const { settled, refilled } = await settleOpen(state);
      if (settled.length || refilled) {
        persist();
        if (activeView !== "settings" && !ctx.detailOpen()) ctx.refreshActive();
      }
      if (refilled) toast("Out of gold — here's a fresh 100. New run!", 4000);
      else if (settled.length) toast(settleSummary(settled), 3600);
      else if (announceNone) toast(openBets(state.bets).length ? "Nothing finished yet." : "No open bets.");
      return settled.length;
    } catch {
      return 0;
    } finally {
      settling = null;
    }
  })();
  return settling;
}

function settleLoop() {
  setInterval(() => {
    if (document.visibilityState !== "visible") return;
    if (openBets(state.bets).some((b) => due(b, Date.now()))) runSettle();
  }, 120_000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") runSettle();
  });
}

function boot() {
  // Ask to be exempt from automatic eviction. Fire-and-forget.
  requestPersistence();

  // Every view renders on arrival and may stop timers on departure.
  document.addEventListener("view:change", (e) => {
    const next = e.detail.name;
    if (next !== activeView) views[activeView]?.leave?.();
    activeView = next;
    views[next]?.render();
  });

  initSheets();
  // The kit's sheets close from ui.js; the detail sheet's close hook runs
  // whichever way it was closed (✕, backdrop, Escape).
  const detail = document.getElementById("detail-sheet");
  new MutationObserver(() => { if (detail.hidden) fireDetailClose(); })
    .observe(detail, { attributes: true, attributeFilter: ["hidden"] });

  initTabs("games");
  // Settings is a view with no tab: showView() clears every tab's active
  // state, which is correct — you are not on any of the three.
  document.getElementById("settings-btn")?.addEventListener("click", () => showView("settings"));
  document.getElementById("gold-btn")?.addEventListener("click", () => showView("record"));
  initInstall({ onInstalled: () => toast("Sports King is on your home screen.") });
  document.querySelector("#gold-btn .gold-slot")?.replaceChildren(goldBar());
  refreshGold();

  /* NOT awaited: the app paints and is usable before — and whether or not —
   * ESPN answers. */
  runSettle();
  settleLoop();

  // Register the worker after `load` so it never competes with first paint.
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
}

/*
 * The build number, read from the service worker's CACHE name rather than
 * from a constant. A page served from a stale cache then reports the STALE
 * number, which is the whole point: a screenshot has to be able to date
 * itself (setup/LESSONS.md P3). Before the worker has installed there is no
 * cache yet, so it says "not installed" rather than guessing.
 */
async function showBuildNumber() {
  const node = document.getElementById("build-number");
  if (!node || !("caches" in window)) return;
  try {
    const keys = await caches.keys();
    const mine = keys.filter((k) => /^sportsbook-v\d+$/.test(k)).sort((a, b) => Number(a.slice(12)) - Number(b.slice(12)));
    node.textContent = mine.length ? mine[mine.length - 1].replace("sportsbook-", "") : "not installed";
  } catch {
    node.textContent = "unknown";
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}

export { state, persist };
