# Sports King — where the data comes from

Every score, price and player line in the app comes from ESPN's public JSON
API, read **straight from the phone**. There is no server. This file lists
every endpoint and every field the app reads, and when each was last seen in
a real response, so that when ESPN changes something (it will, without
notice) the next session knows what to check.

**ESPN's API is undocumented.** Everything below was learned from real
responses, not from a spec. Anything marked *assumption* has not been seen.
`npm run probe` re-checks all of it against the live API and prints per-field
counts; run it before believing this file.

**Terms.** ESPN's terms do not permit automated or commercial use of this
API. A personal app that you use is one thing; a public launch needs a
licensed provider (see docs/PLAN.md §5).

## Why the app can call ESPN directly

Both hosts send `Access-Control-Allow-Origin: *` to any origin (checked with
curl on 2026-12-02, with and without an `Origin` header). That is what makes
the no-server design possible. If ESPN ever drops that header, every request
fails in the browser and the app shows its offline state; the fix would be a
small proxy, and `_headers` would need its `connect-src` changed.

**Real browsers are let through; headless ones are not.** The deployed app
read live boards and prices in desktop Chrome on 2026-12-03. ESPN's CDN
(Akamai) answers 403 "Access Denied" to headless Chromium, even with a phone
user agent, and curl from the same machine gets 200. So the automated
browser test can't read live ESPN, which is why `test/smoke.mjs` serves
recorded fixtures. **Not yet checked: a phone's browser.** Settings → "Check
the data feed" is how to check it.

| Host | Used for | CSP |
|---|---|---|
| `site.api.espn.com` | scoreboards, box scores, rosters | `connect-src` |
| `sports.core.api.espn.com` | player prop lines, UFC fight odds | `connect-src` |
| `a.espncdn.com` | team logos, UFC fighters' photos (since 2026-12-03) | `img-src` and `connect-src` |

Pictures are optional: a badge is the team's letters on its colour until the
picture loads, and stays that way if it never does. They are not cached by
the service worker; the browser's own cache keeps them (ESPN's resizer sent
`max-age` of about 15 hours, 2026-12-03), so offline they may or may not
show. They are subject to the same terms caveat as the data, and logos are
the teams' trademarks: fine for a private build, and something the licensed
provider (docs/PLAN.md §5) must supply too before any public one.

## Endpoints

All URLs are built in one place, `js/espn.js`, from fixed hosts and ids
checked to be digits. The core API answers with `$ref` links on plain
`http://`; the app never follows one. It reads the id and builds its own
https URL.

| What | URL | Cached for offline |
|---|---|---|
| A day's games | `site…/sports/{sport}/{league}/scoreboard?dates=YYYYMMDD` | yes |
| Box score | `site…/sports/{sport}/{league}/summary?event={id}` | no (settling only) |
| Team roster | `site…/sports/{sport}/{league}/teams/{id}/roster` | yes |
| Player props | `core…/sports/{sport}/leagues/{league}/events/{id}/competitions/{id}/odds/{provider}/propBets?limit=1000&page=N` | no |
| UFC fight odds | `core…/sports/mma/leagues/ufc/events/{card}/competitions/{fight}/odds` | no |

`dates` is a US calendar day. The app sends the device's local date, which
for anyone in the Americas is the day they mean. Prices are never cached
for betting: an offline copy of a board can be looked at, but it takes no
bets (see the invariants in CLAUDE.md).

### League paths

`football/nfl`, `football/college-football`, `basketball/nba`,
`basketball/mens-college-basketball`, `basketball/wnba`, `baseball/mlb`,
`hockey/nhl`, `soccer/usa.1` (MLS), `soccer/eng.1` (Premier League),
`soccer/uefa.champions`, `mma/ufc`, `golf/pga`. The registry is
`js/sports.js`.

## Fields read

### Scoreboard (`parseBoard`)

Seen 2026-12-02 in every league's response (NFL, college football, NBA,
college basketball, NHL, MLS, Premier League, UFC, golf; MLB and WNBA were
off-season and returned their shape with few or no events).

- `events[].id`, `.date`, `.name`, `.shortName`, `.week.number`
- `events[].competitions[0]`:
  - `.date`, `.neutralSite`, `.venue.fullName`
  - `.status.type.{state, completed, name, detail, shortDetail}`
  - `.competitors[]`: `.homeAway`, `.score` (a string), `.winner`,
    `.records[]` (`type` is `total` in NFL/NBA, `ytd` in the NHL,
    `overall`/`total` for UFC, with a `summary` like `"11-8"`), and `.team`
    (`id`, `displayName`, `shortDisplayName`, `abbreviation`, `color`)
  - `.odds[0]`: see below
- UFC: each **fight** is a competition. The fighter is `competitors[].athlete`,
  `order: 1` is treated as "home", and `type.abbreviation` names the bout.
- Golf: `competitions[0].competitors[]` is the field, with
  `athlete.displayName`, `order` and `score`.

**Status.** Finality is `status.type.completed`, not the status name. Soccer
ends as `STATUS_FULL_TIME`. An NHL shootout ends `STATUS_FINAL` with the
shootout goal already in the score (3-2). `STATUS_CANCELED` arrives with
state `post` and `completed: false`. Every "post but not completed" game is
treated as cancelled, and its bets are refunded.

**Extra time (soccer).** *Assumption:* a match decided in extra time or on
penalties says so in its status name or detail (AET / Pens). No such match
was in the recorded data. If ESPN says it some other way, those bets settle
on the 120-minute score instead of being refunded.

### Odds (`parseOdds`)

Two layouts appear, sometimes in the same response. Both were seen
2026-12-02.

- **Newer:** `moneyline.{home,away,draw}.{close,open}.odds`,
  `pointSpread.{home,away}.{close,open}.{line,odds}`,
  `total.{over,under}.{close,open}.{line,odds}`. Prices are American
  strings ("-155", "+130", "EVEN").
- **Older:** `homeTeamOdds.moneyLine`, `awayTeamOdds.moneyLine`,
  `drawOdds.moneyLine`, `spread` (the **home** line: "KC -2.5" with KC away
  came back as `2.5`) and `overUnder`.
- `provider.{id, displayName}`. DraftKings is `100`, and that id is also the
  provider segment of the props URL.

Odds for NBA and NHL games appear on game day only; NFL has them all week.
Games without odds are priced by the records model in `js/odds.js`.

### UFC fight odds (`parseFightOdds`)

`items[0].homeAthleteOdds.moneyLine`, `items[0].awayAthleteOdds.moneyLine`,
`items[0].details`. "home" is the scoreboard's `order: 1` fighter, which
held on all three fights recorded (2026-12-02). The `details` text names the
favourite ("I. Adesanya -155"). If it names the other corner, the prices are
swapped rather than trusted.

### Player props (`buildProps`)

`items[]` with `type.name` (e.g. "Total Receiving Yards (incl. overtime)"),
`athlete.$ref` (the athlete id is the only thing read out of it), and
`current.target.value` (the line). **Prices are stripped**: the API returns
lines with no odds attached, which is why props are offered at even money on
the real line. The list is paged; one NFL game had 1,590 entries over two
pages (2026-12-02).

The type names the app reads are in `js/props.js`. All NFL names but one, and
every NBA name, were seen 2026-12-02. **"Total Passing Yards" is an
assumption** that follows the pattern; that day's game didn't list it, and
the probe reports it until one does. "Anytime Touchdown Scorer" has no line,
so its chance is estimated from the player's yardage lines.

### Pictures (`logoUrl`, `fighterPhotoUrl`)

**Team logos:** `competitors[].team.logo`, seen 2026-12-03 for every team on
every league's board (and backfilled into the 2026-12-02 fixtures from the
same dates' boards). Always on `https://a.espncdn.com`, in one of two shapes:
`/i/teamlogos/{league}/500/scoreboard/{abbr}.png` (NFL, NBA, WNBA, MLB, NHL)
or `/i/teamlogos/{ncaa|soccer}/500/{teamId}.png`. Anything else is ignored.

**Fighter photos:** the UFC scoreboard has no photo field (each athlete has
only names and a country `flag`). The app builds
`/i/headshots/mma/players/full/{competitorId}.png`, ESPN's usual headshot
path. *Seen 2026-12-03:* 26 of the 28 fighters on that card answered; two
(5212599, 5292007) answered 404, which the smoke test reproduces.

**Resizer:** every picture is requested as
`https://a.espncdn.com/combiner/i?img={path}&w=96&h=96` (logos) or
`&w=132&h=96` (photos, the original's shape). Measured 2026-12-03: a 39 KB
logo comes back at 3.7 KB, a 210 KB photo at 16 KB. *Assumption:* the
resizer is an undocumented ESPN service like the rest; if it stops
answering, every badge quietly goes back to letters. `npm run probe` fetches
two pictures per league and reports it.

### Rosters (`parseRoster`)

NFL groups players (`athletes[].items[]`); the NBA list is flat
(`athletes[]`). Read: `id`, `displayName`, `shortName`, `position.abbreviation`,
`jersey`. Used only to put names on prop lines.

### Box scores (`parseBox`)

`boxscore.players[].statistics[]`, each a group with `keys[]` and
`athletes[].{athlete.id, stats[], didNotPlay}`.

- NFL groups are named (`passing`, `rushing`, `receiving`, …). Compound keys
  like `completions/passingAttempts` arrive as `"21/30"` and are split.
- An NFL player with no stats is simply absent.
- The NBA has one unnamed group (read as `stats`) and marks benched players
  `didNotPlay`.

A prop on a player absent from the box score is refunded. A player who
appears but has no entry for that stat recorded zero.

## Recording fixtures

```bash
npm run record-fixtures            # every job
npm run record-fixtures nba-day    # just one
```

Writes trimmed real responses to `test/fixtures/espn/`. The unit and smoke
tests run on these, so a test failure after re-recording is information
about ESPN, not necessarily a bug. The current set was recorded 2026-12-02.
