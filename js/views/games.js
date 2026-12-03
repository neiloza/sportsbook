/* ============================================================================
 * Games — the home tab. A day's games for every league switched on, live
 * first in each league, with the winner prices right on the card. Tap a
 * price to start a bet on it; tap the game for every market.
 *
 * Each league is its own request and its own section, drawn the moment its
 * answer arrives, so one slow league never holds up the rest. While any
 * game on screen is live, its league refreshes every 30 seconds — quietly,
 * section by section, without blanking the screen.
 * ========================================================================= */

import { el, mount, eventCard, priceButton, asOf, emptyState, loading, offlineState, goldBar } from "../dom.js";
import { loadBoard } from "../data.js";
import { dateKey } from "../espn.js";
import { gameMarkets } from "../odds.js";
import { started, openBets } from "../wallet.js";
import { dayLabel, shiftKey, fmtGold } from "../format.js";
import { league } from "../sports.js";

const LIVE_REFRESH_MS = 30_000;
const STATUS_ORDER = { live: 0, scheduled: 1, postponed: 2, final: 3, cancelled: 4 };

export function createGamesView(ctx) {
  const root = document.getElementById("view-games");
  let seq = 0;
  let day = null;          // "YYYYMMDD"; session-only, every launch opens on today
  let timer = null;

  const today = () => dateKey(new Date());

  function render() {
    const my = ++seq;
    clearTimeout(timer);
    day ??= today();
    const chosen = ctx.state.settings.league;
    const shown = ctx.leagues();
    const leagues = chosen === "all" ? shown : shown.filter((l) => l.id === chosen);
    if (!leagues.length) { ctx.state.settings.league = "all"; return render(); }

    const body = el("div", { class: "league-sections" });
    mount(root, chips(shown, chosen), dates(), body);

    const sections = leagues.map((lg) => {
      const sec = el("section", { class: "section league-section", dataset: { league: lg.id } }, [
        el("h2", { class: "section-head" }, [el("span", { "aria-hidden": "true" }, `${lg.emoji} `), lg.name]),
        loading(),
      ]);
      body.append(sec);
      return { lg, sec };
    });

    let pending = sections.length, anyGames = false, anyOk = false;
    const failed = [];
    sections.forEach(({ lg, sec }) => {
      loadBoard(lg, day).then((board) => {
        if (my !== seq) return;
        const has = fill(sec, lg, board);
        anyGames ||= has;
        anyOk ||= board.ok;
        if (!board.ok) failed.push(lg);
        if (--pending === 0) finish(my, body, leagues, anyGames, anyOk, failed);
      });
    });
  }

  /* All sections answered: say so if the day is empty, and schedule the
   * live refresh if anything on screen is in progress. */
  function finish(my, body, leagues, anyGames, anyOk, failed) {
    if (!anyOk) return mount(body, offlineState(render));
    // Leagues that failed with nothing saved collapse into ONE line: offline,
    // a section per league saying "couldn't load" buries the games that did.
    const note = failed.length
      ? el("p", { class: "fine load-note" }, [
        `Couldn't reach ESPN for ${failed.map((l) => l.short).sort().join(", ")}. `,
        el("button", { class: "linkish", type: "button", onclick: render }, "Try again"),
      ])
      : null;
    if (!anyGames) {
      const which = leagues.length === 1 ? leagues[0].name : "";
      mount(body, note, emptyState(`No ${which ? `${which} ` : ""}games ${dayLabel(day, today()) === "Today" ? "today" : "this day"}`,
        "Try another day from the strip above."));
      return;
    }
    if (note) body.prepend(note);
    scheduleLive(my);
  }

  function scheduleLive(my) {
    clearTimeout(timer);
    if (!root.querySelector(".event-card.is-live")) return;
    timer = setTimeout(async () => {
      if (my !== seq || !ctx.isActive("games") || document.visibilityState !== "visible") return scheduleLive(my);
      const secs = [...root.querySelectorAll(".league-section")].filter((s) => s.querySelector(".is-live"));
      await Promise.all(secs.map(async (sec) => {
        const lg = league(sec.dataset.league);
        const board = await loadBoard(lg, day, { fresh: true });
        if (my === seq && board.ok && !board.stale) fill(sec, lg, board);
      }));
      if (my === seq) { scheduleLive(my); ctx.settleQuiet(); }
    }, LIVE_REFRESH_MS);
  }

  /** Draw one league's answer into its section. Returns whether it had
   *  anything to show; an empty league removes its own section. */
  function fill(sec, lg, board) {
    const head = sec.querySelector(".section-head");
    if (!board.ok) { sec.remove(); return false; }   // named in finish()'s one line
    if (!board.events.length && !board.tournaments.length) { sec.remove(); return false; }
    const events = [...board.events].sort((a, b) =>
      STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || String(a.start).localeCompare(String(b.start)));
    mount(sec, head,
      asOf(board.at, board.stale),
      board.tournaments.map((t) => tournamentCard(t)),
      events.length ? el("div", { class: "card-list" }, groupCards(events, lg, board)) : null);
    return true;
  }

  /* A UFC card lists its fights under the card's name. */
  function groupCards(events, lg, board) {
    if (!lg.fights) return events.map((e) => gameCard(e, lg, board));
    const out = [];
    let card = null;
    for (const e of events) {
      if (e.card !== card) { card = e.card; out.push(el("h3", { class: "sub-head" }, card)); }
      out.push(gameCard(e, lg, board));
    }
    return out;
  }

  function gameCard(ev, lg, board) {
    const open = () => ctx.openGame(ev, lg, { date: day, stale: board.stale, at: board.at });
    const mine = openBets(ctx.state.bets).filter((b) => b.event === ev.id && b.league === lg.id);
    const canBet = !started(ev, Date.now()) && !board.stale;
    let extra = null;
    if (canBet) {
      const ml = gameMarkets(ev, lg)[0];
      extra = el("div", { class: `odds-strip${ml.options.length === 3 ? " three" : ""}` }, ml.options.map((o) =>
        priceButton(o, { compact: true, onPick: (opt) => ctx.openGame(ev, lg, { date: day, stale: board.stale, at: board.at, select: { market: "ml", pick: opt.pick } }) })));
    }
    const riding = mine.length ? ridingLine(mine) : null;
    return eventCard(ev, { onOpen: open, sub: ev.vs && ev.bout ? ev.bout : null, extra: [extra, riding].some(Boolean) ? el("div", {}, [extra, riding]) : null });
  }

  function tournamentCard(t) {
    const top = t.rows.slice(0, 5);
    return el("button", { class: "tourney-card", type: "button", onclick: () => ctx.openTournament(t) }, [
      el("div", { class: "tourney-head" }, [
        el("span", { class: "tourney-name" }, t.name),
        el("span", { class: "event-status" }, t.detail || t.status),
      ]),
      el("ol", { class: "tourney-top" }, top.map((r) => el("li", {}, [
        el("span", { class: "tourney-pos" }, String(r.order)),
        el("span", { class: "tourney-player" }, r.name),
        el("span", { class: "tourney-score" }, r.score),
      ]))),
    ]);
  }

  /* --- filters ------------------------------------------------------------ */

  function chips(shown, chosen) {
    const chip = (id, text) => el("button", {
      class: `chip${chosen === id ? " active" : ""}`,
      type: "button",
      "aria-pressed": chosen === id ? "true" : "false",
      onclick: () => { ctx.state.settings.league = id; ctx.persist(); render(); },
    }, text);
    return el("div", { class: "scroll-row", role: "group", "aria-label": "League" },
      [chip("all", "All"), ...shown.map((l) => chip(l.id, l.short))]);
  }

  function dates() {
    const t = today();
    const keys = [-1, 0, 1, 2, 3, 4, 5, 6].map((n) => shiftKey(t, n));
    if (!keys.includes(day)) keys.push(day);
    return el("div", { class: "scroll-row date-strip", role: "group", "aria-label": "Day" }, keys.map((k) => el("button", {
      class: `date-btn${k === day ? " active" : ""}`,
      type: "button",
      "aria-pressed": k === day ? "true" : "false",
      onclick: () => { day = k; render(); },
    }, dayLabel(k, t))));
  }

  function ridingLine(mine) {
    return el("p", { class: "event-riding" }, [goldBar(), ` ${mine.length} bet${mine.length === 1 ? "" : "s"} · ${fmtGold(mine.reduce((s, b) => s + b.stake, 0))} gold riding`]);
  }

  /* After a bet is placed in the game sheet, the cards underneath must show
   * it. Patched in place rather than by render(): a render refetches and
   * rebuilds every section, which collapses the list for a frame and throws
   * away the scroll position the person had when they opened the game. */
  function refreshBets() {
    const open = openBets(ctx.state.bets);
    for (const card of root.querySelectorAll(".event-card[data-event-id]")) {
      const lg = card.closest(".league-section")?.dataset.league;
      const mine = open.filter((b) => b.event === card.dataset.eventId && b.league === lg);
      const old = card.querySelector(".event-riding");
      const next = mine.length ? ridingLine(mine) : null;
      if (old && next) old.replaceWith(next);
      else if (old) old.remove();
      else if (next) card.append(next);
    }
  }

  function leave() {
    clearTimeout(timer);
  }

  return { render, leave, refreshBets };
}
