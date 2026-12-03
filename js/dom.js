/* ============================================================================
 * dom.js — the one way this app builds DOM, plus the shared widgets.
 *
 * Everything that came from ESPN (team names, player names, tournament
 * names) goes in through textContent, never innerHTML. A name in a feed is
 * somebody else's string; rendering it as markup is an XSS hole with a
 * sports API attached. `el()` makes the safe way the easy way: children that
 * are strings become text nodes. The smoke test plants an `<img onerror>`
 * team name to keep it that way.
 * ========================================================================= */

import { badgeInk, kickoffLabel, asOfLabel, fmtMult, fmtPct, fmtGold, fmtSigned } from "./format.js";

export function el(tag, props = {}, kids = []) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k === "dataset") Object.assign(node.dataset, v);
    else if (k === "style") Object.assign(node.style, v);
    else if (k.startsWith("on") && typeof v === "function") node.addEventListener(k.slice(2), v);
    else if (k === "text") node.textContent = v;
    else if (k in node && typeof v !== "string") node[k] = v;
    else node.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of [].concat(kids)) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

export function mount(parent, ...kids) {
  parent.replaceChildren(...kids.flat().filter(Boolean));
}

/* The symbol for gold: a gold bar, drawn here rather than typed as an emoji.
 * There is no gold-bar emoji, and 🪙 renders as a SILVER coin on Apple
 * devices, which is what it looked like until 2026-12-03. One drawing for
 * every place gold is shown (the balance, the Record, the riding line), so
 * it can only ever change in one place. Colours are the palette's --gold
 * (#c9a227) and --gold-ink (#85690f) with a lighter top face; sized in em,
 * so it scales with the text it sits beside. */
const SVG_NS = "http://www.w3.org/2000/svg";
const GOLD_BAR = [
  ["path", { d: "M7.2 6h9.6l2.6 5.5H4.6z", fill: "#efd26c" }],                // top face, in the light
  ["path", { d: "M4.6 11.5h14.8l2.1 7H2.5z", fill: "#c9a227" }],              // front face
  ["path", { d: "M4.6 11.5h14.8", stroke: "#85690f", "stroke-width": "1.2" }],  // the edge between them
  ["path", { d: "M7.2 6h9.6l2.6 5.5 2.1 7h-19l2.1-7z", fill: "none", stroke: "#85690f", "stroke-width": "1.4", "stroke-linejoin": "round" }],
  ["path", { d: "M8.6 7.9h4.4", stroke: "#fff7d1", "stroke-width": "1.3", "stroke-linecap": "round" }], // shine
];
export function goldBar() {
  const svg = document.createElementNS(SVG_NS, "svg");
  for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", class: "gold-bar", "aria-hidden": "true", focusable: "false" })) svg.setAttribute(k, v);
  for (const [tag, attrs] of GOLD_BAR) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    svg.append(n);
  }
  return svg;
}

/* A team badge: the team's logo, or a UFC fighter's photo, drawn over the
 * abbreviation on the team's own colour.
 *
 * The letters are always there underneath and the picture only covers them
 * once it has actually LOADED. So a picture that never comes (offline, a
 * fighter ESPN has no photo of, ESPN's image host down, a CSP mistake) leaves
 * the badge exactly as it was before logos existed, not a blank square or a
 * broken-image icon. Logos were added 2026-12-03 at the owner's request; until
 * then the app deliberately drew letters only.
 *
 * `loading="lazy"` because a day can hold a hundred badges and most are off
 * screen; `referrerpolicy="no-referrer"` so the image host is told nothing
 * about this app, not even its address. The URL itself was checked and built
 * in js/espn.js; nothing from the feed reaches `src` verbatim. */
export function badge(side, size = "") {
  const bg = side?.color ? `#${side.color}` : "var(--brown)";
  const node = el("span", {
    class: `team-badge ${size}${side?.photo ? " is-fighter" : ""}`,
    style: { background: bg, color: badgeInk(side?.color) },
    "aria-hidden": "true",
  }, side?.abbr ?? "?");
  const src = side?.logo ?? side?.photo;
  if (src) {
    // ORDER MATTERS: el() applies these in order, and an <img> starts its
    // download the moment `src` is set. Set after `loading` and
    // `referrerpolicy`, or the image is fetched eagerly and with a referrer.
    node.append(el("img", {
      class: "badge-img",
      alt: "",
      loading: "lazy",
      decoding: "async",
      referrerpolicy: "no-referrer",
      draggable: "false",
      onload: (e) => { if (e.target.naturalWidth > 0) node.classList.add("has-img"); },
      onerror: (e) => e.target.remove(),
      src,
    }));
  }
  return node;
}

export function statusText(ev, now = Date.now()) {
  if (!ev) return "";
  if (ev.status === "live") return ev.detail || "Live";
  if (ev.status === "final") return ev.detail || "Final";
  if (ev.status === "postponed") return "Postponed";
  if (ev.status === "cancelled") return "Cancelled";
  return kickoffLabel(ev.start, now);
}

function sideRow(side, ev) {
  const showScore = (ev.status === "live" || ev.status === "final") && Number.isFinite(side.score);
  const won = ev.status === "final" && side.winner === true;
  return el("div", { class: `score-side${won ? " won" : ""}` }, [
    badge(side),
    el("span", { class: "score-team" }, [
      el("span", { class: "score-name" }, side.short || side.name || side.abbr),
      side.record ? el("span", { class: "score-record" }, side.record) : null,
    ]),
    el("span", { class: "score-pts" }, showScore ? String(side.score) : won ? "W" : ""),
  ]);
}

/** The standard game row: away on top, home below (or the two corners of a
 *  fight), status on the right. `extra` goes underneath, full width. */
export function eventCard(ev, { onOpen, extra, sub } = {}) {
  const live = ev.status === "live";
  const head = el("button", {
    class: "event-main",
    type: "button",
    onclick: onOpen ? () => onOpen(ev) : undefined,
    "aria-label": `${ev.vs ? `${ev.home.name} versus ${ev.away.name}` : `${ev.away.name} at ${ev.home.name}`}, ${statusText(ev)}`,
  }, [
    el("div", { class: "event-sides" }, ev.vs ? [sideRow(ev.home, ev), sideRow(ev.away, ev)] : [sideRow(ev.away, ev), sideRow(ev.home, ev)]),
    el("div", { class: "event-status" }, [
      live ? el("span", { class: "live-dot", "aria-hidden": "true" }) : null,
      statusText(ev),
    ]),
    sub ? el("div", { class: "event-sub" }, sub) : null,
  ]);
  return el("div", { class: `event-card${live ? " is-live" : ""}`, dataset: { eventId: ev.id } }, [head, extra ?? null]);
}

/** One price you can tap: what it is, the chance, the multiplier. */
export function priceButton(opt, { onPick, disabled = false, selected = false, compact = false } = {}) {
  return el("button", {
    class: `price-btn${selected ? " selected" : ""}${compact ? " compact" : ""}`,
    type: "button",
    disabled,
    "aria-pressed": selected ? "true" : "false",
    "aria-label": `${opt.label}, ${fmtPct(opt.p)} chance, pays ${fmtMult(opt.dec)}`,
    onclick: onPick ? (e) => { e.stopPropagation(); onPick(opt); } : undefined,
  }, [
    el("span", { class: "price-label" }, opt.label),
    el("span", { class: "price-nums" }, [
      el("span", { class: "price-pct" }, fmtPct(opt.p)),
      el("span", { class: "price-mult" }, fmtMult(opt.dec)),
    ]),
  ]);
}

export function asOf(at, stale) {
  const text = asOfLabel(at, stale);
  return text ? el("p", { class: `as-of${stale ? " stale" : ""}` }, text) : null;
}

export function emptyState(title, sub, action) {
  return el("div", { class: "empty-state" }, [
    el("p", { class: "empty-title" }, title),
    sub ? el("p", { class: "empty-sub" }, sub) : null,
    action ?? null,
  ]);
}

export function loading(label = "Loading…") {
  return el("div", { class: "loading", role: "status" }, label);
}

/** The error state for a read that failed with nothing cached. */
export function offlineState(retry) {
  return emptyState(
    "Can't reach the scores",
    "Check your connection. Anything you've opened before shows here once it's loaded once.",
    retry ? el("button", { class: "btn", type: "button", onclick: retry }, "Try again") : null,
  );
}

export function segmented(options, value, onChange, label) {
  const wrap = el("div", { class: "segmented", role: "group", "aria-label": label });
  for (const [v, text] of options) {
    wrap.append(el("button", {
      class: `seg${v === value ? " active" : ""}`,
      type: "button",
      "aria-pressed": v === value ? "true" : "false",
      onclick: () => onChange(v),
    }, text));
  }
  return wrap;
}

/** A result is never colour alone (tokens.css): glyph + word, always. */
export function resultTag(bet) {
  const net = bet.payout - bet.stake;
  if (bet.status === "won") return el("span", { class: "badge badge-good" }, `✓ Won ${fmtSigned(net)}`);
  if (bet.status === "lost") return el("span", { class: "badge badge-bad" }, `✗ Lost ${fmtSigned(net)}`);
  if (bet.status === "push") return el("span", { class: "badge" }, "– Push");
  if (bet.status === "void") return el("span", { class: "badge" }, "– Void");
  return el("span", { class: "badge badge-open" }, `${fmtGold(bet.stake)} riding`);
}

export function statTable(columns, rows) {
  return el("div", { class: "table-wrap" }, el("table", { class: "stat-table" }, [
    el("thead", {}, el("tr", {}, columns.map((c) => el("th", { scope: "col" }, c.label)))),
    el("tbody", {}, rows.map((r) => el("tr", {}, columns.map((c, i) =>
      el(i === 0 ? "th" : "td", i === 0 ? { scope: "row" } : {}, c.get(r)))))),
  ]));
}
