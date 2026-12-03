# Sports King — plan and decisions

*Rewritten 2026-12-02, when the app's goal changed. The earlier plan (NFL
pick'em, fantasy, leagues, accounts and a $5 tier on the shared accounts
server) is superseded; it is in git history at `c636c65` and earlier. The
decision log at the end records what replaced what.*

Built to the house rules in `neiloza/GameHub` → `setup/`. Where this plan
departs from them it says so and says why.

---

## 1. What it is

A personal app for watching scores and predicting them with play money.

Real sportsbooks are built to take their customers' money steadily: every
price carries a margin, so over enough bets the house wins whoever you back.
The excitement people get from them comes from making a call and seeing it
land. This app keeps that and removes the cost:

- You bet **gold**. You start with 100. If you run out with nothing riding,
  you get 100 again and a new run starts. There's no ceiling.
- Prices are **fair**: the market's own line with the margin removed. Over
  time your gold only grows if you predict better than the market.
- The Record tab measures exactly that. It compares your win rate with the
  rate the prices implied, by league and by how likely your picks were.

There is one bet: **who wins.** Pick a team (or a fighter), set a stake,
done; the whole bet fits on one screen. Soccer is "draw no bet": a draw
hands the stake back. The prices come from the same lines a real book
posts. (Until 2026-12-03 the app also sold spreads, totals, three-way
soccer and NFL/NBA player props; the owner cut them as too many options,
D12. Bets already placed on them still settle.)

Out of scope, on purpose: real money in any form, buying gold, accounts,
friends, leagues, chat, leaderboards, ads, analytics.

## 2. Architecture

A static PWA with no server. The phone reads ESPN's public JSON API directly,
which works because ESPN answers every origin with
`Access-Control-Allow-Origin: *`. The fields read and the evidence for each
are in `docs/DATA.md`.

```
js/espn.js   URLs and parsers      ┐
js/odds.js   pricing and grading   │  pure: imported by the app, the unit
js/props.js  old prop grading      │  tests (recorded fixtures) and
js/wallet.js gold and stats        ┘  scripts/probe.mjs (live ESPN)
js/api.js    fetch, deadline, offline copy
js/data.js   board / box-score loaders on top
js/settle.js finds finished games, settles open bets
js/views/    games, game sheet, bets, record, settings
```

The rules live in pure modules so the probe and the tests run the same code
the phone does. A probe that reimplemented the parser could pass while the
app was broken.

State is one localStorage document, `sportsbook:v2`: settings, the wallet,
every bet ever placed (capped at 2,000) and a short gold history for the
chart. Bets store what they need to draw themselves later: label, price,
stake, game text. History never needs ESPN again.

## 3. Pricing

**From the market.** ESPN's scoreboard carries one sportsbook's line,
DraftKings at the time of writing. The two (or three) American prices are
turned into implied probabilities and normalised to sum to 1, which removes
the margin exactly. The app's multiplier is `1 / p`, rounded to two decimals.
`p` is clamped to [0.03, 0.97] so no price is a lottery ticket or a
certainty.

**Soccer, draw no bet.** The market prices three outcomes; the app offers
two. A team's price is its chance given that somebody wins,
`p(home) / (p(home) + p(away))`, and a draw at 90 minutes returns the
stake. That keeps the two prices summing to 1 with no margin. Selling the
team at its three-way chance instead would give every soccer backer the
draw for free.

**Without a market line.** Before game day the NBA and NHL have no line
(the NFL has them all week), and some college games never get one. Those
are priced by a small model:

- each team's win rate, shrunk toward .500 by a per-sport constant (a few
  wins in, a 3-0 team is not a 100% team);
- the two combined with log5;
- a home edge added in log-odds;
- the result clamped to [0.10, 0.90].

The sheet says "Estimated from records" when this model sets the price.
Soccer with no line uses the league-wide base rates (home 45%, draw 26%,
away 29%), made draw-no-bet the same way. The shrink constants and home edges are rough (*verify this*
against a season of results if the model matters more than it does now).

**Player props, spreads and totals** were offered until 2026-12-03 and are
gone (D12). Their grading stays, for bets placed before then.

**Golf** is scores only. ESPN publishes no golf odds or rankings, so a price
would be a guess, and an even-money head-to-head between a world number one
and a qualifier would be free gold. That's not a game.

## 4. Gold

- Stakes are whole gold, at least 1, at most what you hold.
- The price is **locked when the bet is placed**. A later line move changes
  nothing.
- A win pays `round(stake × multiplier)`, stake included. A push or a void
  returns the stake.
- A bet can be cancelled until its game starts, and gets the stake back only.
- **Refill:** when gold is below 1 *and nothing is riding*, the wallet resets
  to 100, a new run begins and the refill is counted. While a bet is still
  riding, an all-in loss is not yet a bust. Without that rule you could stake
  everything, get refilled, and still collect if the bet came in.
- **Bets need a fresh price.** Only a price fetched in the last 15 minutes,
  from the network rather than the offline copy, and before the start can
  take a bet. Without this, a phone that has been asleep since the afternoon
  could back a team at the afternoon's price after the news broke.

## 5. Data and the licence question

ESPN's endpoints are undocumented, and Disney's terms do not allow automated
or commercial use. For a personal app used by its owner that is a tolerable
risk; for a public one it isn't. **Before anyone else uses this app**, swap
`js/espn.js` for a licensed provider. The front-runner from the earlier plan
was BALLDONTLIE (≈ $9.99/sport/month at the time; *verify current pricing
and whether it carries odds*). A licensed provider with a key can't be called
from the phone, so that swap brings a server back. Recording that now so it
isn't a surprise.

Because the adapter is one module with recorded fixtures and a probe, the
swap is: a new adapter that produces the same event shape, new fixtures, the
same tests. The team logos and fighter photos (since 2026-12-03) also come
from ESPN and need replacing too; without them the badges simply go back to
letters on the team colour.

## 6. Settlement

On launch, when the app returns to the foreground, every two minutes while
it is open, and after each live-score refresh, the app:

1. takes the open bets whose game should be over by now (start time plus a
   per-sport minimum length);
2. fetches each needed day's board from the network, never the offline copy;
   it also searches the neighbouring days if the game moved;
3. grades the winner from the final score (and, for a spread, total or prop
   bet placed before 2026-12-03, the score or the box score);
4. voids a game that has been missing for more than 3 days or postponed for
   more than a week;
5. refills an empty wallet if nothing is riding.

So bets settle only when the app is opened. That is the cost of having no
server, and for a personal app it is the right trade.

A graded bet is written once. A later stat correction does not flip it.

## 7. Not built, and next

- **Real-phone check** (CLAUDE.md, Waiting on a human): ESPN's CDN refuses
  headless browsers. Desktop Chrome reads it (seen 2026-12-03 on the live
  site); a phone has not been seen doing it yet.
- **Soccer extra time:** the rule (the winner settles on 90 minutes, so
  extra time voids the bet) depends on an *assumed* ESPN status. Confirm
  it on the first knockout match that goes to extra time.
- **Licensed provider** before any public launch (§5).

## Decision log

| # | Decision | Date |
|---|---|---|
| D1 | **Data:** ESPN's public JSON API, read directly from the phone; no server. Licensed provider (and a server) before any public launch. *Supersedes the old D1 and D7 (server inside `woz-accounts`).* | 2026-12-02 |
| D2 | **Three tabs:** Games · Bets · Record. Settings behind the gear. *Supersedes the five-tab layout.* | 2026-12-02 |
| D3 | **Sports:** football, basketball, baseball, hockey, soccer, golf, and UFC as the seventh. The brief said "and one other"; UFC was chosen because it is a big US betting sport with its own audience and ESPN carries per-fight odds (NASCAR and tennis were the alternatives). *Assumption; easy to swap in `js/sports.js`.* | 2026-12-02 |
| D4 | **Golf is view-only:** no odds or rankings exist in the data, so there is no fair price. | 2026-12-02 |
| D5 | ~~**Player props:** NFL and NBA, over/under at even money on the book's real line; anytime TD estimated and labelled.~~ *Superseded by D12.* | 2026-12-02 |
| D6 | **Fair odds:** margin removed, `p` clamped to [0.03, 0.97], no house edge anywhere. | 2026-12-02 |
| D7 | **Gold:** start at 100; refill to 100 only when broke with nothing riding; no ceiling; whole-gold stakes. | 2026-12-02 |
| D8 | **Look:** colours green, white, brown, gold, in that order of weight (2026-09-28). **Name "Sports King", icon a football wearing a gold crown** (2026-12-02; was "Sportsbook" and a plain football). **Icon simplified 2026-12-03** to read as regal: upright ball, five-point crown with pearls and an emerald, plain deep-green ground with a soft glow; the turf stripes and yard lines are gone. The display name only: internal ids stay `sportsbook` so no one's saved gold, bets or backups are stranded. | 2026-12-03 |
| D11 | **Team logos and UFC fighters' photos** in the badges, from ESPN's image host, at the owner's request. *Supersedes "no logo images": letters on the team colour stay as the fallback.* Gold is drawn as a gold bar, not the coin emoji. | 2026-12-03 |
| D12 | **One bet: who wins.** Spreads, totals, three-way soccer and player props are gone, at the owner's request ("too many options"); the game sheet is two team tiles, a stake and one button, and fits on one screen. Soccer is draw no bet (§3). Open bets on the old markets still settle. *Supersedes D5.* | 2026-12-03 |
| D9 | **Personal only:** no accounts, sign-in, payments, leagues, friends, pick'em or fantasy. *Supersedes the old D3 (fantasy), D4 ($5 tier), D5 (proximity), D6 (news) and D9 (NFL squad game).* | 2026-12-02 |
| D10 | **Settlement on the device,** when the app is open. | 2026-12-02 |
