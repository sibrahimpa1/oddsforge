"""Skill or luck: what a player's settled bets would have made if the market's chances were right.

Every bet wins with the no-vig chance the market gave it when it was placed, or loses. The payouts of all
bets together then have an exact distribution, and the player's own result has a place in it. Nothing is
simulated, so the same bets always give the same answer.
"""

from __future__ import annotations

import math

import numpy as np

from ..db import Bet

CELLS = 60_000  # payouts are counted in cents, or in steps of a few cents once there are more than this
BARS = 25
CONFIDENCE, POWER = 1.6449, 0.8416  # one-sided 95%, and a four in five chance of seeing it


def spread(pays: list[tuple[int, float]]) -> tuple[np.ndarray, int]:
    """Chance of every total payout, and the cents in one step. `pays` holds each payout in cents and its chance."""
    total = sum(c for c, _ in pays)
    step = max(1, math.ceil(total / CELLS))
    out = np.zeros(total // step + len(pays) + 2)
    out[0] = 1.0
    for cents, p in pays:
        k, part = cents // step, cents % step / step  # a payout between two steps is shared by both
        won = np.zeros_like(out)
        won[k:] = out[: len(out) - k] * (1 - part)
        won[k + 1 :] += out[: len(out) - k - 1] * part
        out = out * (1 - p) + won * p
    return out, step


def check(bets: list[Bet]) -> dict:
    pays, staked, got, skipped = [], 0, 0, 0
    model = market = var = 0.0
    for b in sorted((b for b in bets if b.status != "open"), key=lambda b: b.id):
        legs = [lg for lg in b.legs if lg.result != "void"]  # a refunded leg decides nothing
        if not legs:
            continue
        if any(lg.market_prob is None for lg in legs):  # placed before the market's chance was kept
            skipped += 1
            continue
        p = math.prod(lg.market_prob for lg in legs)
        win = round(b.stake * math.prod(lg.odds for lg in legs), 2)
        pays.append((round(win * 100), p))
        staked += round(b.stake * 100)
        got += round(b.payout * 100)
        market += win * p - b.stake
        model += b.stake * b.model_ev if b.model_ev is not None else win * p - b.stake
        var += win**2 * p * (1 - p)
    n = len(pays)
    if not n:
        return {"bets": 0, "skipped": skipped}

    dist, step = spread(pays)
    cdf = np.cumsum(dist)

    def at(q: float) -> int:
        return int(np.searchsorted(cdf, q))

    def profit(i: int) -> float:
        return (i * step - staked) / 100

    here = got // step
    lo, hi = min(at(0.005), here), max(at(0.995), here)
    width = math.ceil((hi - lo + 1) / BARS)
    ahead = model - market  # what the model claims to know better than the market
    return {
        "bets": n,
        "skipped": skipped,
        "profit": (got - staked) / 100,
        "expected": market,
        "low": profit(at(0.05)),
        "high": profit(at(0.95)),
        "as_good": float(dist[here:].sum()),
        "bars": [
            {"from": profit(i), "to": profit(i + width), "p": float(dist[i : i + width].sum())}
            for i in range(lo, hi + 1, width)
        ],
        "model_expected": model,
        "needed": math.ceil(((CONFIDENCE + POWER) / ahead) ** 2 * var * n) if ahead > 0.005 * n else None,
    }
