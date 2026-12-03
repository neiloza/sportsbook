/* ============================================================================
 * Smoke test — the regression safety net.
 *
 *   npm test
 *
 * Two halves. The first checks THE SHELL STILL WORKS: the app boots, the tabs
 * switch, the sheets open and close, the worker registers, state survives a
 * reload, and nothing throws. Those are the things that break when you touch
 * CSS or move a file, and the things you would never think to check by hand.
 *
 * The second walks the app's whole promise end to end, against real ESPN
 * answers recorded into test/fixtures/espn/ (see scripts/record-fixtures.mjs):
 * prices appear, a bet costs gold, a final pays it, a bust refills it, and an
 * offline price never takes a bet.
 *
 * It serves the app itself on a random free port with the PRODUCTION headers
 * from _headers, CSP included, so a policy that would break the app on a
 * phone breaks this first.
 * ========================================================================= */

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".svg": "image/svg+xml", ".png": "image/png",
};

/* The production headers, parsed from _headers (Cloudflare Pages format:
 * a path line, then indented "Name: value" lines). Only "/*" and exact or
 * trailing-* paths are supported, which is all that file uses. */
async function loadHeaders() {
  let text = "";
  try { text = await readFile(join(ROOT, "_headers"), "utf8"); } catch { return []; }
  const rules = [];
  let cur = null;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) { cur = { path: line.trim(), headers: {} }; rules.push(cur); continue; }
    const i = line.indexOf(":");
    if (cur && i > 0) cur.headers[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return rules;
}
const HEADER_RULES = await loadHeaders();
function headersFor(urlPath) {
  const out = {};
  for (const r of HEADER_RULES) {
    const hit = r.path.endsWith("*") ? urlPath.startsWith(r.path.slice(0, -1)) : urlPath === r.path;
    if (hit) Object.assign(out, r.headers);
  }
  return out;
}

/* A static server small enough to not be a dependency. */
function serve() {
  const server = createServer(async (req, res) => {
    try {
      // normalize() collapses any ../ before it can escape ROOT.
      const rel = normalize(decodeURIComponent(req.url.split("?")[0]));
      const path = join(ROOT, rel === "/" ? "index.html" : rel);
      if (!path.startsWith(ROOT)) { res.writeHead(403).end(); return; }
      const body = await readFile(path);
      res.writeHead(200, {
        "Content-Type": TYPES[extname(path)] || "application/octet-stream",
        // The worker must never be served from cache, or a bad one outlives
        // the deploy meant to replace it. Same reasoning as production.
        "Cache-Control": "no-store",
        // Then the production headers, CSP included, so a policy that would
        // break the app breaks this test first.
        ...headersFor(req.url.split("?")[0]),
      }).end(body);
    } catch {
      res.writeHead(404).end("not found");
    }
  });
  return new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server)));
}

/* ----------------------------------------------------------------------------
 * ESPN, served from the recorded fixtures.
 *
 * WHAT THIS IS AND IS NOT. The fixtures are real ESPN answers recorded on
 * 2026-12-02, so the app is parsing ESPN's actual shapes, not a stub written
 * from the same understanding as the parser. But they are a snapshot: this
 * proves the app handles what ESPN sent THAT DAY, and only `npm run probe`
 * against the live API says ESPN still sends it.
 *
 * Boards are filtered to the requested US-Eastern day, the way ESPN's
 * `dates=` parameter works, and a test can rewrite an event (`patches`) to
 * play it forward to a final. The CORS header is ESPN's own value, checked
 * with curl on 2026-12-02 for every host the app calls.
 * ------------------------------------------------------------------------- */
const FX_DIR = join(ROOT, "test/fixtures/espn");
const fxCache = new Map();
async function fx(name) {
  if (!fxCache.has(name)) fxCache.set(name, JSON.parse(await readFile(join(FX_DIR, `${name}.json`), "utf8")));
  return fxCache.get(name);
}

const BOARDS = {
  "football/nfl": ["nfl-week", "nfl-final"],
  "football/college-football": ["ncaaf"],
  "basketball/nba": ["nba-day", "nba-final"],
  "basketball/mens-college-basketball": ["ncaam"],
  "basketball/wnba": [],                 // off-season: ESPN answers with no events
  "baseball/mlb": ["mlb"],
  "hockey/nhl": ["nhl-day", "nhl-final"],
  "soccer/usa.1": ["mls", "mls-final"],
  "soccer/eng.1": ["epl"],
  "soccer/uefa.champions": [],
  "mma/ufc": ["ufc"],
  "golf/pga": ["golf"],
};
const ROSTERS = { "12": "nfl-roster-12", "14": "nfl-roster-14" };
const PROPS_EVENT = "401873096";
const ESPN_HEADERS = { "access-control-allow-origin": "*" };

/* December, so US Eastern is UTC-5. */
const etKey = (iso) => new Date(Date.parse(iso) - 5 * 3600_000).toISOString().slice(0, 10).replaceAll("-", "");

const patches = new Map();   // event id → (event) => event
let espnUp = true;
const espnUnexpected = [];

async function boardFor(path, date) {
  const parts = await Promise.all(BOARDS[path].map(fx));
  const seen = new Set();
  let events = parts.flatMap((p) => p.events ?? []).filter((e) => !seen.has(e.id) && seen.add(e.id));
  // Golf's board is "the current tournament" whatever the day.
  if (date && path !== "golf/pga") events = events.filter((e) => etKey(e.date) === date);
  events = events.map((e) => (patches.has(e.id) ? patches.get(e.id)(structuredClone(e)) : e));
  return { ...(parts[0] ?? {}), events };
}

async function espnAnswer(url) {
  const u = new URL(url);
  let m = u.pathname.match(/^\/apis\/site\/v2\/sports\/([^/]+\/[^/]+)\/(.+)$/);
  if (u.hostname === "site.api.espn.com" && m) {
    const [, path, rest] = m;
    if (rest === "scoreboard" && BOARDS[path]) return boardFor(path, u.searchParams.get("dates"));
    const r = rest.match(/^teams\/(\d+)\/roster$/);
    if (r && path === "football/nfl" && ROSTERS[r[1]]) return fx(ROSTERS[r[1]]);
    return null;
  }
  m = u.pathname.match(/^\/v2\/sports\/[^/]+\/leagues\/[^/]+\/events\/(\d+)\/competitions\/(\d+)\/odds(\/\d+\/propBets)?$/);
  if (u.hostname === "sports.core.api.espn.com" && m) {
    const [, eventId, compId, props] = m;
    if (props) {
      const page = Number(u.searchParams.get("page")) || 1;
      if (eventId === PROPS_EVENT && page === 1) return { ...(await fx("nfl-props")), pageCount: 1 };
      return { count: 0, pageCount: 1, items: [] };
    }
    return (await fx("ufc-odds")).odds[compId] ?? { count: 0, items: [] };
  }
  return null;
}

/* Play a recorded, not-yet-started event forward to a final. The status
 * object is copied from a REAL final in the recorded data, so the app sees
 * exactly the shape ESPN sends when a game ends. */
const FINAL_STATUS = (await fx("nba-final")).events[0].competitions[0].status;
function finalize(homeScore, awayScore) {
  return (e) => {
    e.status = structuredClone(FINAL_STATUS);
    e.competitions[0].status = structuredClone(FINAL_STATUS);
    for (const c of e.competitions[0].competitors) {
      const mine = c.homeAway === "home" ? homeScore : awayScore;
      const theirs = c.homeAway === "home" ? awayScore : homeScore;
      c.score = String(mine);
      c.winner = mine > theirs;
    }
    return e;
  };
}

const results = [];
function check(name, pass, detail = "") {
  results.push({ name, pass, detail });
  console.log(`  ${pass ? "ok  " : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}

let server, browser;

/* Anything that throws below is a failure of the app, not of the harness —
 * report it as one and still print the tally, so a broken run reads the same
 * way as a failing one. */
try {

const _server = await serve();
server = _server;
const base = `http://127.0.0.1:${server.address().port}/`;

browser = await chromium.launch({
  // Pre-installed in the agent sandbox. Falls back to Playwright's own copy
  // elsewhere, so this works on a laptop too.
  executablePath: process.env.CHROMIUM_PATH || "/opt/pw-browsers/chromium",
}).catch(() => chromium.launch());

const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  // Pinned, because "today", kickoffs and the date strip are all local-time
  // decisions; a run in another zone must still see the same day.
  timezoneId: "America/New_York",
  locale: "en-US",
  userAgent:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) " +
    "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile Safari/604.1",
});

/* "Now" is pinned to the day the fixtures were recorded, before the evening's
 * tip-offs, and moved forward by hand to play games out. setFixedTime keeps
 * timers running, so toasts and timeouts still behave. */
const T0 = "2026-12-02T18:00:00Z";   // 1 pm ET: tonight's NBA/NHL games not started
const T1 = "2026-12-03T03:00:00Z";   // 10 pm ET: those games long enough over to settle
const T2 = "2026-12-04T05:00:00Z";   // midnight ET: Thursday night football over too
await ctx.clock.setFixedTime(new Date(T0));

const ESPN_HOSTS = /^https:\/\/(site|sports\.core)\.api\.espn\.com\//;
async function serveEspn(route) {
  if (!espnUp) return route.abort("internetdisconnected");
  const url = route.request().url();
  const json = await espnAnswer(url).catch(() => null);
  if (!json) {
    espnUnexpected.push(url);
    return route.fulfill({ status: 404, headers: ESPN_HEADERS, body: "{}" });
  }
  return route.fulfill({
    status: 200,
    headers: { ...ESPN_HEADERS, "content-type": "application/json;charset=UTF-8" },
    body: JSON.stringify(json),
  });
}
await ctx.route(ESPN_HOSTS, serveEspn);

/* ESPN's image host: team logos and fighters' photos.
 *
 * A STUB, NOT EVIDENCE. Every logo is the same real Rams logo and every photo
 * the same real Adesanya photo, both saved from ESPN's resizer on 2026-12-03
 * at the sizes the app asks for. That proves the app asks for the right kind
 * of URL, through the real CSP, and handles both answers; it proves nothing
 * about whether ESPN still serves them (`npm run probe` checks that).
 *
 * NO_PHOTO is real, though: on 2026-12-03 these two fighters on the recorded
 * card answered 404 (a 1-byte text/html body), and this answers the same. */
const IMG_HOST = /^https:\/\/a\.espncdn\.com\//;
const NO_PHOTO = new Set(["5212599", "5292007"]);
const IMG_FX = {
  logo: await readFile(join(ROOT, "test/fixtures/espn/img/logo-lar.png")),
  photo: await readFile(join(ROOT, "test/fixtures/espn/img/headshot-4285679.png")),
};
const photoIdOf = (url) => {
  try { return /^\/i\/headshots\/mma\/players\/full\/(\d+)\.png$/.exec(new URL(url).searchParams.get("img") ?? "")?.[1] ?? null; }
  catch { return null; }
};
const missingPhoto = (url) => NO_PHOTO.has(photoIdOf(url));
const imgRequests = [];
async function serveImage(route) {
  if (!espnUp) return route.abort("internetdisconnected");
  const url = route.request().url();
  imgRequests.push(url);
  const u = new URL(url);
  const img = u.searchParams.get("img") ?? "";
  const kind = u.pathname !== "/combiner/i" ? null
    : /^\/i\/teamlogos\/[a-z0-9-]+\/500\/(scoreboard\/)?[a-z0-9-]+\.png$/.test(img) && u.searchParams.get("w") === "96" ? "logo"
    : photoIdOf(url) && u.searchParams.get("w") === "132" ? "photo" : null;
  if (!kind) {
    espnUnexpected.push(url);
    return route.fulfill({ status: 404, contentType: "text/html", body: " " });
  }
  if (kind === "photo" && missingPhoto(url)) return route.fulfill({ status: 404, contentType: "text/html", body: " " });
  return route.fulfill({ status: 200, headers: { ...ESPN_HEADERS, "content-type": "image/png" }, body: IMG_FX[kind] });
}
await ctx.route(IMG_HOST, serveImage);

const problems = [];
const page = await ctx.newPage();
// While ESPN is deliberately unreachable the browser logs each refused
// request whether or not the app handles it. Everything else still counts.
const expectedNoise = (t) => !espnUp && /ERR_INTERNET_DISCONNECTED|ERR_FAILED|Failed to load resource/i.test(t);
// A fighter ESPN has no photo of is a real 404 the app handles (it keeps
// the initials); only those exact photos are excused.
page.on("console", (m) => {
  if (m.type() === "error" && !expectedNoise(m.text()) && !missingPhoto(m.location()?.url ?? "")) problems.push(`console: ${m.text()}`);
});
page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
page.on("response", (r) => { if (r.status() >= 400 && !missingPhoto(r.url())) problems.push(`${r.status()}: ${r.url()}`); });
// The app asks for confirmation before destructive actions; accept them.
page.on("dialog", (d) => d.accept());

console.log("\nshell");
await page.goto(base, { waitUntil: "networkidle" });

check("boots with exactly one view showing",
  (await page.locator(".view.active").count()) === 1);

const secondTab = page.locator(".tab").nth(1);
const wanted = await secondTab.getAttribute("data-view");
await secondTab.click();
await page.waitForTimeout(200);

/*
 * Count BEFORE reading the id. If a switch leaves the old view active too,
 * the count is the check that names the bug — and reading an attribute off a
 * selector matching two elements throws in strict mode, which would abort the
 * run with a stack trace instead of reporting the failure.
 */
const activeCount = await page.locator(".view.active").count();
check("switching leaves exactly one view active", activeCount === 1,
  activeCount === 1 ? "" : `${activeCount} views carry .active`);
check("the switched-to view is the active one",
  (await page.locator(".view.active").first().getAttribute("id")) === `view-${wanted}`);
check("active tab marks aria-current",
  (await secondTab.getAttribute("aria-current")) === "page");

console.log("\nlayout");
/*
 * The check that matters here: tall content overlapping the fixed tab bar
 * because a container lost its bottom padding. So we make the page genuinely
 * tall, scroll to the very bottom, and assert the last line clears the bar.
 *
 * Deliberately NOT asserted: that the tab bar's bottom edge equals the
 * viewport height. `.tabbar` is `position: fixed; bottom: 0`, so that is true
 * by construction whatever else is broken — it can never fail.
 */
const layout = await page.evaluate(() => {
  const root = getComputedStyle(document.documentElement);
  const view = document.querySelector(".view.active");

  const probe = document.createElement("div");
  probe.id = "__probe";
  probe.style.height = "1600px";
  const tail = document.createElement("div");
  tail.id = "__tail";
  tail.textContent = "last line of content";
  view.append(probe, tail);

  window.scrollTo(0, document.documentElement.scrollHeight);

  return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => {
    const tailBox = document.getElementById("__tail").getBoundingClientRect();
    const barTop = document.querySelector(".tabbar").getBoundingClientRect().top;
    probe.remove(); tail.remove();
    done({
      hScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      tailBottom: Math.round(tailBox.bottom),
      barTop: Math.round(barTop),
      bg: root.backgroundColor,
      safeB: root.getPropertyValue("--safe-b").trim(),
      tabbarH: root.getPropertyValue("--tabbar-h").trim(),
    });
  })));
});
check("no horizontal scroll", !layout.hScroll);
check("content at the bottom clears the tab bar", layout.tailBottom <= layout.barTop,
  `content ends at ${layout.tailBottom}, bar starts at ${layout.barTop}`);
check("root paints a background", layout.bg !== "rgba(0, 0, 0, 0)", layout.bg);
check("safe-area and chrome-height tokens exist", !!layout.safeB && !!layout.tabbarH,
  `--safe-b: "${layout.safeB}", --tabbar-h: "${layout.tabbarH}"`);

console.log("\ninstall offer");
// This context is an iPhone UA, so the offer must be the iOS instructions.
check("offer is visible on iOS", await page.locator("#install-btn").isVisible());
await page.locator("#install-btn").click();
await page.waitForTimeout(300);
check("sheet opens", await page.locator("#install-overlay").isVisible());
check("sheet draws the share glyph",
  (await page.locator("#install-body svg.install-glyph").count()) > 0);
await page.keyboard.press("Escape");
await page.waitForTimeout(250);
check("Escape closes the sheet", !(await page.locator("#install-overlay").isVisible()));

console.log("\nservice worker");
check("worker activates",
  (await page.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    return r ? (r.active ? "active" : "waiting") : "none";
  })) === "active");

console.log("\nstate");
const state = await page.evaluate(async () => {
  const s = await import("./js/store.js");
  const out = {};
  localStorage.clear();

  const fresh = s.loadState();
  out.versioned = typeof fresh.v === "number";
  out.namespacedKey = /:v\d+$/.test(s.STORAGE_KEY);
  out.startsWith100 = fresh.wallet.gold === 100;

  fresh.settings.sound = false;
  s.saveState(fresh);
  out.roundTrip = s.loadState().settings.sound === false;

  // The three ways a save goes bad. None may throw, all must fall back.
  localStorage.setItem(s.STORAGE_KEY, "{ not json");
  out.survivesCorrupt = s.loadState().settings.sound === true;
  localStorage.setItem(s.STORAGE_KEY, JSON.stringify({ v: 9999 }));
  out.survivesFutureVersion = s.loadState().v === fresh.v;
  localStorage.setItem(s.STORAGE_KEY, JSON.stringify({ nope: true }));
  out.survivesGarbageShape = s.loadState().v === fresh.v;

  localStorage.clear();
  const dump = s.exportState({ ...s.loadState(), settings: { sound: false } });
  out.exportImports = s.importState(dump)?.settings.sound === false;
  out.rejectsForeignExport = s.importState('{"app":"other","v":1,"state":{"v":1}}') === null;

  // Must resolve rather than throw on every browser, including ones with no
  // Storage API at all — it is called unawaited at boot, so a rejection there
  // would surface as an unhandled promise rejection.
  out.persistenceResolves = typeof (await s.requestPersistence()) === "boolean";
  localStorage.clear();
  return out;
}).catch((err) => {
  // A store that throws is the exact failure these cases exist to catch, so
  // it has to read as a failed check rather than a dead test run.
  check("store never throws", false, String(err).split("\n")[0]);
  return {};
});
check("key is namespaced and versioned", state.namespacedKey);
check("fresh state carries a version", state.versioned);
check("a fresh wallet holds 100 gold", state.startsWith100);
check("saves and reloads", state.roundTrip);
check("survives corrupt JSON", state.survivesCorrupt);
check("survives a future version", state.survivesFutureVersion);
check("survives an unrecognised shape", state.survivesGarbageShape);
check("export round-trips", state.exportImports);
check("rejects another app's export", state.rejectsForeignExport);
check("persistence request resolves, never throws", state.persistenceResolves);

/* ------------------------------------------------------------------------
 * Sports King: scores and play-money bets, end to end.
 * ---------------------------------------------------------------------- */

const STORE_KEY = "sportsbook:v2";
/* SMOKE_SHOTS=<dir> npm test saves a screenshot at each step below, for
 * looking at the screens without a phone. Off by default. */
const shot = async (name) => {
  if (process.env.SMOKE_SHOTS) await page.screenshot({ path: join(process.env.SMOKE_SHOTS, `${name}.png`), scale: "css" });
};
const readState = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || "null"), STORE_KEY);
const tab = async (name) => { await page.locator(`.tab[data-view="${name}"]`).click(); await page.waitForTimeout(80); };
const gold = () => page.locator("#gold-amount").textContent();
const waitGold = (value) => page.waitForFunction(
  (v) => document.getElementById("gold-amount")?.textContent === v, String(value), { timeout: 15000 });
const card = (id) => page.locator(`#view-games .event-card[data-event-id="${id}"]`);
const sheet = page.locator("#detail-sheet");
const closeSheet = async () => { await page.keyboard.press("Escape"); await sheet.waitFor({ state: "hidden" }); };
/** The multipliers shown in one market of the open game sheet. */
const mults = (market) => market.locator(".price-mult").allTextContents()
  .then((t) => t.map((s) => Number(s.replace(/[^\d.]/g, ""))));
async function openGame(id) {
  await card(id).locator(".event-main").click();
  await sheet.waitFor({ state: "visible" });
  await page.locator("#detail-body .game-sheet, #detail-body .market").first().waitFor();
}
async function placeFromSheet(marketIndex, optionIndex, stake) {
  await page.locator("#detail-body .market").nth(marketIndex).locator(".price-btn").nth(optionIndex).click();
  const slip = page.locator("#detail-body .bet-slip");
  await slip.waitFor();
  if (stake === "all") await slip.locator(".chip", { hasText: "All in" }).click();
  else await slip.locator(".stake-input").fill(String(stake));
  const btn = slip.locator(".btn-primary");
  const dec = Number((await slip.locator(".slip-price").textContent()).match(/×([\d.]+)/)[1]);
  await btn.click();
  await slip.waitFor({ state: "detached" });
  return dec;
}

console.log("\nsportsbook shell");

check("the page is served with the production CSP from _headers",
  ((await (await fetch(base)).headers.get("content-security-policy")) ?? "")
    .includes("connect-src 'self' https://site.api.espn.com https://sports.core.api.espn.com"));

// A hostile team name, planted in a REAL recorded event: ESPN text is
// rendered as text, never parsed as markup.
const HOSTILE = '<img src="x" onerror="window.__pwned=1">Gophers';
patches.set("401921877", (e) => {
  const t = e.competitions[0].competitors.find((c) => c.homeAway === "away").team;
  Object.assign(t, { displayName: HOSTILE, shortDisplayName: HOSTILE, name: HOSTILE, abbreviation: HOSTILE });
  return e;
});

await page.reload({ waitUntil: "networkidle" });
const tabOrder = await page.locator(".tab").evaluateAll((els) => els.map((e) => e.dataset.view));
check("three tabs, in the decided order: games, bets, record",
  JSON.stringify(tabOrder) === JSON.stringify(["games", "bets", "record"]), tabOrder.join(","));
check("opens on Games", (await page.locator(".view.active").getAttribute("id")) === "view-games");
check("the balance starts at 100 gold", (await gold()) === "100");
check("the top bar shows the logo and the name Sports King",
  (await page.evaluate(() => { const i = document.querySelector(".topbar .brand-logo"); return !!i && i.complete && i.naturalWidth > 0; }))
  && (await page.locator(".topbar .brand-name").textContent()) === "Sports King");
check("installed, it is called Sports King on the home screen",
  (await (await fetch(new URL("manifest.webmanifest", base))).json()).short_name === "Sports King"
  && (await page.title()) === "Sports King");
check("gold is drawn as a gold bar, never as the coin emoji",
  (await page.evaluate(() => {
    const bar = document.querySelector("#gold-btn svg.gold-bar");
    return !!bar && bar.getBoundingClientRect().width > 0 && !document.body.innerText.includes("\u{1FA99}");
  })));
await page.locator("#settings-btn").click();
check("the gear opens Settings", (await page.locator(".view.active").getAttribute("id")) === "view-settings");
check("on Settings, no tab claims to be current", (await page.locator('.tab[aria-current="page"]').count()) === 0);
await page.locator("#gold-btn").click();
check("tapping the balance opens the Record", (await page.locator(".view.active").getAttribute("id")) === "view-record");
await tab("games");

console.log("\ngames (recorded ESPN, Wed 2 Dec 2026, 1 pm ET)");
await card("401910076").waitFor();
await page.locator('#view-games .league-section[data-league="pga"] .tourney-card').waitFor();
check("tonight's NBA games are listed", (await page.locator('.league-section[data-league="nba"] .event-card').count()) === 4);
check("last night's finals are not mixed into today",
  (await card("401910068").count()) === 0);
check("every NBA game shows a two-way price before tip-off",
  (await page.locator('.league-section[data-league="nba"] .event-card .odds-strip:not(.three)').count()) === 4);
check("a soccer match offers home, draw and away",
  (await page.locator('.league-section[data-league="epl"] .odds-strip.three').count()) > 0
  && (await page.locator('.league-section[data-league="epl"] .odds-strip.three').first().locator(".price-btn").count()) === 3);
check("a cancelled match is shown but takes no bets",
  (await card("401933720").count()) === 1 && (await card("401933720").locator(".odds-strip").count()) === 0);
check("leagues with nothing today stay off the page",
  (await page.locator('.league-section[data-league="nfl"]').count()) === 0);
check("golf shows the tournament field", (await page.locator(".tourney-card .tourney-player").count()) > 0);
check("a team name from the feed is rendered as text, never as markup",
  (await page.locator("#view-games .event-card img:not(.badge-img)").count()) === 0
  && (await card("401921877").textContent()).includes("<img")
  && !(await page.evaluate(() => window.__pwned)));
await shot("1-games");
patches.delete("401921877");

/* Logos replace the letters only once they have loaded; until then, and if
 * they never do, the letters on the team colour stay (js/dom.js, badge()). */
const nbaBadges = page.locator('.league-section[data-league="nba"] .team-badge');
await page.locator('.league-section[data-league="nba"]').scrollIntoViewIfNeeded();   // lazy images load near the screen
await page.waitForFunction(() => document.querySelectorAll('.league-section[data-league="nba"] .team-badge.has-img').length === 8,
  null, { timeout: 8000 }).catch(() => {});
check("every NBA team shows its logo, loaded through the production CSP",
  (await nbaBadges.count()) === 8
  && (await nbaBadges.evaluateAll((bs) => bs.every((b) => {
    const i = b.querySelector("img.badge-img");
    return b.classList.contains("has-img") && i?.complete && i.naturalWidth > 0 && getComputedStyle(i).opacity === "1";
  }))));
check("logos are asked for small, from ESPN's resizer, with no referrer",
  (await nbaBadges.locator("img").evaluateAll((is) => is.every((i) =>
    /^https:\/\/a\.espncdn\.com\/combiner\/i\?img=\/i\/teamlogos\/nba\/500\/scoreboard\/[a-z]+\.png&w=96&h=96$/.test(i.src)
    && i.referrerPolicy === "no-referrer" && i.loading === "lazy"))));

await page.locator("#view-games .date-btn", { hasText: "Sat 5" }).click();
const fighters = page.locator('.league-section[data-league="ufc"] .team-badge.is-fighter');
await fighters.first().waitFor();
await page.locator('.league-section[data-league="ufc"]').scrollIntoViewIfNeeded();
await page.waitForFunction(() => document.querySelectorAll('.league-section[data-league="ufc"] .team-badge.has-img').length > 0,
  null, { timeout: 8000 }).catch(() => {});
const ufcBadges = await fighters.evaluateAll((bs) => bs.map((b) => ({
  src: b.querySelector("img")?.src ?? "", has: b.classList.contains("has-img"), text: b.textContent, img: !!b.querySelector("img"),
})));
const shown = ufcBadges.filter((b) => b.has);
check("UFC fighters show their photo, cropped round",
  shown.length > 0 && shown.every((b) => /\/i\/headshots\/mma\/players\/full\/\d+\.png&w=132&h=96$/.test(b.src))
  && (await fighters.first().evaluate((b) => getComputedStyle(b).borderRadius)) === "50%",
  `${shown.length} of ${ufcBadges.length}`);
// Daniyalbekov (5212599) is on the recorded card and has no photo at ESPN.
const noPhoto = page.locator('.league-section[data-league="ufc"] .score-side', { hasText: "Daniyalbekov" }).locator(".team-badge");
await noPhoto.scrollIntoViewIfNeeded();
// Settled = the photo request has been answered: either way, the img has
// been removed or has loaded. Not "has no .has-img", which is also how it
// starts out.
await noPhoto.evaluate((b) => new Promise((ok) => {
  const done = () => { const i = b.querySelector("img"); return !i || i.complete; };
  if (done()) return ok();
  const t = setInterval(() => { if (done()) { clearInterval(t); ok(); } }, 50);
  setTimeout(() => { clearInterval(t); ok(); }, 8000);
}));
check("a fighter ESPN has no photo of keeps their initials, not a broken image",
  (await noPhoto.count()) === 1
  && (await noPhoto.evaluate((b) => !b.querySelector("img") && !b.classList.contains("has-img")
    && b.textContent === "AD" && getComputedStyle(b).color !== "rgba(0, 0, 0, 0)")),
  JSON.stringify(await noPhoto.evaluate((b) => ({ cls: b.className, text: b.textContent, img: !!b.querySelector("img") }))));
await shot("1b-ufc");
await page.locator("#view-games .date-btn", { hasText: "Today" }).click();
await card("401910076").waitFor();

console.log("\na game and its prices");
await openGame("401910076");
const markets = page.locator("#detail-body .market");
check("a game offers winner, spread and total", (await markets.count()) >= 3);
check("the price is the market's line with the margin removed",
  /house margin removed/.test(await page.locator("#detail-body .market-source").first().textContent()));
await shot("2-game-sheet");
let fair = true;
for (let i = 0; i < 3; i++) {
  const d = await mults(markets.nth(i));
  const book = d.reduce((s, x) => s + 1 / x, 0);
  // Rounding to 2 dp can move a two-way book by about ±1%; a real book's
  // margin is 4-5%.
  if (Math.abs(book - 1) > 0.012) fair = false;
}
check("every market is fair: the chances add up to 100%, no house edge", fair);

await markets.first().locator(".price-btn").nth(1).click();
await page.locator("#detail-body .bet-slip").waitFor();
await shot("3-bet-slip");
await markets.first().locator(".price-btn").nth(1).click();   // deselect again
await page.locator("#detail-body .bet-slip").waitFor({ state: "detached" });
const decA = await placeFromSheet(0, 1, 30);               // Pistons (home) to win
await waitGold(70);
check("placing a bet takes the stake from the balance", (await gold()) === "70");
check("the bet is confirmed", /Bet placed/.test(await page.locator("#toast").textContent()));
let st = await readState();
const betA = Object.values(st.bets).find((b) => b.event === "401910076");
check("the bet is saved with its price locked in", !!betA && betA.status === "open" && betA.stake === 30 && betA.dec === decA,
  betA ? `${betA.stake} at ${betA.dec}` : "no bet saved");
check("the game sheet lists the bet", (await page.locator("#detail-body .bet-mini").count()) === 1);
await closeSheet();
await shot("4-games-after-bet");
check("the game card shows gold riding on it", (await card("401910076").locator(".event-riding").count()) === 1);

console.log("\nopen bets");
// Tapping a price on the card opens the game with that pick already in the slip.
await card("401910077").locator(".odds-strip .price-btn").last().click();
await page.locator("#detail-body .bet-slip").waitFor();
await page.locator("#detail-body .bet-slip .stake-input").fill("10");
await page.locator("#detail-body .bet-slip .btn-primary").click();
await waitGold(60);
await closeSheet();
await tab("bets");
check("the Bets tab lists both open bets", (await page.locator("#view-bets .bet-row").count()) === 2);
await page.locator("#view-bets .bet-row", { hasText: "76ers" }).locator(".bet-cancel").click();
await waitGold(70);
check("cancelling before the start refunds the stake", (await gold()) === "70"
  && (await page.locator("#view-bets .bet-row").count()) === 1);

console.log("\nall in");
await tab("games");
await openGame("401892840");
await placeFromSheet(0, 0, "all");                         // Lightning (away), everything left
await waitGold(0);
st = await readState();
check("going all in leaves zero gold", st.wallet.gold === 0);
check("no refill while bets are still riding", st.wallet.resets === 0);
await closeSheet();
await openGame("401910078");
await page.locator("#detail-body .market").first().locator(".price-btn").first().click();
await page.locator("#detail-body .bet-slip").waitFor();
check("with no gold left, the slip refuses the bet and says why",
  (await page.locator("#detail-body .bet-slip .btn-primary").isDisabled())
  && ((await page.locator("#detail-body .bet-slip .form-error").textContent()) ?? "").length > 0);
await closeSheet();

console.log("\nsettlement (10 pm ET: the games are over)");
patches.set("401910076", finalize(112, 104));              // Pistons win: bet A wins
patches.set("401892840", finalize(4, 2));                  // Canadiens win: all-in loses
await ctx.clock.setFixedTime(new Date(T1));
await page.reload({ waitUntil: "networkidle" });
const paid = Math.round(30 * decA);
await waitGold(paid);
st = await readState();
const settled = Object.values(st.bets);
check("a winning bet pays stake × price", (await gold()) === String(paid), `expected ${paid}`);
check("both bets settle on launch, once each",
  settled.length === 2 && settled.filter((b) => b.status === "won").length === 1
  && settled.filter((b) => b.status === "lost").length === 1);
check("with gold back, there is no refill", st.wallet.resets === 0);
check("the final score is on the card", (await card("401910076").textContent()).includes("112"));
check("a finished game offers no prices", (await card("401910076").locator(".odds-strip").count()) === 0);
await tab("bets");
await page.locator("#view-bets .segmented button", { hasText: "Settled" }).click();
await shot("5-bets-settled");
check("Settled lists the win and the loss",
  (await page.locator("#view-bets .badge-good").count()) === 1 && (await page.locator("#view-bets .badge-bad").count()) === 1);
await tab("record");
check("the record counts one win and one loss",
  ((await page.locator("#view-record .stat-tile", { hasText: "Record" }).locator(".stat-value").textContent()) ?? "") === "1–1");
await shot("6-record");
check("the Record's balance carries the gold bar too",
  (await page.locator("#view-record .hero-value svg.gold-bar").count()) === 1);
check("the gold chart draws", (await page.locator("#view-record svg.chart .chart-line").count()) === 1);

console.log("\nplayer props (Thursday night football)");
await tab("games");
await page.locator("#view-games .date-btn", { hasText: "Tomorrow" }).click();
await card(PROPS_EVENT).waitFor();
await openGame(PROPS_EVENT);
await page.locator("#detail-body button", { hasText: "Show player props" }).click();
await page.locator("#detail-body .prop-player").first().waitFor({ timeout: 15000 });
const propText = await page.locator("#detail-body").textContent();
await page.locator("#detail-body .prop-player").first().scrollIntoViewIfNeeded();
await shot("7-props");
check("player lines load for both teams", (await page.locator("#detail-body .prop-team").count()) === 2
  && (await page.locator("#detail-body .prop-row").count()) > 10);
check("a receiving-yards line is offered at even money",
  /Receiving yards/i.test(propText)
  && (await page.locator("#detail-body .prop-row", { hasText: /Receiving yards/i }).first().locator(".price-mult").first().textContent()) === "×2.00");
check("touchdown scorer chances are marked as estimates", /estimated/i.test(propText));
await placeFromSheet(0, 0, "all");                         // Chiefs (away), all in again
await waitGold(0);
await closeSheet();

console.log("\nbust and refill (midnight ET: the Chiefs lost)");
patches.set(PROPS_EVENT, finalize(27, 20));
await ctx.clock.setFixedTime(new Date(T2));
await page.reload({ waitUntil: "networkidle" });
await waitGold(100);
st = await readState();
check("out of gold with nothing riding refills to 100", st.wallet.gold === 100 && st.wallet.resets === 1);
check("the refill starts a new run and says so",
  st.wallet.run === 2 && /fresh 100/.test(await page.locator("#toast").textContent()));
check("the losing bet is still in the history", Object.values(st.bets).filter((b) => b.status === "lost").length === 2);

console.log("\ndata check");
await page.locator("#settings-btn").click();
await page.locator("#view-settings button", { hasText: "Run check" }).click();
await page.locator("#view-settings .stat-table").waitFor({ timeout: 20000 });
const rows = await page.locator("#view-settings .stat-table tbody tr").allTextContents();
check("Settings checks every league against the feed", rows.length === 12 && rows.every((r) => r.includes("✓")),
  rows.filter((r) => !r.includes("✓")).join(" | "));
await tab("games");

console.log("\ndesktop window");
/*
 * Reported 2026-12-03 from desktop Chrome: the Games list would not scroll
 * with the mouse wheel or trackpad (only the keyboard moved it). Cause, found
 * by reproducing it here: body was a scroll container that could never
 * scroll (overflow-x: hidden) and refused to hand the scroll on
 * (overscroll-behavior-y: none). See the note in css/base.css. A wheel is the
 * promise; window.scrollTo() would have passed all along.
 */
{
  const desk = await browser.newContext({ viewport: { width: 1000, height: 490 }, timezoneId: "America/New_York", locale: "en-US" });
  await desk.clock.setFixedTime(new Date(T0));
  await desk.route(ESPN_HOSTS, serveEspn);
  await desk.route(IMG_HOST, serveImage);
  const dp = await desk.newPage();
  dp.on("pageerror", (e) => problems.push(`desktop pageerror: ${e.message}`));
  await dp.goto(base, { waitUntil: "networkidle" });
  await dp.locator(".event-card").first().waitFor();
  await dp.mouse.move(500, 300);
  await dp.mouse.wheel(0, 600);
  const moved = await dp.waitForFunction(() => scrollY > 0, null, { timeout: 3000 }).then(() => true, () => false);
  check("on a desktop window, the mouse wheel scrolls the games list", moved);
  await desk.close();
}

console.log("\noffline");
await card("401869533").waitFor();
espnUp = false;
await page.reload({ waitUntil: "networkidle" });
await page.locator('#view-games .league-section[data-league="ncaaf"] .as-of.stale').waitFor({ timeout: 25000 });
check("unreachable ESPN shows the last good copy, marked offline",
  (await card("401869533").count()) === 1);
await shot("8-offline");
check("leagues with nothing saved collapse into one line instead of a wall of errors",
  (await page.locator("#view-games .load-note").count()) === 1
  && (await page.locator("#view-games .league-section").count()) === 2);
check("an offline copy shows no prices to tap", (await page.locator("#view-games .odds-strip").count()) === 0);
await page.waitForFunction(() => !document.querySelector("#view-games .team-badge img"), null, { timeout: 8000 }).catch(() => {});
check("with the image host unreachable too, every badge falls back to its letters",
  (await page.locator("#view-games .team-badge").count()) > 0
  && (await page.locator("#view-games .team-badge.has-img, #view-games .team-badge img").count()) === 0
  && (await page.locator("#view-games .team-badge").evaluateAll((bs) => bs.every((b) => b.textContent.trim().length > 0))));
await openGame("401869533");
check("an offline price never takes a bet",
  (await page.locator("#detail-body .price-btn:not([disabled])").count()) === 0
  && /Refresh to bet/.test(await page.locator("#detail-body .notice").textContent()));
await closeSheet();
await page.evaluate(() => caches.delete("sportsbook-data"));
await page.reload({ waitUntil: "networkidle" });
await page.locator("#view-games .empty-state", { hasText: "Can't reach the scores" }).waitFor({ timeout: 25000 });
check("with nothing cached it boots, says so, and stays usable",
  (await gold()) === "100" && (await tab("record"), (await page.locator(".view.active").getAttribute("id")) === "view-record"));
espnUp = true;

console.log("\nerrors");
check("no console errors, page errors or 4xx", problems.length === 0,
  problems.slice(0, 4).join(" | "));
check("the app asked ESPN only for what the fixtures cover", espnUnexpected.length === 0,
  espnUnexpected.slice(0, 3).join(" | "));

} catch (err) {
  check("run completed without an unexpected error", false,
    String(err).split("\n")[0]);
} finally {
  await browser?.close();
  server?.close();
}

/*
 * A FLOOR, not a total. A run that dies half way still prints a tally, and
 * "51/52 passed" reads almost exactly like a healthy run — it is what a
 * broken offline cache looked like when that was tried on purpose. Raise
 * this whenever you add checks.
 */
const EXPECTED_CHECKS = 83;
const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} passed\n`);
if (results.length < EXPECTED_CHECKS) {
  console.log(`FAIL  only ${results.length} checks ran; expected at least ${EXPECTED_CHECKS}\n`);
  process.exit(1);
}
process.exit(failed.length ? 1 : 0);
