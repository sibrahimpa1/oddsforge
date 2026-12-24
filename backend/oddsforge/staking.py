"""Staking lab: what a betting rule did in the holdout seasons, and what a player should expect from it.

History is one path. The Monte Carlo part draws whole matchdays at random from the same history, so
bets that ran on the same day stay together, and shows the spread of outcomes: how deep the drawdowns
get, how often a stop is hit, and which Kelly fraction would still respect a drawdown limit.
Stakes on a day are set from the bankroll at the start of that day.
"""

from __future__ import annotations

import functools

import numpy as np
import pandas as pd
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .backtest.betting import Strategy, candidate_bets, quotes_frame
from .backtest.metrics import bootstrap_roi
from .db import Match, OddsQuote, Prediction, session
from .registry import HOLDOUT_FROM

PATHS = 2000
FRACTIONS = [0.02, 0.05, 0.1, 0.15, 0.2, 0.25, 0.35, 0.5, 0.75, 1.0]
RISK = 0.10  # a stake size is acceptable when at most 1 path in 10 breaks the drawdown limit


@functools.lru_cache(maxsize=24)
def _candidates(league: str, model: str, market: str, book: str, timing: str, stamp: tuple) -> pd.DataFrame:
    with session() as s:
        wf = pd.DataFrame(
            s.execute(
                select(
                    Match.id,
                    Match.season,
                    Match.kickoff,
                    Match.home_goals,
                    Match.away_goals,
                    Prediction.lam_h,
                    Prediction.lam_a,
                    Prediction.rho,
                    Prediction.p_home,
                    Prediction.p_draw,
                    Prediction.p_away,
                )
                .join(Prediction, Prediction.match_id == Match.id)
                .where(
                    Match.league == league,
                    Prediction.model == model,
                    Match.status == "final",
                    Match.home_goals.is_not(None),
                    Match.season >= HOLDOUT_FROM[league],
                )
                .order_by(Match.kickoff, Match.id)
            ).all(),
            columns=["id", "season", "kickoff", "hg", "ag", "lh", "la", "rho", "p_home", "p_draw", "p_away"],
        )
        books = {book, "pinnacle"}
        q = quotes_frame(
            s.execute(
                select(
                    OddsQuote.match_id,
                    OddsQuote.market,
                    OddsQuote.line,
                    OddsQuote.book,
                    OddsQuote.timing,
                    OddsQuote.price_a,
                    OddsQuote.price_b,
                    OddsQuote.price_c,
                )
                .join(Match, Match.id == OddsQuote.match_id)
                .where(Match.league == league, OddsQuote.market == market, OddsQuote.book.in_(books))
            ).all()
        )
    st = Strategy(
        "lab", market=market, book=book, timing=timing, clv_book="pinnacle" if timing == "open" else None
    )
    return candidate_bets(wf, q, st)


def candidates(s: Session, league: str, model: str, market: str, book: str, timing: str) -> pd.DataFrame:
    stamp = s.execute(
        select(func.count(Prediction.id), func.max(Prediction.id)).where(Prediction.model == model)
    ).one()
    return _candidates(league, model, market, book, timing, (str(s.get_bind().url), *stamp))


def kelly(ev: np.ndarray, price: np.ndarray, fraction: float, cap: float) -> np.ndarray:
    p = (1 + ev) / price  # EV-equivalent win probability, handles pushes
    return np.clip((p * price - 1) / (price - 1) * fraction, 0, cap)


def day_returns(bets: pd.DataFrame, stakes: np.ndarray, day_cap: float) -> np.ndarray:
    """Return on the start-of-day bankroll per matchday. Stakes over the daily cap are scaled down."""
    day = bets["day"].to_numpy()
    n = int(day.max()) + 1
    total = np.bincount(day, stakes, n)
    scale = np.where(total > day_cap, day_cap / np.maximum(total, 1e-12), 1.0)
    return np.bincount(day, stakes * scale[day] * (bets["factor"].to_numpy(float) - 1), n)


EPS = 1e-9  # a fall of exactly the limit is not over it, whatever the last bit says


def _paths(ret: np.ndarray, idx: np.ndarray, compound: bool, stop: float | None) -> np.ndarray:
    """Bankroll paths (start = 1), rows are days. A path that hits the stop stays where it is."""
    r = ret[idx]
    bank = np.cumprod(1 + r, axis=0) if compound else np.maximum(1 + np.cumsum(r, axis=0), 0)
    if not compound:
        bank = np.where(np.minimum.accumulate(bank, axis=0) <= 0, 0.0, bank)
    if stop:
        peak = np.maximum(np.maximum.accumulate(bank, axis=0), 1.0)
        hit = bank <= peak * (1 - stop + EPS)
        first = np.where(hit.any(axis=0), hit.argmax(axis=0), len(r))
        rows = np.minimum(np.arange(len(r))[:, None], np.minimum(first, len(r) - 1)[None, :])
        bank = np.take_along_axis(bank, rows, axis=0)
    return bank


def drawdown(bank: np.ndarray) -> np.ndarray:
    peak = np.maximum(np.maximum.accumulate(bank, axis=0), 1.0)
    return (1 - bank / peak).max(axis=0)


def _streak(lost: np.ndarray) -> int:
    best = run = 0
    for x in lost:
        run = run + 1 if x else 0
        best = max(best, run)
    return best


def simulate(
    cands: pd.DataFrame,
    *,
    min_edge: float,
    max_edge: float,
    staking: str,
    size: float,
    cap: float,
    day_cap: float,
    stop: float | None,
    horizon: int,
    dd_limit: float,
    season_from: str | None = None,
    season_to: str | None = None,
    seed: int = 11,
) -> dict:
    """`size` is the Kelly fraction, or the flat stake as a share of the starting bankroll."""
    b = cands
    if len(b):
        b = b[(b.ev >= min_edge) & (b.ev <= max_edge)]
        if season_from:
            b = b[b.season >= season_from]
        if season_to:
            b = b[b.season <= season_to]
    if len(b) < 30:
        return {"bets": int(len(b)), "enough": False}
    b = b.sort_values("kickoff", kind="stable").copy()
    dates = pd.to_datetime(b.kickoff).dt.date
    b["day"] = pd.factorize(dates)[0]
    ev, price = b.ev.to_numpy(float), b.price.to_numpy(float)
    compound = staking == "kelly"
    stakes = kelly(ev, price, size, cap) if compound else np.full(len(b), min(size, cap))

    ret = day_returns(b, stakes, day_cap)
    n_days = len(ret)
    hist = _paths(ret, np.arange(n_days)[:, None], compound, stop)[:, 0]
    profit = b.factor.to_numpy(float) - 1
    lo, hi = bootstrap_roi(profit, np.ones(len(b)))

    per_day = len(b) / n_days
    days = int(np.clip(round(horizon / per_day), 5, 400))
    idx = np.random.default_rng(seed).integers(0, n_days, size=(days, PATHS))
    bank = _paths(ret, idx, compound, stop)
    dd = drawdown(bank)
    final = bank[-1]
    points = np.unique(np.linspace(0, days - 1, min(days, 60)).astype(int))
    fan = [{"bets": 0, **{f"p{q}": 1.0 for q in (5, 25, 50, 75, 95)}}] + [
        {
            "bets": int(round((d + 1) * per_day)),
            **{f"p{q}": float(np.percentile(bank[d], q)) for q in (5, 25, 50, 75, 95)},
        }
        for d in points
    ]

    sizes, best = [], 0.0
    for f in FRACTIONS:
        fb = _paths(day_returns(b, kelly(ev, price, f, cap), day_cap), idx, True, None)
        risk, median = float((drawdown(fb) > dd_limit + EPS).mean()), float(np.median(fb[-1]))
        sizes.append({"fraction": f, "median": median, "risk": risk})
        if risk <= RISK and median > 1:
            best = f
    clv = b.clv.dropna()
    names = b.season.groupby(b.season).agg(len)
    seasons = [
        {"season": k, "bets": int(n), "roi": float((b.factor[b.season == k] - 1).mean())}
        for k, n in names.items()
    ]
    step = max(1, n_days // 200)
    first = list(dict.fromkeys(dates))
    return {
        "enough": True,
        "bets": int(len(b)),
        "days": n_days,
        "roi": float(profit.mean()),
        "roi_ci95": [lo, hi],
        "model_ev": float(ev.mean()),
        "hit_rate": float((profit > 0).mean()),
        "avg_price": float(price.mean()),
        "avg_stake": float(stakes.mean()),
        "longest_losing_run": _streak(profit < 0),
        "clv": {"mean": float(clv.mean()), "beat": float((clv > 0).mean()), "n": int(len(clv))}
        if len(clv)
        else None,
        "history": {
            "final": float(hist[-1]),
            "max_drawdown": float(drawdown(hist[:, None])[0]),
            "stopped": bool(stop and drawdown(hist[:, None])[0] >= stop - EPS),
            "curve": [
                {"t": first[i].isoformat(), "bank": float(hist[i])}
                for i in [*range(0, n_days - 1, step), n_days - 1]
            ],
        },
        "outlook": {
            "horizon": int(round(days * per_day)),
            "paths": PATHS,
            "fan": fan,
            "loss": float((final < 1 - EPS).mean()),
            "median": float(np.median(final)),
            "drawdown_median": float(np.median(dd)),
            "drawdown_p95": float(np.percentile(dd, 95)),
            "over_limit": float((dd > dd_limit + EPS).mean()),
            "stopped": float((dd >= stop - EPS).mean()) if stop else None,
        },
        "sizes": sizes,
        "best_fraction": best,
        "dd_limit": dd_limit,
        "seasons": seasons,
    }
