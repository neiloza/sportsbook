/* ============================================================================
 * Bets — what is riding, and what already happened.
 *
 * Open bets can be cancelled for their stake until the game starts (see
 * wallet.js for why that gives nothing away). Settled bets are written once
 * and carry their own words, so this list never needs ESPN to draw itself.
 * ========================================================================= */

import { el, mount, emptyState, segmented, resultTag } from "../dom.js";
import { openBets, cancelBet } from "../wallet.js";
import { league } from "../sports.js";
import { kickoffLabel, fmtGold, fmtMult, fmtPct } from "../format.js";

const PAGE = 50;

export function createBetsView(ctx) {
  const root = document.getElementById("view-bets");
  let mode = "open";
  let shown = PAGE;

  function render() {
    const open = openBets(ctx.state.bets).sort((a, b) => String(a.start).localeCompare(String(b.start)));
    const settled = Object.values(ctx.state.bets).filter((b) => b.status !== "open")
      .sort((a, b) => (b.settledAt ?? 0) - (a.settledAt ?? 0));
    mount(root,
      segmented([["open", `Open (${open.length})`], ["settled", `Settled (${settled.length})`]], mode,
        (v) => { mode = v; shown = PAGE; render(); }, "Which bets"),
      mode === "open" ? openList(open) : settledList(settled));
  }

  function meta(b) {
    const lg = league(b.league);
    return `${lg?.short ?? b.league.toUpperCase()} · ${b.game}`;
  }

  function openList(bets) {
    if (!bets.length) {
      return emptyState("Nothing riding", "Pick a game on the Games tab and tap a price to bet on it.",
        el("button", { class: "btn", type: "button", onclick: () => document.querySelector('.tab[data-view="games"]')?.click() }, "See today's games"));
    }
    const now = Date.now();
    const riding = bets.reduce((s, b) => s + b.stake, 0);
    return el("div", {}, [
      el("div", { class: "btn-row between" }, [
        el("p", { class: "fine" }, `${fmtGold(riding)} gold riding on ${bets.length} bet${bets.length === 1 ? "" : "s"}.`),
        el("button", { class: "btn btn-ghost", type: "button", onclick: async () => { await ctx.settleNow(); render(); } }, "Check results"),
      ]),
      el("ul", { class: "bet-list" }, bets.map((b) => {
        const before = Date.parse(b.start) > now;
        return el("li", { class: "bet-row" }, [
          el("div", { class: "bet-main" }, [
            el("span", { class: "bet-label" }, b.label),
            el("span", { class: "bet-meta" }, `${meta(b)} · ${before ? kickoffLabel(b.start, now) : "in progress"}`),
            el("span", { class: "bet-meta" }, `${fmtGold(b.stake)} gold at ${fmtMult(b.dec)} (${fmtPct(b.p)}) → wins ${fmtGold(Math.round(b.stake * b.dec))}`),
          ]),
          before ? el("button", {
            class: "btn btn-ghost bet-cancel", type: "button", "aria-label": `Cancel ${b.label} and get ${b.stake} gold back`,
            onclick: () => {
              if (cancelBet(ctx.state, b.id, Date.now())) { ctx.persist(); ctx.toast(`Cancelled — ${fmtGold(b.stake)} gold back.`); }
              else ctx.toast("That game has started.");
              render();
            },
          }, "Cancel") : resultTag(b),
        ]);
      })),
    ]);
  }

  function settledList(bets) {
    if (!bets.length) return emptyState("No results yet", "Bets settle by themselves once their game is final.");
    return el("div", {}, [
      el("ul", { class: "bet-list" }, bets.slice(0, shown).map((b) => el("li", { class: "bet-row" }, [
        el("div", { class: "bet-main" }, [
          el("span", { class: "bet-label" }, b.label),
          el("span", { class: "bet-meta" }, `${meta(b)}${b.result ? ` · ${b.result}` : ""}`),
          el("span", { class: "bet-meta" }, `${fmtGold(b.stake)} gold at ${fmtMult(b.dec)} (${fmtPct(b.p)})`),
        ]),
        resultTag(b),
      ]))),
      bets.length > shown ? el("button", { class: "btn btn-block", type: "button", onclick: () => { shown += PAGE; render(); } }, "Show more") : null,
    ]);
  }

  return { render };
}
