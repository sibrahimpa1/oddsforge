# OddsForge

A match-analysis desk for MLS and the Premier League. One model prices every market of a match, you change the
assumptions and see what moves, and you bet fake credits to find out whether you were right.

**[Live demo](https://sibrahimpa1.github.io/oddsforge/)**: runs entirely in your browser on bundled data.

![Upcoming matches with fair prices next to the bookmaker's](docs/screenshots/matches.png)

It runs offline on bundled public data: MLS results, closing odds and xG, Premier League results with opening and closing
odds, and a snapshot of the 2026 MLS playoffs. Fake credits only: no deposits, no payouts, no bookmaker links.

**The model does not beat the closing line, and the app says so.** On the 2019 to 2025 holdout its log-loss is 1.0375 against
1.0236 for Pinnacle's closing price. Betting its edges at the best closing price from 2019 to 2026 lost 3.7% per bet.

## What you can do

- **Re-price a match.** Take players out, change rest, venue, altitude or turf, scale the goals, or lean on the market.
  Results, handicaps and totals move together, each step shows its effect on expected goals, and every price shows the
  expected goals at which it would be fair.
- **Price it in play.** Set the minute, score and red cards. Recent finished matches play back their real goals.
- **Replay a matchday.** Bet on past rounds with predictions made only from earlier matches, then kick off.
  Premier League bets are taken at the opening price and scored against the close, and each match shows how far its line moved.
- **See whether it was skill or luck.** Your settled bets are set against everything the same bets could have made at the market's
  own chances: how often luck alone does as well, and how many bets it would take to prove the model's edge. Usually thousands.
- **Compare models.** Reliability curves, log-loss and Brier score against the market, by season, favourite, month, stage or travel.
  A challenger takes over only if it passes every check on the full holdout. One click rolls it back.
- **Test a staking rule.** See the drawdowns to expect, the chance of hitting a stop, and the largest Kelly share that
  stays inside your limit. Often that is zero.
- **Set limits.** Lower limits work at once, higher ones after 24 hours, and a break can't be cut short.

| What-if | In play |
| --- | --- |
| ![A match with a what-if: a player out, a neutral venue and fewer goals re-price every market](docs/screenshots/match.png) | ![Win probability through a finished match](docs/screenshots/in-play.png) |
| **Model** | **Staking** |
| ![Reliability curve and promotion checks](docs/screenshots/model.png) | ![Bankroll simulation](docs/screenshots/staking.png) |

![Skill or luck: seven settled bets among all the results they could have had](docs/screenshots/luck.png)

## Run it

Python 3.11+ and Node 22+. No keys needed.

```bash
git clone https://github.com/sibrahimpa1/oddsforge.git && cd oddsforge/backend
python -m venv .venv && . .venv/bin/activate && pip install -e ".[dev]"
oddsforge all                          # database, tuning and backtest from the bundled data, 1 to 3 minutes
ODDSFORGE_OFFLINE=1 oddsforge serve    # API on :8000
```

```bash
cd oddsforge/web && npm install && npm run dev    # app on :3000
```

Or `docker compose up --build`. Offline mode sets the clock to the moment the fixtures and prices were captured. Without it
the API refreshes them from ESPN.

`.env.example` lists the settings. `ANTHROPIC_API_KEY` lets Claude write the match note (without it you get a sample filled in from
a template), and `ODDS_API_KEY` adds prices from more bookmakers.

```bash
cd backend && pytest -q && ruff check oddsforge tests
python tests/pipeline_check.py         # after `oddsforge all`: the numbers in this README still hold
```

### The static demo

```bash
cd web && npm run demo                 # after `oddsforge all`, with the backend's virtual environment active
```

This writes the site to `web/out`. The pipeline's predictions, prices and models are exported as small JSON files, and a TypeScript
port of the engine (`web/demo`) answers the same requests the API would. CI records what the API answers to a list of what-ifs, lab
and staking requests and one player's whole session, and fails if the port answers differently.

## How it works

```
sources -> database -> ratings -> context -> score matrix -> every market -> edge against the no-vig price
```

- **Ratings.** Time-weighted Poisson attack and defence. MLS uses 60% xG and 40% goals, the Premier League goals only.
- **Context.** A LightGBM model on top of the ratings for rest, travel, altitude, turf and knockout matches, trained only on
  out-of-sample ratings.
- **One score matrix.** Dixon-Coles probabilities for each score. All markets are read from it, so they can't contradict
  each other. A what-if with no changes returns exactly the model's own price.
- **Walk-forward everywhere.** Each week is predicted from the matches before it. Changing later results does not change an
  earlier rating, and a test checks that.
- **In play.** Goal rates for the time left, adjusted for who leads. The adjustment is fitted on half-time scores of earlier
  seasons. Red-card effects are published estimates (Vecer, Kopriva and Ichiba, 2009), not fitted here.
- **Betting service.** Prices come from the server, bets on one account run one at a time, a repeated request places one bet, and
  each bet is paid once. Player tokens are stored hashed.

### Results

| Holdout, log-loss (lower is better) | MLS 2019 to 2025 | Premier League 2019-20 to 2025-26 |
| --- | ---: | ---: |
| Model in charge | 1.0375 | 0.9773 |
| Calibrated challenger | 1.0378 | 0.9779 |
| Blend with the market | 1.0238 | 0.9625 |
| Pinnacle close | 1.0236 | 0.9583 |

The calibrated challenger fails the promotion checks. The blend passes, because it puts almost all its weight on the market.

The backtest page also shows the same model with a common mistake built in: ratings fitted on the season being tested. That turns a
4.5% loss into a 5.8% profit.

The full report is in [`data/reports/backtest.json`](data/reports/backtest.json).

## Limits

- In the live demo your player exists only in your browser, so the leaderboard shows one player. Prices are the bundled snapshot,
  bets on upcoming matches stay open, and the match note is the template sample.
- Free MLS data has closing prices only, so there is no closing-line value for MLS replay bets.
- There are no dated line-ups in the free data. Players out can be tested on upcoming matches, but not backtested.
- The clock inside each half is assumed to run evenly, and goal minutes exist only for recent MLS matches.
- Every market settles on the score after 90 minutes. A match that went to extra time stays open until its goal minutes are known.
- Premier League results before 2019-20 have a date but no kick-off time.
- The luck check treats every bet as won or lost at its no-vig chance. Refunds are left out, and half wins on quarter lines count as full
  ones in the spread. On house prices the market's chance is the default model's own.
- The weather control scales goals by an amount you choose. The model has no weather data.
- Player accounts are a name and a token in the browser. That suits a demo with fake credits, not real users.

## Data

[football-data.co.uk](https://www.football-data.co.uk) (results and odds, free for non-commercial use),
[American Soccer Analysis](https://www.americansocceranalysis.com) (MLS xG), ESPN's public scoreboard (fixtures and results),
and optionally [The Odds API](https://the-odds-api.com).

If gambling is causing you harm: US 1-800-GAMBLER, UK GamCare 0808 8020 133.

Built by Senka Ibrahimpašić ([@sibrahimpa1](https://github.com/sibrahimpa1)). MIT, see [LICENSE](LICENSE).
