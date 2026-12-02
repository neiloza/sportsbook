/* ============================================================================
 * The game sheet: every market on one game, player props, your bets on it,
 * and the bet slip. Opens from any card on the Games tab. Golf tournaments
 * open a leaderboard here instead.
 *
 * A bet can only be placed on a price that is FRESH: fetched from ESPN (not
 * the offline copy) within the last 15 minutes, for a game that has not
 * started by either ESPN's status or this phone's clock. An old price is a
 * free look at a line the market has already moved off — which would turn
 * "how good are my predictions" into "how good is my timing".
 * ========================================================================= */

import { el, mount, eventCard, priceButton, emptyState, loading, resultTag, statTable } from "../dom.js";
import { loadBoard, loadProps } from "../data.js";
import { gameMarkets, betLabel } from "../odds.js";
import { placeBet, whyNot, started, MIN_STAKE } from "../wallet.js";
import { kickoffLabel, asOfLabel, fmtGold, fmtMult, fmtPct, fmtSigned } from "../format.js";

const FRESH_MS = 15 * 60_000;

export function createGameSheet(ctx) {
  let cur = null;
  let body = null;

  function open(ev, lg, { date, stale = false, at = null, select = null } = {}) {
    cur = { ev, lg, date, stale, at, sel: null, props: null, propsOpen: false };
    body = el("div", { class: "game-sheet" });
    ctx.openDetail(ev.short, body, () => { cur = null; });
    if (select) {
      const m = gameMarkets(ev, lg).find((x) => x.key === select.market);
      const o = m?.options.find((x) => x.pick === select.pick);
      if (m && o && canBet()) cur.sel = gameSelection(m, o);
    }
    draw();
  }

  function canBet() {
    const { ev, stale, at } = cur;
    return !started(ev, Date.now()) && !stale && Number.isFinite(at) && Date.now() - at < FRESH_MS;
  }

  function gameSelection(m, o) {
    return {
      id: `${m.key}:${o.pick}`,
      market: m.key, pick: o.pick, line: o.line ?? null, p: o.p, dec: o.dec,
      label: betLabel(cur.ev, cur.lg, m, o),
    };
  }

  function propSelection(player, m, o) {
    const unit = m.key === "td" ? "TD" : m.label.toLowerCase();
    return {
      id: `${player.id}:${m.key}:${o.pick}`,
      market: m.key === "td" ? "td" : "prop", pick: o.pick, line: o.line ?? null, p: o.p, dec: o.dec,
      label: m.key === "td" ? `${player.name} scores a touchdown` : `${player.name} ${o.pick} ${o.line} ${unit}`,
      prop: { athlete: player.id, name: player.name, stat: m.stat, unit },
    };
  }

  function select(sel) {
    cur.sel = cur.sel?.id === sel.id ? null : sel;
    draw();
    if (cur.sel) body.querySelector(".bet-slip input")?.focus({ preventScroll: true });
  }

  /* --- drawing ------------------------------------------------------------ */

  function draw() {
    if (!cur) return;
    const { ev, lg } = cur;
    const betting = canBet();
    const scroll = body.parentElement?.scrollTop ?? 0;
    mount(body,
      eventCard(ev),
      el("p", { class: "fine game-meta" }, [
        ev.bout ? `${ev.bout} · ` : "",
        ev.status === "scheduled" ? kickoffLabel(ev.start) : "",
        ev.venue ? ` · ${ev.venue}` : "",
        ev.week ? ` · Week ${ev.week}` : "",
      ].join("").replace(/^ · /, "")),
      notice(betting),
      markets(betting),
      props(betting),
      myBets(),
      betting && cur.sel ? slip() : null,
    );
    if (body.parentElement) body.parentElement.scrollTop = scroll;
  }

  function notice(betting) {
    const { ev, stale, at } = cur;
    if (betting) return null;
    if (ev.status === "final") return el("p", { class: "notice" }, "Final. Bets on this game settle automatically.");
    if (ev.status === "cancelled") return el("p", { class: "notice" }, "Cancelled. Any bets on it are refunded.");
    if (ev.status === "postponed") return el("p", { class: "notice" }, "Postponed. Bets stay open until it's played, or are refunded after a week.");
    if (started(ev, Date.now())) return el("p", { class: "notice" }, "Betting closed — this game has started.");
    // Not started, but the price is from the cache or too old to bet on.
    return el("div", { class: "notice" }, [
      el("span", {}, stale ? `Offline — these prices are ${asOfLabel(at, false).replace("as of", "from")}. ` : "These prices are over 15 minutes old. "),
      el("button", { class: "linkish", type: "button", onclick: refresh }, "Refresh to bet"),
    ]);
  }

  async function refresh() {
    const { lg, date, ev } = cur;
    mount(body, loading("Refreshing prices…"));
    const board = await loadBoard(lg, date, { fresh: true });
    if (!cur || cur.ev !== ev) return;
    const next = board.events.find((e) => e.id === ev.id);
    if (next) Object.assign(cur, { ev: next, stale: board.stale, at: board.at });
    else if (!board.ok) ctx.toast("Still can't reach the scores.");
    cur.sel = null;
    draw();
  }

  function markets(betting) {
    const { ev, lg } = cur;
    if (ev.status !== "scheduled" && ev.status !== "postponed") return null;
    const ms = gameMarkets(ev, lg);
    return ms.map((m) => el("section", { class: "market" }, [
      el("div", { class: "market-head" }, [
        el("h3", { class: "market-title" }, m.title),
        m.key === "ml" ? sourceNote(m.source) : null,
      ]),
      el("div", { class: `market-options n${m.options.length}` }, m.options.map((o) => {
        const sel = gameSelection(m, o);
        return priceButton(o, { disabled: !betting, selected: cur.sel?.id === sel.id, onPick: () => select(sel) });
      })),
    ]));
  }

  function sourceNote(source) {
    const { ev } = cur;
    const text = source === "market"
      ? `${ev.odds?.provider ?? "Sportsbook"} line via ESPN, house margin removed`
      : "Estimated from records — no market line yet";
    return el("span", { class: `market-source${source === "market" ? "" : " est"}` }, text);
  }

  /* --- props --------------------------------------------------------------- */

  function props(betting) {
    const { lg, ev } = cur;
    if (!lg.props || ev.status !== "scheduled") return null;
    const head = el("h3", { class: "market-title" }, "Player props");
    if (!cur.propsOpen) {
      return el("section", { class: "market" }, [head,
        el("p", { class: "fine" }, "Over/under on the sportsbook's own player lines, at even money."),
        el("button", { class: "btn btn-block", type: "button", onclick: loadPlayerProps }, "Show player props")]);
    }
    if (cur.props === "loading") return el("section", { class: "market" }, [head, loading("Loading player lines…")]);
    if (!cur.props?.ok) return el("section", { class: "market" }, [head, el("p", { class: "fine" }, "Couldn't load player lines. "),
      el("button", { class: "btn", type: "button", onclick: loadPlayerProps }, "Try again")]);
    const players = cur.props.players;
    if (!players.length) return el("section", { class: "market" }, [head, emptyState("No player lines yet", "Books usually post them a day or two before the game.")]);
    const team = (side) => players.filter((p) => p.side === side);
    return el("section", { class: "market" }, [head,
      ...["away", "home"].map((side) => team(side).length ? el("div", { class: "prop-team" }, [
        el("h4", { class: "mini-head" }, ev[side].name),
        ...team(side).map((p) => playerBlock(p, betting)),
      ]) : null),
      players.some((p) => p.markets.some((m) => m.estimated))
        ? el("p", { class: "fine" }, "Touchdown chances are estimated from each player's yardage lines; books post no line for them here.")
        : null,
    ]);
  }

  function playerBlock(p, betting) {
    return el("div", { class: "prop-player" }, [
      el("p", { class: "prop-name" }, [p.name, p.pos ? el("span", { class: "prop-pos" }, ` ${p.pos}`) : null]),
      ...p.markets.map((m) => el("div", { class: "prop-row" }, [
        el("span", { class: "prop-label" }, m.key === "td" ? m.label : `${m.label} ${m.line}`),
        el("div", { class: "prop-opts" }, m.options.map((o) => {
          const sel = propSelection(p, m, o);
          const opt = { ...o, label: o.pick === "over" ? "Over" : o.pick === "under" ? "Under" : "Yes" };
          return priceButton(opt, { compact: true, disabled: !betting, selected: cur.sel?.id === sel.id, onPick: () => select(sel) });
        })),
      ])),
    ]);
  }

  async function loadPlayerProps() {
    const mine = cur;
    cur.propsOpen = true;
    cur.props = "loading";
    draw();
    const r = await loadProps(mine.lg, mine.ev);
    if (cur !== mine) return;
    cur.props = r;
    draw();
  }

  /* --- your bets on this game ---------------------------------------------- */

  function myBets() {
    const { ev, lg } = cur;
    const bets = Object.values(ctx.state.bets).filter((b) => b.event === ev.id && b.league === lg.id)
      .sort((a, b) => b.at - a.at);
    if (!bets.length) return null;
    return el("section", { class: "market" }, [
      el("h3", { class: "market-title" }, "Your bets on this game"),
      el("ul", { class: "bet-list" }, bets.map((b) => el("li", { class: "bet-mini" }, [
        el("span", {}, b.label),
        el("span", { class: "fine" }, `${fmtGold(b.stake)} at ${fmtMult(b.dec)}`),
        resultTag(b),
      ]))),
    ]);
  }

  /* --- the slip ------------------------------------------------------------ */

  function slip() {
    const s = cur.sel;
    const gold = ctx.state.wallet.gold;
    let stake = Math.min(Math.max(MIN_STAKE, Number(ctx.state.settings.stake) || 10), Math.max(gold, MIN_STAKE));
    const input = el("input", {
      type: "number", inputmode: "numeric", min: "1", step: "1", value: String(stake),
      class: "stake-input", "aria-label": "Stake in gold",
    });
    const preview = el("p", { class: "slip-preview" });
    const why = el("p", { class: "form-error", role: "alert" });
    const placeBtn = el("button", { class: "btn btn-primary btn-block", type: "button" }, "Place bet");

    const update = () => {
      const n = Number(input.value);
      stake = Number.isInteger(n) ? n : NaN;
      const back = Number.isFinite(stake) ? Math.round(stake * s.dec) : 0;
      preview.textContent = Number.isFinite(stake) && stake > 0
        ? `Win → ${fmtGold(back)} gold back (${fmtSigned(back - stake)})`
        : "";
      const reason = whyNot(ctx.state, cur.ev, stake, Date.now());
      why.textContent = reason ?? "";
      placeBtn.disabled = !!reason;
      placeBtn.textContent = reason ? "Place bet" : `Place bet — ${fmtGold(stake)} gold`;
    };
    const set = (n) => { input.value = String(Math.max(MIN_STAKE, Math.min(gold, n))); update(); };
    input.addEventListener("input", update);
    placeBtn.addEventListener("click", () => place(stake));

    const quick = [10, 25, 50, 100].filter((n) => n < gold);
    const out = el("div", { class: "bet-slip", role: "region", "aria-label": "Bet slip" }, [
      el("div", { class: "slip-head" }, [
        el("span", { class: "slip-label" }, s.label),
        el("span", { class: "slip-price" }, `${fmtMult(s.dec)} · ${fmtPct(s.p)}`),
        el("button", { class: "icon-btn sm", type: "button", "aria-label": "Clear selection", onclick: () => select(s) }, "✕"),
      ]),
      el("div", { class: "stake-row" }, [
        el("button", { class: "icon-btn sm", type: "button", "aria-label": "Less", onclick: () => set((Number(input.value) || 0) - 5) }, "−"),
        input,
        el("button", { class: "icon-btn sm", type: "button", "aria-label": "More", onclick: () => set((Number(input.value) || 0) + 5) }, "+"),
        el("span", { class: "fine" }, `of ${fmtGold(gold)}`),
      ]),
      el("div", { class: "chip-row" }, [
        ...quick.map((n) => el("button", { class: "chip", type: "button", onclick: () => set(n) }, String(n))),
        el("button", { class: "chip", type: "button", onclick: () => set(gold) }, "All in"),
      ]),
      preview, why, placeBtn,
    ]);
    update();
    return out;
  }

  function place(stake) {
    const s = cur.sel;
    if (!canBet()) { ctx.toast("Prices are too old — refresh first."); return draw(); }
    try {
      placeBet(ctx.state, { ev: cur.ev, date: cur.date, pick: s, stake }, Date.now());
    } catch (err) {
      ctx.toast(err.message);
      return;
    }
    ctx.state.settings.stake = stake;
    ctx.persist();
    ctx.toast(`Bet placed: ${s.label} · ${fmtGold(stake)} gold`);
    cur.sel = null;
    draw();
  }

  /* --- golf ----------------------------------------------------------------- */

  function openTournament(t) {
    const content = el("div", {}, [
      el("p", { class: "fine game-meta" }, `${t.detail || t.status}${t.start ? ` · starts ${kickoffLabel(t.start)}` : ""}`),
      el("p", { class: "notice" }, "No betting on golf yet: ESPN publishes no golf odds or rankings, so any price would be a guess."),
      t.rows.length ? statTable([
        { label: "Pos", get: (r) => String(r.order) },
        { label: "Golfer", get: (r) => r.name },
        { label: "To par", get: (r) => r.score || "–" },
      ], t.rows) : emptyState("No field yet"),
    ]);
    ctx.openDetail(t.name, content);
  }

  return { open, openTournament };
}
