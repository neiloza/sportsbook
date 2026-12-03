/* ============================================================================
 * espn.js — the ESPN adapter: URLs in, this app's shapes out.
 *
 * Pure functions, no DOM, no fetch: imported by the app, by the unit tests
 * (against RECORDED real responses in test/fixtures/espn/) and by
 * scripts/probe.mjs (against the live API). One copy of the parsing rules
 * for all three, so they cannot drift.
 *
 * ESPN's JSON API is public, keyless and undocumented. It answers with
 * `Access-Control-Allow-Origin: *` (checked 2026-12-02 on every host below),
 * which is why the app can read it straight from the phone with no server.
 * It can change without notice; docs/DATA.md lists every field read here and
 * the date it was last seen in a real response.
 *
 * THE ONE SEAM FOR URLS. Every URL the app fetches is built here, from a
 * fixed host and ids that are checked to be what ESPN's ids always are
 * (digits). The core API answers with `$ref` links on plain http://; the app
 * never follows one — it reads the id out and builds its own https URL.
 * ========================================================================= */

export const SITE = "https://site.api.espn.com/apis/site/v2/sports";
export const CORE = "https://sports.core.api.espn.com/v2/sports";

const ID = /^\d{1,12}$/;
const safeId = (id) => (ID.test(String(id)) ? String(id) : null);
const corePath = (lg) => lg.path.replace("/", "/leagues/");

/** "YYYYMMDD" for a Date, in the DEVICE's local calendar. ESPN treats the
 *  `dates` parameter as a US calendar day, which for anyone in the Americas
 *  is the day they mean by "today". Never build this from an ISO string
 *  (CLAUDE.md, Dates). */
export function dateKey(d) {
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

export function boardUrl(lg, date) {
  const q = date && /^\d{8}$/.test(date) ? `?dates=${date}` : "";
  return `${SITE}/${lg.path}/scoreboard${q}`;
}

export function summaryUrl(lg, eventId) {
  const id = safeId(eventId);
  return id ? `${SITE}/${lg.path}/summary?event=${id}` : null;
}

export function rosterUrl(lg, teamId) {
  const id = safeId(teamId);
  return id ? `${SITE}/${lg.path}/teams/${id}/roster` : null;
}

export function propsUrl(lg, eventId, provider, page = 1) {
  const id = safeId(eventId);
  const pv = safeId(provider) ?? "100";
  return id ? `${CORE}/${corePath(lg)}/events/${id}/competitions/${id}/odds/${pv}/propBets?limit=1000&page=${page | 0 || 1}` : null;
}

export function fightOddsUrl(lg, eventId, fightId) {
  const e = safeId(eventId), f = safeId(fightId);
  return e && f ? `${CORE}/${corePath(lg)}/events/${e}/competitions/${f}/odds` : null;
}

/* --- pictures ---------------------------------------------------------------
 * Team logos and UFC fighters' photos, from ESPN's image host, always through
 * its resizer (`/combiner/i?img=<path>&w=&h=`). The originals are 500px: a
 * logo is ~40 KB and a fighter's photo ~210 KB, and a busy day is a hundred
 * badges on a phone. Resized they are ~4 KB and ~16 KB (measured 2026-12-03).
 *
 * A logo URL comes from the feed (`team.logo`), so it is NOT used verbatim
 * (CLAUDE.md: never trust a third-party URL): the host must be ESPN's image
 * host, the path must look like every logo path seen (`/i/teamlogos/<league>/
 * 500/[scoreboard/]<name>.png`), and only that path is kept. The app then
 * builds the URL on IMG itself, so the CSP names one image host and no query
 * string from the feed ever reaches a request.
 *
 * The scoreboard carries no fighter photos. The photo URL is built from the
 * fighter's id, the way ESPN's own pages address them. *Seen 2026-12-03:* 26
 * of the 28 fighters on that week's card had one; the other two answered 404,
 * and their badge keeps its initials (js/dom.js). */
export const IMG = "https://a.espncdn.com";
const LOGO_HOST = /^a\d?\.espncdn\.com$/;
const LOGO_PATH = /^\/i\/teamlogos\/[a-z0-9-]{1,40}\/500(?:\/scoreboard)?\/[a-z0-9-]{1,40}\.png$/i;

export function logoUrl(raw) {
  let u;
  try { u = new URL(String(raw ?? "")); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.port || u.username || !LOGO_HOST.test(u.hostname)) return null;
  return LOGO_PATH.test(u.pathname) ? `${IMG}/combiner/i?img=${u.pathname}&w=96&h=96` : null;
}

export function fighterPhotoUrl(athleteId) {
  const id = safeId(athleteId);
  // 132x96 keeps the original's shape; the badge crops it to a circle.
  return id ? `${IMG}/combiner/i?img=/i/headshots/mma/players/full/${id}.png&w=132&h=96` : null;
}

/* --- status ----------------------------------------------------------------
 * ESPN's `state` is pre / in / post. Finality is `completed`, NOT the status
 * name: soccer finishes as STATUS_FULL_TIME and the NHL as STATUS_FINAL with
 * "Final/SO" in the detail. A game that is "post" but not completed was
 * cancelled, abandoned or forfeited; every one of those refunds its bets,
 * which is the safe direction to be wrong in. */
export function eventStatus(st) {
  const t = st?.type ?? {};
  const name = String(t.name ?? "");
  if (/CANCEL|FORFEIT|ABANDON/.test(name)) return "cancelled";
  if (/POSTPONED/.test(name)) return "postponed";
  if (t.state === "post") return t.completed ? "final" : "cancelled";
  if (t.state === "in") return "live";
  return "scheduled";
}

/* Soccer winner and total markets settle on 90 minutes. ESPN's scoreboard
 * reports only the final score, so a match that went to extra time or
 * penalties cannot be settled on 90 minutes and its bets are refunded.
 * ASSUMPTION (unverified — no such match in the recorded data): the status
 * name or short detail mentions AET / Pens / extra time. */
export function wentToExtraTime(st) {
  const t = st?.type ?? {};
  return /(^|_)(AET|PEN|PENALTIES|EXTRA_TIME|SHOOTOUT)(_|$)/.test(String(t.name ?? "")) ||
    /\b(AET|Pens?|ET)\b/i.test(String(t.shortDetail ?? t.detail ?? ""));
}

/* --- odds ------------------------------------------------------------------ */

/** An American price as a number, or null. "EVEN" is +100; anything between
 *  -100 and +100 is not a valid American price and is rejected. */
export function american(v) {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) && Math.abs(v) >= 100 ? v : null;
  const s = String(v).trim().toUpperCase();
  if (s === "EVEN" || s === "EV") return 100;
  const n = Number(s.replace(/^\+/, ""));
  return Number.isFinite(n) && Math.abs(n) >= 100 ? n : null;
}

/** "o42.5" / "u42.5" / "+2.5" / 42.5 → 42.5. Lines are always on a half or
 *  whole point; anything else is a parse error, not a line. */
export function lineValue(v) {
  if (v === null || v === undefined) return null;
  const n = typeof v === "number" ? v : parseFloat(String(v).trim().replace(/^[ou]/i, ""));
  return Number.isFinite(n) && Math.abs(n) < 1000 && Number.isInteger(n * 2) ? n : null;
}

/**
 * The scoreboard's odds block. Two layouts exist in the same response: the
 * newer `moneyline / pointSpread / total` objects with open and close prices
 * (strings), and the older `homeTeamOdds.moneyLine / spread / overUnder`
 * (numbers). The newer one is read first; "close" is the current price
 * before kickoff. `spread` (old layout) is the HOME line: "KC -2.5" with KC
 * away came back as 2.5, "DET -7.5" with DET home as -7.5.
 */
export function parseOdds(o) {
  if (!o || typeof o !== "object") return null;
  const px = (side) => american(side?.close?.odds) ?? american(side?.open?.odds);
  const ml = {
    home: px(o.moneyline?.home) ?? american(o.homeTeamOdds?.moneyLine),
    away: px(o.moneyline?.away) ?? american(o.awayTeamOdds?.moneyLine),
    draw: px(o.moneyline?.draw) ?? american(o.drawOdds?.moneyLine),
  };
  const spreadLine = lineValue(o.pointSpread?.home?.close?.line) ?? lineValue(o.pointSpread?.home?.open?.line) ?? lineValue(o.spread);
  const totalLine = lineValue(o.total?.over?.close?.line) ?? lineValue(o.total?.over?.open?.line) ?? lineValue(o.overUnder);
  return {
    provider: o.provider?.displayName ?? o.provider?.name ?? null,
    providerId: safeId(o.provider?.id),
    ml,
    spread: spreadLine === null ? null : {
      line: spreadLine,
      home: px(o.pointSpread?.home),
      away: px(o.pointSpread?.away),
    },
    total: totalLine === null || totalLine <= 0 ? null : {
      line: totalLine,
      over: px(o.total?.over),
      under: px(o.total?.under),
    },
  };
}

/**
 * A UFC fight's odds, from the core API (the scoreboard carries none for
 * MMA). `homeAthleteOdds` is the fighter with `order: 1` on the scoreboard —
 * true on all three fights recorded. The `details` text ("I. Adesanya -155")
 * names the favourite, so it is used to check the mapping: if it names the
 * other corner, the prices are swapped rather than trusted.
 */
export function parseFightOdds(json, event) {
  const o = json?.items?.[0];
  if (!o || !event) return null;
  let home = american(o.homeAthleteOdds?.moneyLine);
  let away = american(o.awayAthleteOdds?.moneyLine);
  if (home === null || away === null) return null;
  const details = String(o.details ?? "");
  const names = (s) => [s?.short, s?.name].filter(Boolean);
  const named = (s) => names(s).some((n) => details.includes(n));
  const favIsHome = home <= away;
  if ((named(event.away) && !named(event.home) && favIsHome) || (named(event.home) && !named(event.away) && !favIsHome)) {
    [home, away] = [away, home];
  }
  return { provider: o.provider?.name ?? null, providerId: safeId(o.provider?.id), ml: { home, away, draw: null }, spread: null, total: null };
}

/* --- competitors ----------------------------------------------------------- */

function initials(name) {
  const parts = String(name ?? "").split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}

/** The overall record as ESPN prints it. NFL and NBA call it "total", the
 *  NHL "ytd", the UFC "overall"/"total". */
function recordOf(records) {
  if (!Array.isArray(records) || !records.length) return null;
  const r = records.find((x) => x.type === "total" || x.type === "ytd" || x.name === "overall") ?? records[0];
  return typeof r?.summary === "string" ? r.summary : null;
}

function side(c, scored) {
  const t = c?.team, a = c?.athlete;
  const score = scored && c?.score !== undefined && c?.score !== "" ? Number(c.score) : null;
  return {
    id: safeId(c?.id) ?? safeId(t?.id),
    // A team's logo, or a fighter's photo (a fighter is a competitor with an
    // athlete and no team; their competitor id is their athlete id).
    logo: t ? logoUrl(t.logo) : null,
    photo: !t && a ? fighterPhotoUrl(c?.id) : null,
    name: t?.displayName ?? a?.displayName ?? "TBD",
    short: t?.shortDisplayName ?? a?.shortName ?? a?.displayName ?? "TBD",
    abbr: t?.abbreviation ?? initials(a?.displayName),
    color: /^[0-9a-f]{6}$/i.test(String(t?.color ?? "")) ? String(t.color).toLowerCase() : null,
    record: recordOf(c?.records),
    score: Number.isFinite(score) ? score : null,
    winner: c?.winner === true ? true : c?.winner === false ? false : null,
  };
}

/* --- boards ---------------------------------------------------------------- */

function matchFrom(event, comp, lg) {
  const status = eventStatus(comp.status ?? event.status);
  const scored = status === "live" || status === "final";
  const cs = comp.competitors ?? [];
  let home, away;
  if (lg.fights) {
    // A fight has no home team; order 1 is the corner ESPN's odds call home.
    const sorted = [...cs].sort((a, b) => (a.order ?? 9) - (b.order ?? 9));
    [home, away] = sorted;
  } else {
    home = cs.find((c) => c.homeAway === "home") ?? cs[0];
    away = cs.find((c) => c.homeAway === "away") ?? cs[1];
  }
  if (!home || !away) return null;
  const h = side(home, scored), a = side(away, scored);
  const st = comp.status ?? event.status;
  const id = safeId(lg.fights ? comp.id : event.id);
  if (!id) return null;
  return {
    id,
    league: lg.id,
    cardId: lg.fights ? safeId(event.id) : null,
    card: lg.fights ? event.name ?? null : null,
    bout: lg.fights ? comp.type?.abbreviation ?? null : null,
    name: lg.fights ? `${h.name} vs ${a.name}` : event.name ?? `${a.name} at ${h.name}`,
    short: lg.fights ? `${h.short} vs ${a.short}` : event.shortName ?? `${a.abbr} @ ${h.abbr}`,
    start: comp.date ?? comp.startDate ?? event.date ?? null,
    status,
    detail: st?.type?.shortDetail ?? st?.type?.detail ?? "",
    extraTime: status === "final" && lg.draws ? wentToExtraTime(st) : false,
    neutral: comp.neutralSite === true,
    vs: !!lg.fights,
    venue: comp.venue?.fullName ?? null,
    week: event.week?.number ?? null,
    home: h,
    away: a,
    odds: lg.fights ? null : parseOdds(comp.odds?.[0]),
  };
}

function tournamentFrom(event, lg) {
  const comp = event.competitions?.[0] ?? {};
  const id = safeId(event.id);
  if (!id) return null;
  const rows = (comp.competitors ?? [])
    .map((c) => ({
      id: safeId(c.id),
      name: c.athlete?.displayName ?? "—",
      order: Number(c.order ?? c.sortOrder ?? 999),
      score: typeof c.score === "object" ? c.score?.displayValue ?? "" : String(c.score ?? ""),
    }))
    .sort((a, b) => a.order - b.order);
  return {
    id,
    league: lg.id,
    kind: "field",
    name: event.name ?? "Tournament",
    start: event.date ?? null,
    end: event.endDate ?? null,
    status: eventStatus(event.status),
    detail: event.status?.type?.detail ?? event.status?.type?.description ?? "",
    rows,
  };
}

/**
 * A scoreboard → { events, tournaments }. Events are bettable head-to-head
 * contests (one per game, or one per fight on a UFC card); tournaments are
 * golf leaderboards. Anything that cannot be read is dropped, never guessed.
 */
export function parseBoard(json, lg) {
  const events = [], tournaments = [];
  for (const e of json?.events ?? []) {
    if (lg.kind === "field") {
      const t = tournamentFrom(e, lg);
      if (t) tournaments.push(t);
      continue;
    }
    const comps = lg.fights ? e.competitions ?? [] : (e.competitions ?? []).slice(0, 1);
    for (const c of comps) {
      const m = matchFrom(e, c, lg);
      if (m) events.push(m);
    }
  }
  events.sort((a, b) => String(a.start).localeCompare(String(b.start)));
  return { events, tournaments };
}

/* --- box scores ------------------------------------------------------------ */

/**
 * A summary's box score → Map(athleteId → { played, stats }).
 *
 * Stats are keyed "<group>.<key>" because NFL groups reuse names:
 * `passing.interceptions` is thrown, `interceptions.interceptions` caught.
 * NBA's single group has no name and becomes "stats.<key>". A compound key
 * ("completions/passingAttempts", "threePointFieldGoalsMade-…Attempted")
 * is split so each half is readable on its own.
 *
 * An NBA player who sat is listed with `didNotPlay`; an NFL player with no
 * stats is not listed at all. Both read as "not played" (absent from the map
 * or `played: false`), which voids his props — the usual book rule.
 */
export function parseBox(summary) {
  const out = new Map();
  for (const team of summary?.boxscore?.players ?? []) {
    for (const g of team.statistics ?? []) {
      const group = g.name || "stats";
      const keys = g.keys ?? [];
      for (const row of g.athletes ?? []) {
        const id = safeId(row.athlete?.id);
        if (!id) continue;
        const entry = out.get(id) ?? { played: false, stats: {} };
        out.set(id, entry);
        if (row.didNotPlay || !Array.isArray(row.stats) || !row.stats.length) continue;
        entry.played = true;
        keys.forEach((key, i) => {
          const raw = String(row.stats[i] ?? "");
          const parts = /[/-]/.test(key) ? key.split(/[/-]/) : [key];
          const vals = parts.length > 1 ? raw.split(/[/-]/) : [raw];
          parts.forEach((k, j) => {
            const n = Number(vals[j]);
            if (vals[j] !== undefined && vals[j] !== "" && Number.isFinite(n)) entry.stats[`${group}.${k}`] = n;
          });
        });
      }
    }
  }
  return out;
}

/** A roster → Map(athleteId → { name, short, pos, jersey }). The NFL groups
 *  its roster by unit (offense / defense / special teams); the NBA does not. */
export function parseRoster(json) {
  const out = new Map();
  const flat = (json?.athletes ?? []).flatMap((a) => (Array.isArray(a.items) ? a.items : [a]));
  for (const a of flat) {
    const id = safeId(a.id);
    if (id) out.set(id, { name: a.displayName ?? "—", short: a.shortName ?? a.displayName ?? "—", pos: a.position?.abbreviation ?? "", jersey: a.jersey ?? "" });
  }
  return out;
}

/** The athlete id out of a core-API `$ref`. The ref itself is never fetched. */
export function athleteIdFromRef(ref) {
  const m = /\/athletes\/(\d{1,12})(?:[/?]|$)/.exec(String(ref ?? ""));
  return m ? m[1] : null;
}
