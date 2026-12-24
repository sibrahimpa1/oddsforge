"""What-if pricing, in-play prices, model promotion, staking lab, limits and closing-line value."""

from datetime import datetime, timedelta

import numpy as np
import pandas as pd
import pytest
from sqlalchemy import select
from test_betting import _match
from test_security import _new, _player, _slip, client  # noqa: F401

from oddsforge import db, desk, inplay, lab, scenario, staking
from oddsforge.api import match_card
from oddsforge.betting import service as bets
from oddsforge.db import KV, Bet, Match, OddsQuote, PlayerLimits, PlayerSeason, Prediction, utcnow
from oddsforge.etl.load import _espn_events
from oddsforge.model.calibrate import blend_walk_forward, fit_calibration, pool
from oddsforge.model.dixon_coles import lambdas_from_1x2, outcome_probs, score_matrix


@pytest.fixture()
def s(tmp_path):
    db.reset_engine(f"sqlite:///{tmp_path / 'desk.db'}")
    with db.session() as s:
        yield s


def _run(s, m, mode="replay", model="mls_v1", **x):
    return scenario.run(s, m, mode, model, scenario.Inputs(**x))


def _with_home_adv(s, m, h=0.25):
    s.scalar(select(Prediction).where(Prediction.match_id == m.id)).features = {"home_adv": h}
    s.commit()


# ---------------------------------------------------------------- what-if


def test_a_what_if_without_changes_is_the_models_own_price(s):
    out = _run(s, _match(s))
    assert out["model"]["lam_h"] == out["base"]["home"] == pytest.approx(1.6)
    assert all(r["ev"] == r["base_ev"] for r in out["rows"])


def test_each_change_moves_goals_the_way_it_should(s):
    m = _match(s)
    _with_home_adv(s, m)
    assert _run(s, m, neutral=True)["model"]["lam_h"] == pytest.approx(1.6 * np.exp(-0.25))
    out = _run(s, m, goals_pct=-20, home_pct=10)
    assert out["model"]["lam_h"] == pytest.approx(1.6 * 0.8 * 1.1)
    assert out["model"]["lam_a"] == pytest.approx(1.1 * 0.8)
    assert [x["key"] for x in out["steps"]] == ["ratings", "goals", "judgement"]
    assert out["steps"][-1]["home"] == pytest.approx(out["model"]["lam_h"])


def test_every_market_moves_together(s):
    lad = _run(s, _match(s), home_pct=20, away_pct=-10)["model"]["ladder"]
    ah = {r["line"]: r for r in lad["asian_handicap"]}
    assert ah[-0.5]["home_prob"] == pytest.approx(lad["1x2"]["home"])
    assert ah[0.0]["home_prob"] == pytest.approx(lad["dnb"]["home"])
    assert sum(lad["1x2"].values()) == pytest.approx(1)


def test_full_market_weight_gives_the_no_vig_market(s):
    out = _run(s, _match(s), market_weight=1)
    for k, p in out["market"]["p"].items():
        assert out["model"]["ladder"]["1x2"][k] == pytest.approx(p, abs=1e-3)


def test_breakeven_is_where_the_edge_disappears(s):
    out = _run(s, _match(s))
    rho = out["model"]["rho"]
    checked = 0
    for r in out["rows"]:
        if r["breakeven"]:
            b = r["breakeven"]
            p = outcome_probs(score_matrix(b["home"], b["away"], rho))[
                ["home", "draw", "away"].index(r["selection"])
            ]
            assert p * r["price"] == pytest.approx(1, abs=1e-3)
            checked += 1
    assert checked >= 2


def test_controls_that_cannot_work_are_reported_not_faked(s):
    out = _run(s, _match(s), rest_home=3, absent=["x"], neutral=True)
    assert set(out["ignored"]) == {"rest_home", "absent", "neutral"}
    assert out["model"]["lam_h"] == out["base"]["home"]
    assert out["controls"] == {"context": False, "neutral": False, "lineups": False, "market": True}


def test_newton_inversion_recovers_the_goal_rates():
    for lh, la in ((1.6, 1.1), (0.5, 2.9), (3.4, 0.4), (1.2, 1.2)):
        ph, _, pa = outcome_probs(score_matrix(lh, la, -0.05))
        assert lambdas_from_1x2(ph, pa, -0.05) == pytest.approx((lh, la), abs=1e-5)


def test_saved_what_ifs_belong_to_their_player(client):  # noqa: F811
    a, b = _player(client, "ana"), _player(client, "ben")
    mid, _ = _new()
    body = {"name": "Wet pitch,\u200b striker  out", "inputs": {"home_pct": -15}}
    x = client.post(f"/api/matches/{mid}/scenarios", json=body, headers=a).json()
    assert x["name"] == "Wet pitch, striker out"
    assert x["blind"] and x["result"]["home"] == pytest.approx(1.6 * 0.85)
    assert client.get(f"/api/matches/{mid}/scenarios", headers=b).json() == []
    assert client.delete(f"/api/scenarios/{x['id']}", headers=b).status_code == 404
    assert client.delete(f"/api/scenarios/{x['id']}", headers=a).status_code == 204
    for _ in range(desk.MAX_SCENARIOS):
        assert client.post(f"/api/matches/{mid}/scenarios", json=body, headers=a).status_code == 200
    assert client.post(f"/api/matches/{mid}/scenarios", json=body, headers=a).status_code == 400


def test_calls_only_count_what_ifs_saved_before_the_result(client):  # noqa: F811
    h = _player(client)
    mid, day = _new()  # finishes 2-1
    save = lambda pct: client.post(  # noqa: E731
        f"/api/matches/{mid}/scenarios", json={"name": "x", "inputs": {"home_pct": pct}}, headers=h
    ).json()
    save(-40)
    save(20)  # the last blind one is the call
    assert client.get("/api/calls", headers=h).json() == {"n": 0, "waiting": 1, "rows": []}
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": day}, headers=h)
    assert not save(50)["blind"]
    c = client.get("/api/calls", headers=h).json()
    assert c["n"] == 1 and c["you"] < c["model"]  # more home goals was the right call


# ---------------------------------------------------------------- in-play

P = inplay.Profile(first_half=0.45, lead=0.95, level=1.0, trail=1.08, n=3000)


def test_kickoff_equals_pregame_and_full_time_is_certain():
    pre = score_matrix(1.6, 1.1, -0.05)
    np.testing.assert_allclose(inplay.final_matrix(1.6, 1.1, -0.05, P, 0, 0, 0), pre, atol=1e-12)
    end = inplay.final_matrix(1.6, 1.1, -0.05, P, 90, 2, 1)
    assert end[2, 1] == pytest.approx(1) and end.sum() == pytest.approx(1)


def test_a_lead_is_worth_more_as_time_runs_out():
    def win(p, minutes):
        return [outcome_probs(inplay.final_matrix(1.4, 1.3, -0.05, p, t, 1, 0))[0] for t in minutes]

    clock_only = win(inplay.Profile(first_half=0.45), range(0, 91, 10))
    assert clock_only == sorted(clock_only) and clock_only[-1] == pytest.approx(1)
    # the trailing side's push builds up until half-time, so with it the rule holds from there on
    second_half = win(P, range(45, 91, 5))
    assert second_half == sorted(second_half) and second_half[-1] == pytest.approx(1)


def test_red_card_hurts_the_short_team_and_helps_the_other():
    a = inplay.remaining_rates(1.5, 1.2, P, 30, 0, 0)
    b = inplay.remaining_rates(1.5, 1.2, P, 30, 0, 0, red_h=1)
    assert b[0] == pytest.approx(a[0] * 2 / 3) and b[1] == pytest.approx(a[1] * 5 / 4)
    n = inplay.next_goal(*b)
    assert sum(n.values()) == pytest.approx(1) and n["away"] > n["home"]


def _league(n=2400, seed=3):
    rng = np.random.default_rng(seed)
    lh, la = np.exp(rng.normal(0.35, 0.25, n)), np.exp(rng.normal(0.1, 0.25, n))
    h1, a1 = rng.poisson(lh * 0.45), rng.poisson(la * 0.45)
    boost = lambda own, opp: np.where(own < opp, 1.25, 1.0)  # noqa: E731
    h2, a2 = rng.poisson(lh * 0.55 * boost(h1, a1)), rng.poisson(la * 0.55 * boost(a1, h1))
    pr = np.array([outcome_probs(score_matrix(a, b, 0.0)) for a, b in zip(lh, la, strict=True)])
    return pd.DataFrame(
        {
            "season": np.repeat(["2017-18", "2018-19", "2019-20", "2020-21"], n // 4),
            "lh": lh, "la": la, "rho": 0.0, "hg": h1 + h2, "ag": a1 + a2, "ht_h": h1, "ht_a": a1,
            "p_home": pr[:, 0], "p_draw": pr[:, 1], "p_away": pr[:, 2],
        }
    )  # fmt: skip


def test_profile_finds_the_first_half_share_and_the_trailing_effect():
    p = inplay.fit_profile(_league(12000))
    assert p.first_half == pytest.approx(0.44, abs=0.02)
    assert p.trail == pytest.approx(1.25, abs=0.06) and p.lead == pytest.approx(1.0, abs=0.05)


def test_half_time_evaluation_only_uses_earlier_seasons():
    wf = _league()
    out, profiles = inplay.evaluate(wf, "2019-20")
    assert out["scores"]["score_and_clock"]["log_loss"] < out["scores"]["pregame_price"]["log_loss"]
    later = wf.copy()
    later.loc[later.season >= "2020-21", ["hg", "ht_h"]] = 9
    assert inplay.evaluate(later, "2019-20")[1]["2020-21"] == profiles["2020-21"]


def test_match_events_must_add_up_to_the_score():
    comp = {
        "competitors": [{"homeAway": "home", "team": {"id": "1"}}, {"homeAway": "away", "team": {"id": "2"}}],
        "details": [
            {"scoringPlay": True, "team": {"id": "1"}, "clock": {"displayValue": "45'+2'"}},
            {"redCard": True, "team": {"id": "2"}, "clock": {"displayValue": "60'"}},
            {"yellowCard": True, "team": {"id": "2"}, "clock": {"displayValue": "61'"}},
        ],
    }
    assert [(e["minute"], e["side"], e["kind"]) for e in _espn_events(comp, 1, 0)] == [
        (45, "home", "goal"),
        (60, "away", "red"),
    ]
    assert _espn_events(comp, 2, 0) is None


def test_goal_minutes_stay_hidden_until_the_matchday_is_revealed(client):  # noqa: F811
    h = _player(client)
    mid, day = _new()
    with db.session() as s:
        s.get(Match, mid).events = [
            {"minute": x, "side": y, "kind": "goal", "clock": "", "who": ""}
            for x, y in ((10, "home"), (50, "away"), (80, "home"))
        ]
        s.commit()
    assert client.get(f"/api/matches/{mid}/inplay").json()["timeline"] is None
    assert client.get(f"/api/matches/{mid}/inplay", headers=h).json()["timeline"] is None
    assert "events" not in client.get(f"/api/matches/{mid}", headers=h).json()
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": day}, headers=h)
    path = client.get(f"/api/matches/{mid}/inplay", headers=h).json()["timeline"]["path"]
    assert len(path) == 91 and path[-1]["home"] == 1 and path[9]["home"] < path[10]["home"]


def test_results_on_the_front_page_are_revealed_for_everyone_and_cannot_be_replayed(client):  # noqa: F811
    h = _player(client)
    mid, day = _new(days=-5)
    with db.session() as s:
        s.get(Match, mid).espn_id = "1"
        s.commit()
    assert [r["id"] for r in client.get("/api/matches/upcoming").json()["recent_results"]] == [mid]
    m = client.get(f"/api/matches/{mid}").json()
    assert m["score"]["home"] == 2 and not m["open"]
    assert client.get(f"/api/replay/day?day={day}").json()["revealed"]
    r = client.post("/api/bets", json=_slip(mid), headers=h)
    assert r.status_code == 400 and "front page" in r.json()["detail"]
    x = client.post(f"/api/matches/{mid}/scenarios", json={"name": "late", "inputs": {}}, headers=h)
    assert not x.json()["blind"]


def test_replay_only_offers_matches_that_were_played(client):  # noqa: F811
    _, day = _new(days=-40)
    _, ahead = _new(status="scheduled", days=3)
    days = client.get("/api/replay/matchdays?season=2025").json()
    assert [d["day"] for d in days] == [day]
    assert client.get("/api/replay/seasons").json() == [{"season": "2025", "matches": 1}]
    assert client.get(f"/api/replay/day?day={ahead}").json()["matches"] == []


# ---------------------------------------------------------------- challengers


def test_calibration_recovers_a_known_distortion():
    d = _league(40000)
    rng = np.random.default_rng(1)
    level, gap = (np.log(d.lh) + np.log(d.la)) / 2 - 0.1, 0.6 * (np.log(d.lh) - np.log(d.la)) + 0.05
    hg, ag = rng.poisson(np.exp(level + gap / 2)), rng.poisson(np.exp(level - gap / 2))
    c = fit_calibration(d.lh, d.la, hg, ag)
    assert (c.a, c.b, c.h) == pytest.approx((-0.1, 0.6, 0.05), abs=0.05)


def test_blend_trusts_the_market_when_the_market_knows_more_and_never_looks_ahead():
    d = _league(3200)
    d["id"], d["kickoff"] = range(len(d)), pd.date_range("2017-08-01", periods=len(d), freq="D")
    truth = {i: [a, b, c] for i, a, b, c in zip(d.id, d.p_home, d.p_draw, d.p_away, strict=True)}
    noisy = d.copy()
    rng = np.random.default_rng(2)
    noisy["lh"], noisy["la"] = (
        d.lh * np.exp(rng.normal(0, 0.5, len(d))),
        d.la * np.exp(rng.normal(0, 0.5, len(d))),
    )
    _, w = blend_walk_forward(noisy, truth)
    assert w["2017-18"] == 0.5 and w["2020-21"] <= 0.2
    later = noisy.copy()
    later.loc[later.season == "2020-21", "hg"] = 0
    assert blend_walk_forward(later, truth)[1]["2020-21"] == w["2020-21"]
    assert pool(2.0, 1.0, 1.0, 1.0, 0.5) == pytest.approx((2**0.5, 1.0))


# ---------------------------------------------------------------- promotion


def _seed_lab(s, n=1500):
    """mls_v1 is noisy, mls_blend is the truth, mls_cal is a coin-flip away from mls_v1."""
    rng = np.random.default_rng(5)
    t0 = datetime(2023, 3, 1)
    for i in range(n):
        lh, la = float(np.exp(rng.normal(0.35, 0.35))), float(np.exp(rng.normal(0.1, 0.35)))
        season = str(2023 + 3 * i // n)
        m = Match(
            league="MLS", season=season, kickoff=t0 + timedelta(hours=17 * i), home_id="sea", away_id="por",
            home_goals=int(rng.poisson(lh)), away_goals=int(rng.poisson(la)), status="final",
        )  # fmt: skip
        p = outcome_probs(score_matrix(lh, la, 0.0))
        m.odds.append(
            OddsQuote(
                market="1x2",
                book="pinnacle",
                timing="close",
                price_a=0.97 / p[0],
                price_b=0.97 / p[1],
                price_c=0.97 / p[2],
            )
        )
        s.add(m)
        s.flush()
        nh, na = lh * float(np.exp(rng.normal(0, 0.45))), la * float(np.exp(rng.normal(0, 0.45)))
        for key, a, b in (("mls_v1", nh, na), ("mls_blend", lh, la), ("mls_cal", nh * 1.001, na)):
            q = outcome_probs(score_matrix(a, b, 0.0))
            s.add(
                Prediction(
                    match_id=m.id, model=key, as_of=m.kickoff, lam_h=a, lam_a=b, rho=0.0, base_lam_h=a,
                    base_lam_a=b, p_home=q[0], p_draw=q[1], p_away=q[2], features={},
                )
            )  # fmt: skip
    s.commit()


def test_promotion_needs_every_gate_and_can_be_rolled_back(s):
    _seed_lab(s)
    u, other = bets.create_user(s, "ana"), bets.create_user(s, "ben")
    with pytest.raises(desk.DeskError, match="interval below zero"):
        desk.promote(s, u, "MLS", "mls_cal")
    with pytest.raises(desk.DeskError, match="unknown"):
        desk.promote(s, u, "MLS", "epl_cal")
    with pytest.raises(desk.DeskError, match="nothing to roll back"):
        desk.rollback(s, u, "MLS")
    desk.promote(s, u, "MLS", "mls_blend")
    assert desk.model_for(s, u, "MLS") == "mls_blend"
    assert desk.model_for(s, other, "MLS") == "mls_v1"  # one desk never changes another
    with pytest.raises(desk.DeskError, match="already in charge"):
        desk.promote(s, u, "MLS", "mls_blend")
    with pytest.raises(desk.DeskError, match="not promoted"):
        desk.promote(s, u, "MLS", "mls_v1")  # going back is a rollback, not a promotion
    desk.rollback(s, u, "MLS")
    st = desk.model_state(s, u, "MLS")
    assert st["model"] == "mls_v1" and not st["can_roll_back"]
    assert [h["action"] for h in st["history"]] == ["rollback", "promote"]


def test_gates_block_small_samples(s):
    _seed_lab(s, n=600)
    g = lab.gates(s, "MLS", "mls_v1", "mls_blend")
    assert not g["pass"] and not g["checks"][0]["pass"]


def test_the_model_in_charge_prices_the_desk_and_is_written_on_the_bet(s):
    _seed_lab(s)
    u = bets.create_user(s, "ana")
    m = s.scalar(select(Match).order_by(Match.id.desc()))
    leg = [{"match_id": m.id, "market": "1x2", "selection": "home"}]
    first = bets.place_bet(s, u, leg, 5, "replay")
    desk.promote(s, u, "MLS", "mls_blend")
    second = bets.place_bet(s, u, leg, 5, "replay")
    assert (first.model, second.model) == ("mls_v1", "mls_blend")
    truth = s.scalar(
        select(Prediction.p_home).where(Prediction.match_id == m.id, Prediction.model == "mls_blend")
    )
    assert second.legs[0].model_prob == pytest.approx(truth)
    assert first.odds == second.odds  # the price never depends on the model


def test_compare_slices_and_intervals(s):
    _seed_lab(s)
    r = lab.compare(s, "MLS", "mls_v1", "mls_blend", segment="favourite")
    assert sum(x["n"] for x in r["segments"]) == r["n"] == 1500
    assert r["challenger_vs_champion"]["hi"] < 0
    rel = r["models"]["mls_v1"]["reliability"]["home"]
    assert all(b["lo"] <= b["obs"] <= b["hi"] for b in rel) and sum(b["n"] for b in rel) == 1500
    one = lab.compare(s, "MLS", "mls_v1", "mls_blend", segment="season", only="2024")
    assert one["n"] == 500
    lo, hi = lab.wilson(0, 20)
    assert lo == pytest.approx(0, abs=1e-9) and 0.1 < hi < 0.2


# ---------------------------------------------------------------- staking


def _cands(edge: float, n=900, per_day=3, seed=4):
    rng = np.random.default_rng(seed)
    price = rng.uniform(1.8, 2.4, n)
    win = rng.random(n) < (1 + edge) / price
    return pd.DataFrame(
        {
            "kickoff": pd.Timestamp("2021-01-01") + pd.to_timedelta(np.arange(n) // per_day, "D"),
            "season": np.where(np.arange(n) < n // 2, "2021", "2022"),
            "price": price,
            "ev": 0.05,
            "factor": np.where(win, price, 0.0),
            "clv": np.nan,
        }
    )


RULE = dict(
    min_edge=0.03, max_edge=0.25, staking="kelly", size=0.25, cap=0.05, day_cap=0.25, stop=None, horizon=300, dd_limit=0.2
)  # fmt: skip


def test_no_stake_size_is_recommended_without_a_real_edge():
    assert staking.simulate(_cands(-0.05), **RULE)["best_fraction"] == 0
    good = staking.simulate(_cands(0.08), **RULE)
    assert good["best_fraction"] > 0 and good["outlook"]["median"] > 1
    risks = [x["risk"] for x in good["sizes"]]
    assert risks == sorted(risks)  # bigger stakes, deeper drawdowns


def test_simulation_is_repeatable_and_a_stop_limits_the_loss():
    a, b = (staking.simulate(_cands(-0.08), **RULE) for _ in range(2))
    assert a == b
    stop = staking.simulate(_cands(-0.08), **{**RULE, "size": 1.0, "stop": 0.3})
    free = staking.simulate(_cands(-0.08), **{**RULE, "size": 1.0})
    assert stop["outlook"]["drawdown_p95"] < free["outlook"]["drawdown_p95"]
    assert stop["outlook"]["stopped"] > 0.5
    assert staking.simulate(_cands(0.0, n=20), **RULE) == {"bets": 20, "enough": False}


@pytest.mark.parametrize(
    "size, bets, limit", [(0.02, 5, 0.1), (0.01, 10, 0.1), (0.05, 6, 0.3), (0.02, 25, 0.5)]
)
def test_a_fall_of_exactly_the_limit_is_not_over_it(size, bets, limit):
    lost = _cands(0.0).assign(
        factor=0.0, kickoff=lambda b: pd.date_range("2021-01-01", periods=len(b), tz="UTC")
    )
    rule = {**RULE, "staking": "flat", "size": size, "horizon": bets}
    assert staking.simulate(lost, **{**rule, "dd_limit": limit})["outlook"]["over_limit"] == 0
    assert staking.simulate(lost, **{**rule, "dd_limit": limit - 0.001})["outlook"]["over_limit"] == 1
    assert staking.simulate(lost, **{**rule, "stop": limit})["outlook"]["stopped"] == 1


def test_stakes_on_one_day_are_scaled_to_the_daily_cap():
    b = pd.DataFrame({"day": [0, 0, 1], "factor": [0.0, 0.0, 2.0]})
    r = staking.day_returns(b, np.array([0.1, 0.1, 0.05]), day_cap=0.1)
    assert r == pytest.approx([-0.1, 0.05])


# ---------------------------------------------------------------- limits


def test_limits_tighten_now_and_loosen_a_day_later(s):
    u = bets.create_user(s, "ana")
    m = _match(s)
    leg = [{"match_id": m.id, "market": "1x2", "selection": "home"}]
    desk.set_limits(s, u, 60, 10)
    with pytest.raises(bets.BetError, match="stake limit is 10"):
        bets.place_bet(s, u, leg, 11, "replay")
    desk.set_limits(s, u, 40, 50)  # one down, one up
    row = desk.limits(s, u)
    assert (row.daily_loss, row.max_stake) == (40, 10) and row.pending["max_stake"] == 50
    row.pending_at = utcnow() - timedelta(seconds=1)
    s.commit()
    assert desk.limits(s, u).max_stake == 50 and s.get(PlayerLimits, u.id).pending is None
    with pytest.raises(bets.BetError, match="daily loss limit of 40"):
        bets.place_bet(s, u, leg, 45, "replay")
    with pytest.raises(desk.DeskError):
        desk.set_limits(s, u, 9999, 50)


def test_a_break_stops_betting_and_cannot_be_shortened(s):
    u = bets.create_user(s, "ana")
    m = _match(s)
    long = desk.take_break(s, u, 7).break_until
    assert desk.take_break(s, u, 1).break_until == long
    with pytest.raises(bets.BetError, match="on a break"):
        bets.place_bet(s, u, [{"match_id": m.id, "market": "1x2", "selection": "home"}], 5, "replay")


# ---------------------------------------------------------------- closing-line value


def test_epl_replay_is_priced_at_the_open_and_scored_against_the_close(s):
    m = _match(s, league="EPL", days=-40)
    m.odds.append(OddsQuote(market="1x2", book="avg", timing="open", price_a=2.40, price_b=3.3, price_c=3.1))
    m.odds.append(
        OddsQuote(market="1x2", book="pinnacle", timing="close", price_a=2.0, price_b=3.6, price_c=4.0)
    )
    p = s.scalar(select(Prediction).where(Prediction.match_id == m.id))
    p.model = "epl_v1"
    s.commit()
    u = bets.create_user(s, "ana")
    b = bets.place_bet(s, u, [{"match_id": m.id, "market": "1x2", "selection": "home"}], 10, "replay")
    assert b.odds == 2.40
    assert match_card(s, m, "replay", reveal=False)["moved"] is None
    bets.replay_kickoff(s, u, "EPL", bets.local_day(m))
    moved = match_card(s, m, "replay", reveal=True)["moved"]
    assert moved["home"] == pytest.approx(0.087, abs=0.005) and sum(moved.values()) == pytest.approx(0)
    fair = bets.closing_prob(m, "1x2", "home", None)
    assert b.legs[0].clv == pytest.approx(2.40 * fair - 1) and b.legs[0].clv > 0.1
    assert bets.user_stats(s, u)["replay"]["clv"]["beat"] == 1


def test_a_bet_taken_at_the_close_has_no_closing_line_value(client):  # noqa: F811
    h = _player(client)
    mid, day = _new()
    client.post("/api/bets", json=_slip(mid), headers=h)
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": day}, headers=h)
    assert client.get("/api/bets", headers=h).json()[0]["clv"] is None


def test_lineups_and_context_reach_an_upcoming_match(s):
    """Live model with a fitted context booster: rest and absences both change the price."""
    from oddsforge.model.context import FEATURES
    from oddsforge.model.engine import ContextModel

    rng = np.random.default_rng(0)
    X = rng.uniform(0, 14, (3000, len(FEATURES)))
    y = rng.poisson(1.3 * np.exp(0.05 * (X[:, FEATURES.index("rest_own")] - 7)))
    cm = ContextModel().fit(X, np.full(3000, 1.3), y)
    m = _match(s, status="scheduled", days=3)
    for i, (pos, xg) in enumerate((("ST", 14.0), ("ST", 2.0), *(("CM", 1.0),) * 12)):
        s.add(
            PlayerSeason(
                player_id=f"p{i}",
                name=f"P{i}",
                team_id="sea",
                season="2026",
                position=pos,
                minutes=2000 if i else 2600,
                xg=xg,
                xa=1.0,
            )
        )
    ratings = {
        "mu": 0.2,
        "home": 0.25,
        "attack": {"sea": 0.1, "por": 0.0},
        "defence": {"sea": 0.0, "por": 0.0},
    }
    s.add(
        KV(
            key="live_model:MLS",
            value={
                "as_of": utcnow().isoformat(),
                "rho": -0.05,
                "ratings": ratings,
                "context_model": cm.booster.model_to_string(),
            },
        )
    )
    s.commit()
    short, long = (_run(s, m, "live", rest_home=r)["model"]["lam_h"] for r in (2, 14))
    assert short < long * 0.8
    out = _run(s, m, "live", absent=["p0"])
    assert out["model"]["lam_h"] < out["base"]["home"] and out["model"]["lineup"]["absent"] == ["P0"]
    assert _run(s, m, "live")["model"]["lam_h"] == pytest.approx(out["base"]["home"])


def test_bet_table_keeps_old_rows_readable(s):
    u = bets.create_user(s, "ana")
    m = _match(s)
    b = bets.place_bet(s, u, [{"match_id": m.id, "market": "1x2", "selection": "home"}], 5, "replay")
    b.model = None  # a bet from before models were recorded
    s.commit()
    assert bets.bet_json(s.scalar(select(Bet)))["model"] is None
