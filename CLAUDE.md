# Sports King — development notes

This file is for sessions picking up work on Sports King. Read
[`README.md`](./README.md) first for the app's mission — this file tracks
*where development actually stands*.

## Before you debug anything

Three things, in this order. Each one is a debugging round somebody already
lost:

1. **Get the build number off the device.** It is at the bottom of
   Settings (the gear), under About. A screenshot that cannot date itself is
   not evidence — it cannot tell a live bug from a stale install, and the
   service worker means a deploy lands a launch later.
2. **Read [`docs/BUGLOG.md`](./docs/BUGLOG.md).** The thing you are about to
   try may already be in there marked *RULED OUT* or *MADE IT WORSE*.
3. **Look your symptom up in `setup/LESSONS.md` in the GameHub
   repo** — bugs already found and paid for, indexed by symptom rather than by
   cause, because in nearly every one of them the symptom and the cause were
   in different parts of the app.

And when you write up what you did: **finding a mechanism is not confirming a
cause.** Say which one you have.

## Current status (as of 2026-12-03)

**The app was refocused on 2026-12-02** (docs/PLAN.md, decision log). It is
now scores plus play-money predictions: bet **gold** at fair odds, start with
100, refill to 100 when broke. All of the earlier pick'em, fantasy, leagues,
accounts and Premium code is gone, and so is its server dependency.

The app (this repo, on `main` since 2026-12-02; **live at
https://sports.thewizardofoza.com**, seen working in desktop Chrome on
2026-12-03):
- **Three tabs.** Games (day strip, league chips, live first, prices on
  every unstarted card); Bets (open with cancel, settled); Record (gold
  chart, win rate against the odds' expected rate, by league and by price
  bucket). Settings is behind the gear.
- **Twelve leagues in seven sports:** NFL, college football, NBA, college
  basketball, WNBA, MLB, NHL, MLS, Premier League, Champions League, UFC,
  and PGA golf (scores only).
- **One bet: who wins** (since 2026-12-03, at the owner's request: "too
  many options"). The game sheet is two team tiles (logo, record,
  multiplier, chance), a stake row and one button, and fits on one screen
  on a phone and on a laptop; the smoke test asserts both. Soccer is draw no
  bet: a draw at 90 minutes returns the stake. Spreads, totals, three-way
  soccer and player props are gone, but bets already placed on them still
  settle (docs/PLAN.md D12).
- **Data:** ESPN's public JSON API, read straight from the phone. There is
  no server. Every field read is listed in docs/DATA.md.
- **Pictures:** team logos and UFC fighters' photos from ESPN's image host
  (since 2026-12-03), resized by ESPN to a few KB each. A badge shows the
  team's letters on its colour until the picture loads, and keeps them if it
  never does (offline, or one of the fighters ESPN has no photo of).
- **Settlement** runs on the device: on launch, when the app returns to the
  foreground, every 2 minutes while open, and after live refreshes.
- **Tests:** `npm test` runs 38 unit tests and 92 browser checks, all on real
  ESPN responses recorded 2026-12-02, under the real `_headers` CSP. Images
  are a stub (one real logo, one real photo); see the note in test/smoke.mjs.
  The browser checks plant open bets of every withdrawn kind and watch them
  settle. `npm run probe` runs the app's own parsers against live ESPN. Last
  run 2026-12-03: every league answered and parsed.

The GameHub server branch `claude/eager-gates-uegaim` (the old Sportsbook
API and ESPN ingest) is **no longer used by this app**. See Waiting on a
human.

**Renamed from Sportsbook to Sports King on 2026-12-02,** with a new logo: a
football wearing a crown (simplified on 2026-12-03 to an upright ball under a
five-point crown on plain deep green, no field markings). Only the name people
SEE changed. The internal id
`sportsbook` stays in the storage key, the backup files, the cache names, the
install flag and the repo, deliberately (see the store invariant on renaming
below and the note on `APP` in `js/store.js`).

## Open issues

- **A real browser reads ESPN: confirmed in desktop Chrome, not yet on a
  phone.** On 2026-12-03 the deployed app showed live NFL and NBA boards with
  prices in desktop Chrome (screenshot from the owner). ESPN's CDN (Akamai)
  still answers 403 to *headless* Chromium, so the smoke test serves recorded
  fixtures. Phone browsers are untested; if one is refused, the no-server
  design needs a small proxy.
- **Scrolling on phones after the 2026-12-03 fix is unverified.** The bug
  (mouse wheel didn't move the page; see css/base.css) was reproduced and
  fixed in desktop Chromium. Whether touch scrolling on phones was affected
  could not be tested here: the sandbox's synthetic touch swipe does not
  scroll even a plain page. *Speculating:* Chrome on Android hands touch
  scrolls up the same way, so it was probably affected too, and fixed by the
  same change.
- **Soccer extra time is an assumption.** Winner bets settle on 90
  minutes, so a match decided in extra time or on penalties must void them.
  Detection reads "AET"/"Pens" from ESPN's status; no such match has been
  seen. If ESPN words it differently, those bets settle on the final score.
- **Bets settle only while the app is open.** That's by design (no server),
  but a bet on a Sunday game is still "riding" until the app is next opened.
- **The records model is rough.** Shrink constants and home edges in
  `js/sports.js` are reasoned, not fitted. It only prices games without a
  market line.
- **The CSP names ESPN's three hosts:** the two JSON hosts in `connect-src`,
  and the image host `a.espncdn.com` in both `img-src` and `connect-src`. A
  new host means editing `_headers` and the unit test that checks it.
- **Fighter photos are addressed by id, not read from the feed.** The
  scoreboard carries no photo URL, so the app builds ESPN's usual headshot
  path. Seen working 2026-12-03 for 26 of 28 fighters on that card; the
  other two 404 and keep their initials. Logos ARE read from the feed
  (`team.logo`, present for every team on every board that day).

## What to do next

1. Calibrate the records model against a past season of ESPN results (the
   scoreboard serves any past date), and record the fitted constants with
   their source.
2. Run `npm run probe` whenever the app misbehaves on real data, before
   touching code; re-record fixtures (`npm run record-fixtures`) when ESPN's
   shapes change, and expect test failures to be about ESPN.
3. Before any public launch: the licensed-provider swap (docs/PLAN.md §5),
   which brings back a server.

## Waiting on a human

**Everything here is blocked on something an agent cannot do from a sandbox: a
credential, a file that needs downloading, a judgement call, or a check against
the real world. Nothing in this list is waiting on code.**

That sentence is the entry test. If a capable agent with this repo and no
outside access could finish it, it does not belong here — it belongs in "What
to do next". Mixing the two is what makes both lists ignorable: the agent
cannot act on half of one, and the human cannot find their half in the other.

Ordered by leverage: the top unlocks the most for the least effort. Mark
anything recurring, and never tick those off.

**How to write an entry.** A bare line like "set up hosting" rots within a
month, because the person reading it six weeks from now has lost the context
you have right now. Each entry carries:

1. A **bold one-line summary** of the action.
2. **What it unlocks, or what stays broken without it** — the reason this is
   worth a human's attention rather than a note.
3. **Why an agent cannot do it** — no credential, no network, needs a device,
   needs a decision.
4. **The exact commands or clicks**, so it is executable without re-derivation.
5. **Any trap** that silently produces a wrong result rather than an error.

Delete an entry when it is genuinely done, not when it is half done. A ticked
box that is not true is worse than an open one.

- [ ] **Close (don't merge) the GameHub branch `claude/eager-gates-uegaim`.**
      It holds the old Sportsbook server (API routes, ESPN ingest, Postgres
      tables) that this app no longer calls. Merging it would deploy an
      ingest process and tables nobody reads.
      *Agent cannot: another repo's branches are your call.*
      Trap: if you already ran its migrations against the shared Postgres,
      the `sb_` tables are still there; they are harmless but can be dropped.

- [ ] **Install it on a real iPhone and a real Android phone, and use it.**
      This is the one thing no test can cover. The smoke test drives a desktop
      Chromium with a phone-sized viewport: `env(safe-area-inset-*)` is zero
      there, so notch and home-indicator bugs are invisible; and the iOS
      "Share → Add to Home Screen" gesture cannot be exercised headlessly at
      all, so the entire `ios-instructions` branch of `js/install.js` is
      unverified until a person follows it. It is also the only way to
      know that phone browsers can read ESPN (desktop Chrome can) and that
      touch scrolling works (see Open issues).
      *Agent cannot: needs the phones.*
      1. Open https://sports.thewizardofoza.com in Safari on an iPhone. Gear →
         **Check the data feed** → **Run check**: every league should show ✓.
         Scroll the Games list with a thumb, all the way down.
      2. Follow the app's own
         install instructions, and check the sheet's wording matches what
         Safari actually shows.
      3. Launch from the home-screen icon. Confirm no address bar, the status
         bar tint matches the app, and nothing hides under the notch or the
         home indicator. Check that the bet slip's stake box doesn't zoom the
         page when tapped.
      4. Repeat on Android in Chrome, where the install is a real dialog.
      5. Place a bet, force-quit, reopen. Confirm the gold and the bet
         survived, and that it settles after the game.
      Do this before telling anyone about the app, not after.

- [ ] **Confirm UFC as the seventh sport.** The brief named six sports "and
      one other"; UFC was chosen (docs/PLAN.md D3). If you meant something
      else (NASCAR, tennis, college sports already count?), say so and a
      session can swap it in `js/sports.js`.
      *Agent cannot: it's your call.*

- [ ] **Choose and pay for a licensed data provider before anyone else uses
      the app.** ESPN's endpoints are undocumented and Disney's terms forbid
      automated and commercial use — fine for a private build, not for a
      public one. A keyed provider can't be called from the phone, so this
      also brings back a small server (docs/PLAN.md §5). Front-runner from
      the earlier plan: BALLDONTLIE (≈ $9.99/sport/month; verify current
      pricing and whether it includes odds). Put the key in
      `fly secrets`, never in a repo.

- [ ] *(recurring — never tick)* **Re-read this list when you pick the project
      back up.** Entries go stale silently: a credential gets created, a
      decision gets made in your head, a step gets done on a phone and never
      recorded. An out-of-date blocker list sends the next session chasing work
      that is already finished.

## File map

| File | Owns |
|---|---|
| `index.html` | Shell: head tags, topbar (gold balance), views, tabbar, sheets |
| `css/tokens.css` | The palette. Retheming happens here and nowhere else. |
| `css/base.css` | Reset, safe areas, dvh, motion, focus |
| `css/components.css` | Shared shell vocabulary |
| `css/app.css` | Sports King's own styles: every screen component |
| `js/app.js` | App entry, the shared `ctx`, the settle loop, refill toasts |
| `js/sports.js` | League registry: ESPN path, sport, markets, model constants |
| `js/espn.js` | **The ESPN adapter.** Every URL (data and images) and every parser. Pure. |
| `js/odds.js` | Fair pricing, the records model, the winner market (draw no bet for soccer), grading. Pure. |
| `js/props.js` | Grading only, for prop bets placed before 2026-12-03. Pure. |
| `js/wallet.js` | Gold: place, cancel, settle once, refill, stats. Pure. |
| `js/settle.js` | Which bets are due; fetches finals and box scores; voids the lost |
| `js/api.js` | `getJson`: 20 s deadline, offline copy in `sportsbook-data`, never an empty one |
| `js/data.js` | Loaders: board (+ UFC fight odds), box score (old props only) |
| `js/dom.js` | `el()` (text, never markup), team badge (logo/photo over letters), gold bar, event card, price button, shared widgets |
| `js/format.js` | Gold, multipliers, percentages, kickoff and day labels |
| `js/views/games.js` · `game.js` · `bets.js` · `record.js` · `settings.js` | One screen each (`game.js` is the sheet with the bet slip) |
| `js/store.js` | Persistence: `sportsbook:v2`, the v1 migration |
| `js/install.js` | Add-to-home-screen decision table + sheet |
| `js/ui.js` | View switching, sheets, toasts |
| `sw.js` | Service worker (network-first, same-origin only) |
| `_headers` | Production CSP + cache headers; the smoke test serves through it |
| `icons/build-icons.cjs` | One SVG in, the full icon set out |
| `scripts/probe.mjs` | The app's parsers against LIVE ESPN, per-field counts |
| `scripts/record-fixtures.mjs` | Records trimmed real ESPN answers into `test/fixtures/espn/` |
| `test/unit.test.mjs` | Adapter, pricing, grading, wallet, migration + SHELL import graph |
| `test/smoke.mjs` | Browser checks on the recorded fixtures, clock pinned to the recording day |
| `docs/PLAN.md` | The plan and the decision log |
| `docs/DATA.md` | Every ESPN endpoint and field read, with when it was last seen |
| `docs/BUGLOG.md` | Every attempt at a recurring bug, and how each turned out |

## Invariants — do not break these

<!-- The things that will silently corrupt data or break a platform if
     someone "cleans them up". Write the reason, not just the rule. -->

### The store

- **State key is `sportsbook:v2`.** Bump the version AND add a migration in
  `store.js` if the shape changes incompatibly. Deleting an old migration
  strands anyone who has not opened the app since — which, with no backup,
  means losing their data permanently.
- **`normalise()` spreads the defaults UNDER the stored state, never over
  it.** That is the property that makes a default safe to change at all: a new
  default only reaches devices that have never saved one. Merged the other
  way, every such change would silently rewrite what people had chosen.
- **A new field needs a default even when it needs no version bump.** A field
  added to a filter, absent from an older save, is `undefined` — and an
  `undefined` compared against every record matches none, so the user's
  content comes back **completely empty** with the UI looking perfectly
  normal. Add it to `defaultState`; the rule above does the rest.
- **A save from a FUTURE version is left alone, not migrated.** Someone opened
  a newer deploy on another device and then an older cached one here. Return
  `null` and run on defaults rather than corrupting the newer save.
- **Store decisions, never content.** Maps of `id → timestamp`; references by
  id. A content fix in a later deploy then reaches everyone without touching
  their data, and a full backup stays a few kilobytes.
- **Content ids are permanent.** Rename by changing the display name, never
  the `id` — the id is what saves and references point at.
- **Renaming the app renames the storage key, which abandons everyone's
  data.** Keep a `LEGACY_KEYS` list, read an old key only when the current one
  is genuinely absent, and leave the old key in place. Better still, don't:
  the 2026-12-02 rename to Sports King changed only the display name and left
  every internal `sportsbook` id alone.
- **An enum value the UI no longer recognises reads as lost data.** A record
  whose category no longer exists renders nowhere at all. Translate legacy
  values once, on load, with a catch-all fallback.

### Sports King's own

- **ESPN text is rendered as text.** Team, player and tournament names come
  from a third-party feed; `el()` in `js/dom.js` turns string children into
  text nodes. Never build markup from ESPN data with `innerHTML` — the smoke
  test plants an `<img onerror>` team name to catch exactly that.
- **Every ESPN URL is built in `js/espn.js`,** from a fixed https host and ids
  checked to be digits. The core API answers with `$ref` links on plain
  http://; never follow one — read the id and build the URL.
- **Only boards are cached for offline, and never an empty
  answer.** Box scores and fight odds are fetched with
  `store: false`. An empty answer is not cached, so "the network failed"
  cannot become "no games".
- **`sw.js` spares `sportsbook-data` on activate, and never intercepts
  ESPN.** Deleting the data cache on each deploy would throw away everyone's
  offline copy; intercepting ESPN would let the worker serve a price.
- **The parsers are pure and shared.** The app, the unit tests and the probe
  all import `js/espn.js`, `js/odds.js` and `js/props.js`. A probe or test
  that reimplements a parser proves nothing about the app.
- **A picture is never required.** A badge is letters on the team colour, and
  a logo or photo only covers them once it has LOADED (`badge()` in
  `js/dom.js`). Never hide the letters up front, or offline, a CSP slip or a
  missing photo turns every badge into a blank square.
- **Image URLs are rebuilt, never passed through.** `logoUrl()` accepts a feed
  URL only on ESPN's image host with a logo-shaped path, keeps only the path,
  and builds the resizer URL on `IMG` itself. `loading` and `referrerpolicy`
  are set before `src` (el() applies props in order, and `src` starts the
  download).

### The worker and the deploy

- **Do not add large assets to the service worker's SHELL list.** SHELL blocks
  activation, so every install pays for them. Precache them **after
  `clients.claim()`** instead.
- **Do not rely on the fetch handler to cache your app's modules.** On a first
  visit the page issues its imports **before** the worker takes control, so
  the handler never sees them — and the app works perfectly until somebody
  installs it and opens it on a plane. Every module belongs in `SHELL`; verify
  it by walking the import graph rather than by remembering.
- **The worker's cross-origin handler must never reject.** A rejected promise
  passed to `respondWith()` is a network error, and in an `<img>` that is a
  blank frame with nothing in the *page* console. Every step that can throw
  (opening the cache in private mode, `cache.put` on an opaque response) falls
  back to a plain fetch.
- **`sw.js` is served `no-store`.** Otherwise a broken app survives the deploy
  meant to fix it, and the only user-side cure is clearing site data.
- **Adding a third-party origin means `connect-src` AND `img-src` in
  `_headers`.** The CSP applies to `sw.js` too, and inside the worker an image
  is a `fetch()`, not an `<img>`. Get this wrong and every local test passes,
  no violation fires in the page, and the feature breaks **in production
  only**.
- **Never trust a third-party URL verbatim.** Normalise host and query at the
  one seam where an API answer becomes a URL this app uses — a vendor can
  answer with a hostname its own docs did not mention, and a trailing
  `?utm_source=…` silently breaks any string rewrite anchored to the end.

### Touch

- **Every `:hover` rule stays inside `@media (hover: hover)`.** iOS Safari
  sticks `:hover` to the last-tapped element, so the next element rendered
  into that slot inherits a highlight it never earned.
- **No global flag may span an exit animation.** A module-wide `busy` held for
  a 320ms flight means a gesture begun inside that window never starts — no
  capture, no drag, nothing on screen to say why. Reported as *"I have to
  swipe twice."* Take the decision immediately, make the flight cosmetic, and
  guard a second decision **on the element, never on the module**.
- **A cancelled gesture is still a gesture.** With `touch-action: pan-y` the
  browser can steal a pointer mid-swipe, and a real thumb arcs, so the ones it
  steals are most of them. `pointercancel` must commit if the drag had already
  earned a decision.
- **A swipeable row inside a scrolling list locks to one axis** on the first
  move past a slop threshold, and lets go *completely* if the gesture is more
  vertical than horizontal. Otherwise the list resists a thumb going down the
  screen — a bug nobody can describe.
- **Pointer capture retargets every later event to the captor**, so a listener
  on a child never runs and a `click` handler fires too late. Route a tap by
  remembering `pointerdown`'s target in the gesture handler.

### Dates

- **Never `new Date("YYYY-MM-DD")`.** It parses as UTC midnight and prints in
  local time, so west of Greenwich it is the previous day. Keep dates as
  strings until the last possible moment and compare ISO strings
  lexicographically.

### Icons

- **Icons are generated, never hand-edited.** Change `icons/source.svg` and
  re-run `node icons/build-icons.cjs`. The builder byte-verifies that every
  PNG came out fully opaque and refuses to write one that did not — an icon
  with alpha reaches a home screen as a clipped mark or a see-through tile,
  and hand-editing a PNG bypasses the check entirely.
- **An icon whose real pixel size disagrees with the manifest makes the app
  silently uninstallable.** Chrome checks the *declared* size. Nothing warns.

### Play money — the rules that keep it honest

- **No real money, ever.** Gold can't be bought, sold, cashed out or earned
  by watching anything. No links to real sportsbooks, no affiliate links, no
  ads. The name stays a description of the game, not an invitation.
- **No house edge.** Every price is the market's own with the margin
  removed (or a labelled estimate), and `p` is clamped to [0.03, 0.97]. A
  new market must do the same. The smoke test checks that the two sides'
  chances sum to 1.
- **Soccer is draw no bet, priced as such.** A team's chance is
  `p(home) / (p(home) + p(away))` and the bet is saved with `dnb: true`, so a
  draw is a push. Pricing a team at its three-way chance while refunding the
  draw would hand every soccer backer free gold.
- **A withdrawn market keeps its grading.** Spread, total, prop and
  three-way bets (no `dnb` flag) can still be open on someone's phone. Their
  branches in `gradeGame`, `js/props.js` and `js/settle.js` stay until no
  device could hold one; the smoke test plants each kind and settles it.
- **An offline or stale price never takes a bet.** A bet needs a board that
  came from the network (not the offline copy), fetched in the last 15
  minutes, for a game that has not started. Settlement likewise skips a
  stale board. Relaxing either lets a phone that slept through the news back
  a team at the old price.
- **The price is locked when the bet is placed.** A bet stores its own
  label, price, stake and game text; history never needs ESPN again, and a
  line move changes nothing.
- **A settled bet is written once.** `settleBet` only moves a bet out of
  `open`. A later stat correction does not flip it back and forth.
- **Refill only when broke with nothing riding.** Refilling while a bet is
  open lets an all-in loser collect twice.
- **Cancel refunds the stake only, and only before the start.**
- **A game ESPN loses or postpones is voided, not guessed.** Missing for 3
  days or postponed for 7 refunds the stake.
- **The app must boot, and stay fully usable, with ESPN unreachable.**
  Asserted in the smoke test, including with nothing cached at all.

## Conventions

- No build step, no framework, no bundler. Plain HTML/CSS/JS served as files.
- No analytics, tag managers, session recorders, error-reporting SaaS or ads.
  ESPN's two JSON hosts and its image host are the only third-party origins,
  and the only thing ever sent to them is which games and teams to show
  (pictures go with `referrerpolicy="no-referrer"`). Nothing about the person
  leaves the phone.
- Comments explain *why*. If a future session could plausibly "clean this up"
  and reintroduce a bug, write the paragraph.
- **When a bug comes back a second time, it gets an entry in
  [`docs/BUGLOG.md`](./docs/BUGLOG.md) BEFORE it gets a fix.** Write the
  hypothesis and the change, then come back and write what actually happened
  — including *made it worse* and *ruled out*, which are the two outcomes
  that save the next session the most time.
- **One source of truth for any rule two programs share.** A script that
  reimplements the app's rules will drift, and *"a comment asking whoever
  changes one to change the other is a promise nobody keeps."* Import the
  module; read the constant from whatever owns it.
- **A stub cannot falsify the belief that produced it.** Where this app
  depends on a third party the test environment cannot reach, the stub is a
  regression guard and **not evidence about the third party**. Say so in a
  comment at the top of it, and label any unverified claim about that API as
  an assumption rather than stating it as fact.

## Testing

Three layers, each catching what the one before cannot:

| Command | Proves | Cannot prove |
|---|---|---|
| `npm test` (unit + smoke) | the rules, and every screen, on real ESPN answers recorded 2026-12-02 | that ESPN still answers that way |
| `npm run probe` | the app's parsers against live ESPN today, field by field | that a real phone's browser is let through |
| Settings → "Check the data feed", on a real phone | the whole path, on the device | — needs a person |

The smoke test pins the clock (`ctx.clock.setFixedTime`) to the recording
day and moves it forward to play games out; `patches` in it turns a recorded
scheduled game into a final using a real recorded final's status object.
`SMOKE_SHOTS=<dir> npm test` saves a screenshot at each step.

<!-- Serve the folder and drive it with Playwright:
       python3 -m http.server 8137
     Chromium is at /opt/pw-browsers/chromium in the agent sandbox; do not run
     `playwright install`.

     Checks that catch real bugs:
     - Visual at 390x844, deviceScaleFactor 2 — and again at 375x667, since
       tall content overlaps the fixed tab bar if a scroll area is missing
       overflow-y.
     - State machine: dispatch visibilitychange / blur / focus / pagehide.
     - Reload with a populated localStorage to exercise migrations. -->

Four rules for extending `test/smoke.mjs`, each of which cost another app on
this kit real time:

- **Every assertion must be able to fail.** Break the thing it guards and
  watch it go red before you trust it. An assertion that cannot fail is worse
  than no assertion, because it buys confidence it has not earned.
- **Raise `EXPECTED_CHECKS` when you add checks.** It is a floor, not a total:
  a run that dies half way still prints a tally, and *"58/61 passed"* reads
  almost exactly like a healthy run. That nearly shipped a broken feature.
- **Assert the promise, not the mechanism.** Tests that asserted *how* the app
  achieved a result went red against data that was working perfectly, the
  moment an optimisation changed the how.
- **Wait for a state, never sleep** — and beware a finish condition that is
  also the resting state, which matches before the handler has done anything.

Serve the suite through the **real production `_headers`**. The policy is
strict enough to break the app, and the alternative is finding out on a phone
with no console open.

Chromium is at `/opt/pw-browsers/chromium` in the agent sandbox — do **not**
run `playwright install` there. **On a laptop you do need it once** (`npx
playwright install chromium`), or the suite dies at `browserType.launch` and
prints `0/2 passed`, which looks far more alarming than it is.

## Deploy

Live at **https://sports.thewizardofoza.com**, deployed from `main`. Static
files, no build step: framework preset **None**, build command empty, output
directory `/`. DNS stays at the registrar; the subdomain is one CNAME and
touches nothing else on the domain.
