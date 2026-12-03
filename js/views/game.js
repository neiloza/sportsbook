/* ============================================================================
 * The game sheet: pick who wins, choose a stake, bet. One screen, nothing to
 * scroll to. Opens from any card on the Games tab (already on a team, if a
 * price on the card was tapped). Golf tournaments open a leaderboard here.
 *
 * Until 2026-12-03 this sheet listed every market on the game: winner,
 * spread, total, and pages of player props behind a button. The owner cut
 * the app down to "bet on who wins" and asked for everything important on
 * one screen, so the two teams ARE the buttons and the stake sits under
 * them. Bets placed before then on the other markets still settle.
 *
 * A bet can only be placed on a price that is FRESH: fetched from ESPN (not
 * the offline copy) within the last 15 minutes, for a game that has not
 * started by either ESPN's status or this phone's clock. An old price is a
 * free look at a line the market has already moved off — which would turn
 * "how good are my predictions" into "how good is my timing".
 * ========================================================================= */

import { el, mount, badge, emptyState, loading, resultTag, statTable } from "../dom.js";
import { loadBoard } from "../data.js";
import { winnerMarket, betLabel } from "../odds.js";
import { placeBet, whyNot, started, MIN_STAKE } from "../wallet.js";
import { kickoffLabel, asOfLabel, fmtGold, fmtMult, fmtPct } from "../format.js";

const FRESH_MS = 15 * 60_000;
const SIDES = ["home", "away"];

export function createGameSheet(ctx) {
  let cur = null;
  let body = null;

  function open(ev, lg, { date, stale = false, at = null, select = null } = {}) {
    cur = { ev, lg, date, stale, at, pick: null, stake: null };
    body = el("div", { class: "game-sheet" });
    ctx.openDetail(title(ev), body, () => { cur = null; });
    if (SIDES.includes(select?.pick) && canBet()) cur.pick = select.pick;
    draw();
  }

  const title = (ev) => (ev.vs ? `${ev.home.short} vs ${ev.away.short}` : `${ev.away.short} at ${ev.home.short}`);

  function canBet() {
    const { ev, stale, at } = cur;
    return !started(ev, Date.now()) && !stale && Number.isFinite(at) && Date.now() - at < FRESH_MS;
  }

  /* --- drawing ------------------------------------------------------------ */

  function draw() {
    if (!cur) return;
    const betting = canBet();
    const m = winnerMarket(cur.ev, cur.lg);
    mount(body, meta(), notice(betting), pickRow(m, betting), sourceNote(m), betting ? slip(m) : null, myBets());
  }

  function meta() {
    const { ev } = cur;
    const bits = [
      ev.bout,
      ev.status === "scheduled" ? kickoffLabel(ev.start) : null,
      ev.venue,
      ev.week ? `Week ${ev.week}` : null,
    ].filter(Boolean);
    return bits.length ? el("p", { class: "fine game-meta" }, bits.join(" · ")) : null;
  }

  function notice(betting) {
    const { ev, stale, at } = cur;
    if (betting) return null;
    if (ev.status === "final") return null;   // the tiles say who won
    if (ev.status === "cancelled") return el("p", { class: "notice" }, "Cancelled. Any bets on it are refunded.");
    if (ev.status === "postponed") return el("p", { class: "notice" }, "Postponed. Bets stay open until it's played, or are refunded after a week.");
    if (started(ev, Date.now())) return el("p", { class: "notice" }, "Betting closed: this game has started.");
    // Not started, but the price is from the cache or too old to bet on.
    return el("div", { class: "notice" }, [
      el("span", {}, stale ? `Offline: these prices are ${asOfLabel(at, false).replace("as of", "from")}. ` : "These prices are over 15 minutes old. "),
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
    cur.pick = null;
    draw();
  }

  const priced = () => cur.ev.status === "scheduled" || cur.ev.status === "postponed";

  /** The two sides, side by side. Before the game each is the button that
   *  picks it, showing the multiplier and the chance; once it is under way
   *  or over, each shows its score. Away on the left ("Chiefs at Rams"); a
   *  fight reads in ESPN's corner order. */
  function pickRow(m, betting) {
    const { ev } = cur;
    const order = ev.vs ? ["home", "away"] : ["away", "home"];
    const head = priced() ? "Who wins?" : ev.status === "live" ? (ev.detail || "Live") : ev.status === "final" ? (ev.detail || "Final") : "";
    return el("section", { class: `pick${priced() && !betting ? " closed" : ""}`, "aria-label": "Who wins?" }, [
      head ? el("h3", { class: "pick-title" }, head) : null,
      el("div", { class: "pick-row" }, [
        side(order[0], m, betting),
        el("span", { class: "pick-at", "aria-hidden": "true" }, ev.vs ? "vs" : "at"),
        side(order[1], m, betting),
      ]),
    ]);
  }

  function side(key, m, betting) {
    const { ev } = cur;
    const s = ev[key];
    const o = m.options.find((x) => x.pick === key);
    const chosen = betting && cur.pick === key;
    const won = ev.status === "final" && s.winner === true;
    const score = Number.isFinite(s.score) ? String(s.score) : won ? "W" : "";
    return el("button", {
      class: `pick-side${chosen ? " chosen" : ""}${won ? " won" : ""}`,
      type: "button",
      disabled: !betting,
      dataset: { pick: key },
      "aria-pressed": betting ? String(chosen) : null,
      "aria-label": priced() ? `${s.name} to win: ${fmtPct(o.p)} chance, pays ${fmtMult(o.dec)}` : `${s.name}${score ? ` ${score}` : ""}`,
      onclick: () => choose(key),
    }, [
      chosen ? el("span", { class: "pick-tick", "aria-hidden": "true" }, "✓") : null,
      badge(s, "lg"),
      el("span", { class: "pick-name" }, s.short || s.name),
      s.record ? el("span", { class: "pick-record" }, s.record) : null,
      priced() ? el("span", { class: "pick-mult" }, fmtMult(o.dec)) : el("span", { class: "pick-score" }, score),
      priced() ? el("span", { class: "pick-pct" }, `${fmtPct(o.p)} chance`) : null,
    ]);
  }

  function choose(key) {
    cur.pick = cur.pick === key ? null : key;
    draw();
  }

  function sourceNote(m) {
    const { ev } = cur;
    if (!priced()) return null;
    const text = m.source === "market"
      ? `${ev.odds?.provider ?? "Sportsbook"} line via ESPN, house margin removed.`
      : "Estimated from records: no market line yet.";
    return el("p", { class: `fine pick-source${m.source === "market" ? "" : " est"}` },
      [text, m.dnb ? " A draw returns your stake." : ""].join(""));
  }

  /* --- your bets on this game ---------------------------------------------- */

  function myBets() {
    const { ev, lg } = cur;
    const bets = Object.values(ctx.state.bets).filter((b) => b.event === ev.id && b.league === lg.id)
      .sort((a, b) => b.at - a.at);
    if (!bets.length) return null;
    return el("section", { class: "my-bets" }, [
      el("h3", { class: "pick-title" }, "Your bets on this game"),
      el("ul", { class: "bet-list" }, bets.map((b) => el("li", { class: "bet-mini" }, [
        el("span", {}, b.label),
        el("span", { class: "fine" }, `${fmtGold(b.stake)} at ${fmtMult(b.dec)}`),
        resultTag(b),
      ]))),
    ]);
  }

  /* --- the stake ----------------------------------------------------------- */

  /** Always shown while betting is open, so the sheet does not jump when a
   *  team is picked: the button just wakes up and says what it will do. The
   *  stake is kept in `cur`, so picking the other team keeps what was typed. */
  function slip(m) {
    const gold = ctx.state.wallet.gold;
    cur.stake ??= Math.min(Math.max(MIN_STAKE, Number(ctx.state.settings.stake) || 10), Math.max(gold, MIN_STAKE));
    const input = el("input", {
      type: "number", inputmode: "numeric", min: "1", step: "1", value: String(cur.stake),
      class: "stake-input", "aria-label": "Stake in gold",
    });
    const why = el("p", { class: "form-error", role: "alert" });
    const placeBtn = el("button", { class: "btn btn-primary btn-block bet-btn", type: "button" });

    const update = () => {
      const n = Number(input.value);
      cur.stake = Number.isInteger(n) ? n : NaN;
      const o = m.options.find((x) => x.pick === cur.pick);
      if (!o) {
        placeBtn.disabled = true;
        placeBtn.textContent = "Pick a team to bet on";
        why.textContent = "";
        return;
      }
      const reason = whyNot(ctx.state, cur.ev, cur.stake, Date.now());
      const back = Number.isFinite(cur.stake) ? Math.round(cur.stake * o.dec) : 0;
      why.textContent = reason ?? "";
      placeBtn.disabled = !!reason;
      placeBtn.textContent = reason
        ? `Bet on ${cur.ev[o.pick].short}`
        : `Bet ${fmtGold(cur.stake)} on ${cur.ev[o.pick].short} · pays ${fmtGold(back)}`;
    };
    const set = (n) => { input.value = String(Math.max(MIN_STAKE, Math.min(gold, n))); update(); };
    input.addEventListener("input", update);
    placeBtn.addEventListener("click", () => place(m));

    const quick = [10, 25, 50, 100].filter((n) => n < gold);
    const out = el("div", { class: "bet-slip", role: "group", "aria-label": "Stake" }, [
      // One row on a laptop; the chips wrap under the stake on a phone.
      el("div", { class: "stake-row" }, [
        el("span", { class: "stake-label" }, "Stake"),
        el("button", { class: "icon-btn sm", type: "button", "aria-label": "Less", onclick: () => set((Number(input.value) || 0) - 5) }, "−"),
        input,
        el("button", { class: "icon-btn sm", type: "button", "aria-label": "More", onclick: () => set((Number(input.value) || 0) + 5) }, "+"),
        el("span", { class: "fine" }, `of ${fmtGold(gold)}`),
        el("div", { class: "chip-row" }, [
          ...quick.map((n) => el("button", { class: "chip", type: "button", onclick: () => set(n) }, String(n))),
          el("button", { class: "chip", type: "button", onclick: () => set(gold) }, "All in"),
        ]),
      ]),
      placeBtn, why,
    ]);
    update();
    return out;
  }

  function place(m) {
    const o = m.options.find((x) => x.pick === cur.pick);
    if (!o) return;
    if (!canBet()) { ctx.toast("Prices are too old. Refresh first."); return draw(); }
    const stake = cur.stake;
    const label = betLabel(cur.ev, o);
    try {
      placeBet(ctx.state, {
        ev: cur.ev, date: cur.date, stake,
        pick: { market: "ml", pick: o.pick, p: o.p, dec: o.dec, label, dnb: m.dnb },
      }, Date.now());
    } catch (err) {
      ctx.toast(err.message);
      return;
    }
    ctx.state.settings.stake = stake;
    ctx.persist();
    ctx.toast(`Bet placed: ${label} · ${fmtGold(stake)} gold`);
    cur.pick = null;
    cur.stake = null;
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
