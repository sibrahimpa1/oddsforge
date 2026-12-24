"""Skill or luck: the exact spread of what a player's bets could have made."""

import itertools
import math

import numpy as np
import pytest
from test_betting import _match, s  # noqa: F401
from test_security import _new, _player, _slip, client  # noqa: F401

from oddsforge.betting import luck
from oddsforge.betting import service as bets
from oddsforge.db import Bet, BetLeg


def _bet(i, stake, odds, p, won, ev=0.05, result=None, market_prob=...):
    legs = [
        BetLeg(odds=o, market_prob=q if market_prob is ... else market_prob, result=result or "x")
        for o, q in zip(odds, p, strict=True)
    ]
    payout = stake if result == "void" else round(stake * math.prod(odds), 2) if won else 0.0
    return Bet(id=i, stake=stake, status="won" if won else "lost", payout=payout, model_ev=ev, legs=legs)


def test_it_agrees_with_counting_every_outcome():
    mine = [
        _bet(1, 10, [2.1], [0.45], True),
        _bet(2, 7.35, [3.4], [0.28], False),
        _bet(3, 4, [2.0, 1.8], [0.48, 0.53], False),
        _bet(4, 12.5, [1.5], [0.64], True),
    ]
    pays = [(2100, 0.45), (2499, 0.28), (1440, 0.48 * 0.53), (1875, 0.64)]
    got, stake = 2100 + 1875, 3385
    as_good = mean = 0.0
    for outcome in itertools.product([0, 1], repeat=4):
        chance = math.prod(p if w else 1 - p for w, (_, p) in zip(outcome, pays, strict=True))
        total = sum(c for w, (c, _) in zip(outcome, pays, strict=True) if w)
        as_good += chance * (total >= got)
        mean += chance * (total - stake) / 100
    out = luck.check(mine)
    assert out["bets"] == 4 and out["profit"] == pytest.approx((got - stake) / 100)
    assert out["as_good"] == pytest.approx(as_good, abs=1e-12)
    assert out["expected"] == pytest.approx(mean, abs=1e-9)
    assert sum(b["p"] for b in out["bars"]) == pytest.approx(1, abs=0.011)


def test_many_large_bets_still_have_the_right_mean_and_spread():
    pays = [(9_137 + 311 * i, 0.3 + 0.001 * i) for i in range(300)]
    dist, step = luck.spread(pays)
    x = np.arange(len(dist)) * step
    mean, var = sum(c * p for c, p in pays), sum(c * c * p * (1 - p) for c, p in pays)
    assert step > 1 and len(dist) < luck.CELLS + 400
    assert dist.sum() == pytest.approx(1) and (dist * x).sum() == pytest.approx(mean)
    assert ((x - mean) ** 2 * dist).sum() == pytest.approx(var, rel=1e-4)


def test_refunds_are_left_out_and_old_bets_are_counted_as_skipped():
    out = luck.check(
        [
            _bet(1, 10, [2.0], [0.5], True),
            _bet(2, 10, [2.0], [0.5], False, result="void"),
            _bet(3, 10, [2.0], [0.5], True, market_prob=None),
        ]
    )
    assert (out["bets"], out["skipped"], out["as_good"]) == (1, 1, pytest.approx(0.5))
    assert luck.check([]) == {"bets": 0, "skipped": 0}


def test_a_small_edge_needs_thousands_of_bets_and_no_edge_can_not_be_proven():
    even = [_bet(i, 10, [2.0], [0.5], i % 2 == 0, ev=0.03) for i in range(10)]
    assert luck.check(even)["needed"] == math.ceil((1.6449 + 0.8416) ** 2 / 0.03**2)
    assert luck.check([_bet(1, 10, [2.0], [0.5], True, ev=0.0)])["needed"] is None


def test_the_market_chance_is_kept_when_the_bet_is_placed(s):  # noqa: F811
    m = _match(s)
    u = bets.create_user(s, "ana")
    b = bets.place_bet(s, u, [{"match_id": m.id, "market": "1x2", "selection": "home"}], 10, "replay")
    assert 0.44 < b.legs[0].market_prob < 1 / 2.10


def test_luck_is_private_and_waits_for_a_result(client):  # noqa: F811
    assert client.get("/api/luck").status_code == 401
    h = _player(client)
    mid, day = _new()
    client.post("/api/bets", json=_slip(mid), headers=h)
    assert client.get("/api/luck", headers=h).json()["bets"] == 0
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": day}, headers=h)
    out = client.get("/api/luck", headers=h).json()
    assert out["bets"] == 1 and out["profit"] == 11 and 0.44 < out["as_good"] < 0.48
