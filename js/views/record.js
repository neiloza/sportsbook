/* ============================================================================
 * Record — how much gold, and how good the predictions really are.
 *
 * The headline accuracy number is measured against the PRICES, not against
 * 50%: backing 80% favourites and winning 75% of the time is worse than the
 * market, and backing 30% underdogs and winning 40% is far better. Each bet
 * carries the probability its price implied, so "expected" is exact.
 *
 * Chart spec (dataviz skill): one series, so no legend — the heading names
 * it. Gold is a step function (it changes only when a bet is placed or
 * settled), so the line steps rather than interpolating a value that never
 * existed. 2px line, 10% wash, an end dot with a 2px surface ring and the
 * ONE direct label, hairline solid grid, a reference line at the 100-gold
 * start. Hover/touch: a crosshair snaps to the nearest change and a tooltip
 * reads it out. Every value is also in the aria-label and the Bets tab.
 * ========================================================================= */

import { el, mount, emptyState, statTable } from "../dom.js";
import { betStats, START_GOLD } from "../wallet.js";
import { league } from "../sports.js";
import { fmtGold, fmtSigned, fmtPct } from "../format.js";

const SVG = "http://www.w3.org/2000/svg";

export function createRecordView(ctx) {
  const root = document.getElementById("view-record");

  function render() {
    const { wallet, bets, history } = ctx.state;
    const s = betStats(bets);
    mount(root,
      hero(wallet, s),
      chart(history),
      accuracy(s),
      buckets(s),
      bySport(s),
      about());
  }

  function hero(w, s) {
    const tile = (label, value) => el("div", { class: "stat-tile" }, [
      el("span", { class: "stat-value" }, value), el("span", { class: "stat-label" }, label)]);
    return el("div", { class: "panel gold-hero" }, [
      el("p", { class: "hero-label" }, "Gold"),
      el("p", { class: "hero-value" }, [el("span", { "aria-hidden": "true" }, "🪙 "), fmtGold(w.gold)]),
      el("p", { class: "fine" }, s.open ? `plus ${fmtGold(Object.values(ctx.state.bets).filter((b) => b.status === "open").reduce((a, b) => a + b.stake, 0))} riding on ${s.open} open bet${s.open === 1 ? "" : "s"}` : "nothing riding"),
      el("div", { class: "stat-row" }, [
        tile("Best this run", fmtGold(w.runPeak)),
        tile("Best ever", fmtGold(w.peak)),
        tile("Run", String(w.run)),
        tile("Refills", String(w.resets)),
      ]),
    ]);
  }

  function chart(history) {
    const pts = (history ?? []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
    if (pts.length < 2) return null;
    const W = 340, H = 150, padL = 34, padR = 40, padT = 14, padB = 20;
    const t0 = pts[0][0], t1 = Math.max(pts[pts.length - 1][0], t0 + 1);
    const maxG = Math.max(START_GOLD * 1.2, ...pts.map((p) => p[1]));
    const x = (t) => padL + ((t - t0) / (t1 - t0)) * (W - padL - padR);
    const y = (g) => padT + (1 - g / maxG) * (H - padT - padB);

    const svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.setAttribute("class", "chart");
    svg.setAttribute("role", "img");
    const last = pts[pts.length - 1];
    svg.setAttribute("aria-label", `Gold over time: started at ${pts[0][1]}, now ${last[1]}, low ${Math.min(...pts.map((p) => p[1]))}, high ${Math.max(...pts.map((p) => p[1]))}.`);
    const add = (tag, attrs, text) => {
      const n = document.createElementNS(SVG, tag);
      for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
      if (text !== undefined) n.textContent = text;
      svg.append(n);
      return n;
    };

    const ticks = niceTicks(maxG);
    for (const v of ticks) {
      add("line", { x1: padL, x2: W - padR, y1: y(v), y2: y(v), class: v === 0 ? "chart-base" : "chart-grid" });
      add("text", { x: padL - 6, y: y(v) + 3, class: "chart-tick", "text-anchor": "end" }, fmtGold(v));
    }
    add("line", { x1: padL, x2: W - padR, y1: y(START_GOLD), y2: y(START_GOLD), class: "chart-ref" });
    add("text", { x: W - padR + 4, y: y(START_GOLD) + 3, class: "chart-tick" }, "start");

    // Step-after path: gold holds its value until the next change.
    let d = `M${x(pts[0][0])},${y(pts[0][1])}`;
    for (let i = 1; i < pts.length; i++) d += `H${x(pts[i][0])}V${y(pts[i][1])}`;
    add("path", { d: `${d}V${y(0)}H${x(pts[0][0])}Z`, class: "chart-wash" });
    add("path", { d, class: "chart-line" });
    add("circle", { cx: x(last[0]), cy: y(last[1]), r: 4, class: "chart-dot" });
    add("text", { x: x(last[0]) + 7, y: y(last[1]) + 4, class: "chart-label" }, fmtGold(last[1]));
    const day = (t) => new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
    add("text", { x: padL, y: H - 4, class: "chart-tick" }, day(t0));
    add("text", { x: W - padR, y: H - 4, class: "chart-tick", "text-anchor": "end" }, day(t1));

    // Crosshair + tooltip, snapped to the nearest change.
    const cross = add("line", { y1: padT, y2: y(0), class: "chart-cross", visibility: "hidden" });
    const tip = el("div", { class: "chart-tip", hidden: true, "aria-hidden": "true" });
    const wrap = el("div", { class: "chart-wrap" }, [svg, tip]);
    const move = (e) => {
      const box = svg.getBoundingClientRect();
      const px = ((e.clientX - box.left) / box.width) * W;
      let best = 0;
      for (let i = 1; i < pts.length; i++) if (Math.abs(x(pts[i][0]) - px) < Math.abs(x(pts[best][0]) - px)) best = i;
      const [t, g] = pts[best];
      cross.setAttribute("x1", x(t)); cross.setAttribute("x2", x(t));
      cross.setAttribute("visibility", "visible");
      tip.hidden = false;
      tip.textContent = `${new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · ${fmtGold(g)} gold`;
      const left = (x(t) / W) * box.width;
      tip.style.left = `${Math.min(Math.max(left, 70), box.width - 70)}px`;
    };
    const out = () => { cross.setAttribute("visibility", "hidden"); tip.hidden = true; };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerdown", move);
    svg.addEventListener("pointerleave", out);

    return el("div", { class: "panel" }, [el("h2", { class: "panel-head" }, "Gold over time"), wrap]);
  }

  function accuracy(s) {
    if (!s.decided) {
      return el("div", { class: "panel" }, [
        el("h2", { class: "panel-head" }, "How good are your predictions?"),
        el("p", { class: "panel-sub" }, "Once a few bets settle, this compares how often you were right with how often the odds said you would be."),
      ]);
    }
    const tile = (label, value) => el("div", { class: "stat-tile" }, [
      el("span", { class: "stat-value" }, value), el("span", { class: "stat-label" }, label)]);
    const edgePts = Math.round(s.edge * 100);
    const verdict = s.decided < 20
      ? "Too few bets to tell skill from luck yet — keep going."
      : edgePts > 0 ? `You're beating the odds by ${edgePts} points. That's rare.`
        : edgePts < 0 ? `The odds are ahead of you by ${-edgePts} points.`
          : "Dead level with the odds.";
    const streak = s.streak > 0 ? `W${s.streak}` : s.streak < 0 ? `L${-s.streak}` : "–";
    return el("div", { class: "panel" }, [
      el("h2", { class: "panel-head" }, "How good are your predictions?"),
      el("div", { class: "stat-row" }, [
        tile("Record", `${s.wins}–${s.losses}${s.pushes ? `–${s.pushes}` : ""}`),
        tile("You won", fmtPct(s.winRate)),
        tile("Odds expected", fmtPct(s.expectedRate)),
        tile("Streak", streak),
      ]),
      el("p", { class: "verdict" }, verdict),
      el("p", { class: "fine" }, `Net ${fmtSigned(s.net)} gold on ${fmtGold(s.staked)} staked${s.roi === null ? "" : ` (${s.roi >= 0 ? "+" : "−"}${fmtPct(Math.abs(s.roi))})`}.${s.best ? ` Best win: ${s.best.label}, ${fmtSigned(s.best.payout - s.best.stake)}.` : ""}`),
    ]);
  }

  function buckets(s) {
    const rows = s.buckets.filter((b) => b.n);
    if (!rows.length) return null;
    return el("div", { class: "panel" }, [
      el("h2", { class: "panel-head" }, "By how likely the odds said"),
      el("p", { class: "panel-sub" }, "Winning more than “expected” in a row means you read those games better than the market."),
      statTable([
        { label: "Your picks", get: (b) => `${b.label} (${b.sub})` },
        { label: "Bets", get: (b) => String(b.n) },
        { label: "Won", get: (b) => String(b.wins) },
        { label: "Expected", get: (b) => (Math.round(b.expected * 10) / 10).toFixed(1) },
      ], rows),
    ]);
  }

  function bySport(s) {
    const rows = Object.entries(s.byLeague).map(([id, r]) => ({ id, ...r }))
      .sort((a, b) => (b.wins + b.losses) - (a.wins + a.losses));
    if (!rows.length) return null;
    return el("div", { class: "panel" }, [
      el("h2", { class: "panel-head" }, "By league"),
      statTable([
        { label: "League", get: (r) => league(r.id)?.name ?? r.id },
        { label: "W–L", get: (r) => `${r.wins}–${r.losses}` },
        { label: "Expected W", get: (r) => (Math.round(r.expected * 10) / 10).toFixed(1) },
        { label: "Net gold", get: (r) => fmtSigned(r.net) },
      ], rows),
    ]);
  }

  function about() {
    return el("div", { class: "panel" }, [
      el("h2", { class: "panel-head" }, "Fair odds, no house edge"),
      el("p", { class: "panel-sub" }, "Real sportsbooks build a margin into every price so they win over time whoever you back. Here that margin is removed: every price pays exactly what its chance says it should, so your gold only grows if you predict better than the market. Gold isn't money and can't be bought. Run out, and you start again at 100."),
    ]);
  }

  return { render };
}

function niceTicks(max) {
  const step = [25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000].find((s) => max / s <= 4) ?? Math.ceil(max / 4);
  const out = [];
  for (let v = 0; v <= max; v += step) out.push(v);
  return out;
}
