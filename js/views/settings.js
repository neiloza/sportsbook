/* ============================================================================
 * Settings — reached from the gear, not a tab. Leagues, the default stake,
 * backup, starting over, a live check of the data feed, and the build.
 *
 * Download backup is always here: a person's record is theirs to keep, and
 * with no account and no server, a backup file is the ONLY thing that
 * survives losing the phone.
 * ========================================================================= */

import { el, mount, statTable, loading } from "../dom.js";
import { exportState, importState, freshState } from "../store.js";
import { LEAGUES } from "../sports.js";
import { loadBoard, dropMemory } from "../data.js";
import { winnerProbs } from "../odds.js";
import { openBets } from "../wallet.js";

export function createSettingsView(ctx) {
  const root = document.getElementById("view-settings");
  let check = null;   // the data-check result, kept while the view is open

  function render() {
    const hidden = new Set(ctx.state.settings.hidden);
    mount(root,
      el("h2", { class: "view-title" }, "Settings"),

      el("section", { class: "panel" }, [
        el("h3", { class: "panel-head" }, "Leagues"),
        el("p", { class: "panel-sub" }, "Switched-off leagues disappear from the Games tab. Bets already placed on them still settle."),
        el("div", { class: "league-toggles" }, LEAGUES.map((l) => el("label", { class: "toggle-row" }, [
          el("input", {
            type: "checkbox", checked: !hidden.has(l.id),
            onchange: (e) => {
              const next = new Set(ctx.state.settings.hidden);
              if (e.target.checked) next.delete(l.id); else next.add(l.id);
              if (next.size >= LEAGUES.length) { e.target.checked = true; return ctx.toast("Keep at least one league."); }
              ctx.state.settings.hidden = [...next];
              ctx.persist();
            },
          }),
          el("span", {}, `${l.emoji} ${l.name}`),
          l.kind === "field" ? el("span", { class: "fine" }, "scores only") : null,
        ]))),
      ]),

      el("section", { class: "panel" }, [
        el("h3", { class: "panel-head" }, "Default stake"),
        el("p", { class: "panel-sub" }, "What the bet slip starts at. It remembers the last stake you used."),
        el("input", {
          type: "number", inputmode: "numeric", min: "1", step: "1", class: "stake-input",
          value: String(ctx.state.settings.stake), "aria-label": "Default stake in gold",
          onchange: (e) => {
            const n = Math.floor(Number(e.target.value));
            if (n >= 1) { ctx.state.settings.stake = n; ctx.persist(); } else e.target.value = String(ctx.state.settings.stake);
          },
        }),
      ]),

      el("section", { class: "panel" }, [
        el("h3", { class: "panel-head" }, "Your data"),
        el("p", { class: "panel-sub" },
          "Your gold, bets and record live only on this phone. A backup file is the one thing that survives losing it."),
        el("div", { class: "btn-row" }, [
          el("button", { class: "btn", type: "button", onclick: download }, "Download backup"),
          el("label", { class: "btn" }, ["Restore backup", el("input", {
            type: "file", accept: "application/json,.json", class: "sr-only",
            onchange: (e) => restore(e.target.files?.[0]),
          })]),
        ]),
      ]),

      el("section", { class: "panel" }, [
        el("h3", { class: "panel-head" }, "Start over"),
        el("p", { class: "panel-sub" }, "Back to 100 gold with an empty record. Open bets are thrown away. Download a backup first if you might want this back."),
        el("button", { class: "btn btn-danger", type: "button", onclick: startOver }, "Start over"),
      ]),

      el("section", { class: "panel" }, [
        el("h3", { class: "panel-head" }, "Check the data feed"),
        el("p", { class: "panel-sub" }, "Asks ESPN for each league's current games and counts what this app could read. If scores or prices ever look wrong, run this and screenshot it."),
        el("button", { class: "btn", type: "button", onclick: runCheck }, "Run check"),
        check,
      ]),

      el("section", { class: "panel" }, [
        el("h3", { class: "panel-head" }, "About"),
        el("p", { class: "panel-sub" }, "Play money only. Gold can't be bought, sold or cashed out, and nothing here links to a real sportsbook. Prices are the market's own lines with the house margin removed."),
        el("p", { class: "panel-sub" }, "No ads, no analytics, no accounts. The only requests this app makes are for public scores and odds from ESPN; nothing about you is sent anywhere."),
        el("p", { class: "fine" }, ["Build ", el("span", { id: "build-number" }, "—"), " · Scores and odds: ESPN"]),
      ]),
    );
    ctx.showBuildNumber();
  }

  async function runCheck() {
    check = loading("Checking every league…");
    render();
    dropMemory();
    const rows = await Promise.all(LEAGUES.map(async (l) => {
      const b = await loadBoard(l, null, { fresh: true });
      if (!b.ok || b.stale) return { l, text: "✗ unreachable" };
      if (l.kind === "field") {
        const t = b.tournaments[0];
        return { l, text: t ? `✓ ${t.name}: ${t.rows.length} golfers` : "✓ no tournament" };
      }
      const n = b.events.length;
      const market = b.events.filter((e) => winnerProbs(e, l).source === "market").length;
      const scored = b.events.filter((e) => e.status === "final" || e.status === "live");
      const scores = scored.filter((e) => Number.isFinite(e.home.score) || e.home.winner !== null).length;
      return { l, text: n ? `✓ ${n} games · ${market} with odds${scored.length ? ` · ${scores}/${scored.length} scores` : ""}` : "✓ no games listed" };
    }));
    check = statTable([{ label: "League", get: (r) => r.l.short }, { label: "Result", get: (r) => r.text }], rows);
    if (ctx.isActive("settings")) render();
  }

  function download() {
    const blob = new Blob([exportState(ctx.state)], { type: "application/json" });
    const a = el("a", { href: URL.createObjectURL(blob), download: `sports-king-backup-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  async function restore(file) {
    if (!file) return;
    const next = importState(await file.text());
    if (!next) return ctx.toast("That file isn't a Sports King backup.");
    if (!confirm("Replace this phone's gold, bets and record with the backup?")) return;
    ctx.replaceState(next);
    ctx.toast("Backup restored.");
    render();
  }

  function startOver() {
    const open = openBets(ctx.state.bets).length;
    if (!confirm(`Start over at 100 gold with an empty record?${open ? ` ${open} open bet${open === 1 ? "" : "s"} will be thrown away.` : ""}`)) return;
    const next = freshState();
    next.settings = { ...ctx.state.settings };
    ctx.replaceState(next);
    ctx.toast("Fresh start: 100 gold.");
    render();
  }

  return { render };
}
