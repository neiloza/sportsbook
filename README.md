# Sports King

Live scores, plus play-money predictions on them, in one installable app for
your phone. You bet **gold**, never money, at fair odds, and the app keeps an
honest record of how good your calls really are. The plan and its decisions
are in [`docs/PLAN.md`](./docs/PLAN.md); the data source is described in
[`docs/DATA.md`](./docs/DATA.md).

<!-- This file is the app's mission and architecture — what it is and how it
     is put together. Where development actually stands goes in CLAUDE.md.
     Keep the split; a reader who wants one rarely wants the other. -->

## Core mission

Lots of people enjoy betting on sports, and a real sportsbook is built to
take their money slowly: every price carries a margin, so the house wins
whoever you back. This app keeps the fun part, which is calling the winner,
the score, the touchdown, and then seeing whether you were right. It removes
the part that costs you.

- **Gold, not money.** You start with 100. Gold can't be bought, sold or
  cashed out. Run out with nothing riding and you get a fresh 100 and a new
  run. There's no ceiling.
- **Fair odds.** Prices are the market's own lines (DraftKings, via ESPN)
  with the house margin taken out, so every price pays exactly what its
  chance says. Most games come out close to even money; a mismatch is
  priced like one.
- **An honest record.** The Record tab compares how often you won with how
  often the odds said you would. Beating that number is the real game.
- **Personal.** No accounts, no friends list, no leagues, no ads, no
  analytics. Everything lives on the phone; a backup file is the way to keep
  it.

## What you can bet on

| | Leagues | Markets |
|---|---|---|
| Football | NFL, college | winner, spread, total; **NFL player props** |
| Basketball | NBA, college, WNBA | winner, spread, total; **NBA player props** |
| Baseball | MLB | winner, run line, total |
| Hockey | NHL | winner, puck line, total |
| Soccer | MLS, Premier League, Champions League | home / draw / away, total |
| MMA | UFC | each fight's winner |
| Golf | PGA Tour | scores and leaderboard only: ESPN publishes no golf odds |

Player props are over/under on the sportsbook's real line, at even money,
for things like passing TDs, interceptions, rushing and receiving yards,
receptions, points, rebounds and assists. "Anytime touchdown" is offered at
an estimated chance (ESPN has no line for it), and the app says so.

## How it works

1. **Games**: pick a day and a league; tonight's games show their prices.
   Tap a price to open the game with that pick in the bet slip, or tap the
   game for every market and its player props.
2. **Bets**: what's riding, cancellable until the start, and everything
   settled.
3. **Record**: gold over time, your win rate against the odds' expected
   rate, and the breakdown by league and by how likely your picks were.

Bets settle themselves when the app sees the final score: on launch, when it
comes back to the foreground, and every two minutes while open. A game that
is cancelled, or postponed for more than a week, refunds its bets.

**Where the data comes from.** ESPN's public JSON API, fetched straight from
the phone. ESPN allows that from any website (`Access-Control-Allow-Origin:
*`), so there is no server. The last good scoreboard is kept for offline
viewing, but an offline or stale price never takes a bet.

## Structure

| Path | What it is |
|---|---|
| `index.html` | The shell: head tags, topbar with the gold balance, views, tabbar, sheets |
| `css/tokens.css` | The palette. Retheming happens here and nowhere else. |
| `css/base.css` · `css/components.css` | Reset, page geometry, shared shell vocabulary |
| `css/app.css` | Sports King's own styles |
| `js/app.js` | App entry, the shared `ctx`, the settle loop |
| `js/sports.js` | The league registry: ESPN path, sport, markets, model constants |
| `js/espn.js` | The ESPN adapter: every URL, every parser (pure) |
| `js/odds.js` | Fair pricing, the records model, game markets and grading (pure) |
| `js/props.js` | Player prop markets and their grading (pure) |
| `js/wallet.js` | Gold: placing, cancelling, settling, refills, stats (pure) |
| `js/settle.js` | Finds finished games and settles open bets |
| `js/api.js` · `js/data.js` | Fetch with a deadline and an offline copy; the loaders on top |
| `js/dom.js` · `js/format.js` | The one way DOM is built (text, never markup), and formatting |
| `js/views/*.js` | Games, the game sheet, Bets, Record, Settings |
| `js/store.js` | Persistence: `sportsbook:v2`, with the v1 migration |
| `js/install.js` · `js/ui.js` | Add-to-home-screen; view switching, sheets, toasts |
| `sw.js` | Service worker (network-first; never touches ESPN) |
| `_headers` | Production CSP and cache headers (Cloudflare Pages) |
| `icons/` | One SVG source, the whole generated icon set |
| `scripts/probe.mjs` | Runs the app's parsers against live ESPN and prints per-field counts |
| `scripts/record-fixtures.mjs` | Records real ESPN answers into `test/fixtures/espn/` |
| `test/` | Unit tests and the browser smoke test, both on the recorded fixtures |
| `docs/` | `PLAN.md` (decisions), `DATA.md` (ESPN fields), `BUGLOG.md` |

## Running locally

```bash
npm install          # dev tools only — nothing ships to the browser
npm run serve        # then open http://localhost:8000/
```

The app reads live ESPN from the browser, so it works locally with no other
setup. There is no build step: the files in this repo are the files the
browser runs.

## Testing

```bash
npm test             # unit tests, then the browser smoke test
npm run probe        # the app's parsers against LIVE ESPN (needs internet)
```

`npm test` runs on real ESPN answers recorded on 2026-12-02. The smoke test
boots the app in Chromium under the production `_headers`, pins the clock
to the recording day, and walks the whole promise: prices are fair, a bet
costs gold, a final pays it, an all-in loss refills to 100, an offline price
never takes a bet, and ESPN text is never rendered as markup.
`SMOKE_SHOTS=<dir> npm test` saves a screenshot of each step.
`EXPECTED_CHECKS` is a floor; raise it when adding checks.

Recorded data proves the app reads what ESPN sent that day, not what ESPN
sends today. `npm run probe` covers that half; see
[`docs/DATA.md`](./docs/DATA.md).

## Icons

```bash
npm run icons
```

Reads `icons/source.svg` and writes the full set, including the 192 and 512
PNGs Chrome requires for installability and the maskable copies Android
needs. Every PNG is byte-verified opaque before it is written. Never
hand-edit one; change the SVG and re-run.

## Deploying

Cloudflare Pages → `sportsbook.<domain>`.

| Setting | Value |
|---|---|
| Production branch | `main` |
| Framework preset | **None** |
| Build command | *(empty)* |
| Build output directory | `/` |

Then one CNAME at the registrar pointing the subdomain at the `*.pages.dev`
hostname. Nameservers do not move, so nothing else on the domain is touched.

Everything at the repo root gets published, `test/` and `scripts/`
included. That is harmless, because they are dev-only, the browser never
loads them and `sw.js` does not cache them, but they are reachable.
