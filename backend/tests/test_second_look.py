"""Regression tests from the second review: results that leak, bets that hang, times that are off."""

import json
from datetime import datetime, timedelta

import pytest
from sqlalchemy import select
from test_betting import _match, s  # noqa: F401
from test_security import _new, _player, _slip, client, tune  # noqa: F401

from oddsforge import api, service
from oddsforge.betting import service as bets
from oddsforge.db import Bet, Match, OddsQuote, utcnow
from oddsforge.etl import load
from oddsforge.markets.derive import market_ladder
from oddsforge.model.dixon_coles import score_matrix

# ---------------------------------------------------------------- results a player has seen


def test_form_on_an_upcoming_match_counts_as_seen(client):  # noqa: F811
    h = _player(client)
    past, _ = _new(days=-40)
    ahead, _ = _new(status="scheduled", days=2)
    assert client.get(f"/api/matches/{ahead}", headers=h).json()["form"]["home"][0]["gf"] == 2
    r = client.post("/api/bets", json=_slip(past), headers=h)
    assert r.status_code == 400 and "already seen" in r.json()["detail"]
    x = client.post(f"/api/matches/{past}/scenarios", json={"name": "late", "inputs": {}}, headers=h)
    assert not x.json()["blind"]


def test_form_on_a_revealed_replay_match_counts_as_seen(client):  # noqa: F811
    h = _player(client)
    early, _ = _new(days=-60)
    late, day = _new(days=-40)
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": day}, headers=h)
    assert client.get(f"/api/matches/{late}", headers=h).json()["form"]["home"]
    assert client.post("/api/bets", json=_slip(early), headers=h).status_code == 400


def test_form_and_head_to_head_carry_the_local_matchday(s):  # noqa: F811
    evening = _match(s, days=-40)
    evening.kickoff = datetime(2025, 10, 19, 0, 30)  # 18 October, 20:30 in New York
    later = _match(s, days=-20)
    s.commit()
    assert bets.local_day(evening) == "2025-10-18"
    assert service.form(s, "sea", later.kickoff)[0]["date"] == "2025-10-18"
    assert service.h2h(s, later)[0]["date"] == "2025-10-18"


# ---------------------------------------------------------------- the ESPN feed


def _espn(tmp_path, tune, events):  # noqa: F811
    folder = tmp_path / "raw" / "espn"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "scoreboard.json").write_text(
        json.dumps({"captured_at": utcnow().isoformat(), "events": events})
    )
    tune("data_dir", tmp_path)


def _event(ko, state="pre", score=(0, 0), details=(), name="STATUS_SCHEDULED", period=0):
    side = lambda where, team, tid, n: {  # noqa: E731
        "homeAway": where,
        "score": str(n),
        "team": {"id": tid, "displayName": team},
    }
    return {
        "id": "777",
        "date": ko.strftime("%Y-%m-%dT%H:%MZ"),
        "status": {"period": period, "type": {"state": state, "completed": state == "post", "name": name}},
        "competitions": [
            {
                "competitors": [
                    side("home", "Seattle Sounders FC", "1", score[0]),
                    side("away", "Portland Timbers", "2", score[1]),
                ],
                "details": [
                    {"scoringPlay": True, "team": {"id": t}, "clock": {"displayValue": c}, **x}
                    for t, c, x in details
                ],
            }
        ],
    }


def test_a_rescheduled_match_stays_one_match_and_its_bets_settle(s, tmp_path, tune):  # noqa: F811
    first = (utcnow() + timedelta(days=2)).replace(second=0, microsecond=0)
    moved = first + timedelta(days=9)
    _espn(tmp_path, tune, [_event(first)])
    load.load_espn(s)
    s.commit()
    m = s.scalar(select(Match))
    m.odds.append(
        OddsQuote(
            market="1x2",
            book="bet365",
            timing="snapshot",
            captured_at=utcnow(),
            price_a=2.0,
            price_b=3.4,
            price_c=3.9,
        )
    )
    s.commit()
    u = bets.create_user(s, "ana")
    bets.place_bet(s, u, [{"match_id": m.id, "market": "1x2", "selection": "home"}], 10, "live")
    _espn(tmp_path, tune, [_event(moved)])
    load.load_espn(s)
    s.commit()
    assert [x.kickoff for x in s.scalars(select(Match))] == [moved]
    _espn(tmp_path, tune, [_event(moved, "post", (1, 0), [("1", "12'", {})], "STATUS_FULL_TIME", 2)])
    load.load_espn(s)
    s.commit()
    assert bets.settle_live(s) == 1 and u.bankroll == 1010


def test_bets_settle_on_ninety_minutes_when_a_match_goes_to_extra_time(s, tmp_path, tune):  # noqa: F811
    ko = (utcnow() - timedelta(days=1)).replace(second=0, microsecond=0)
    goals = [("1", "30'", {}), ("2", "90'+4'", {}), ("1", "105'", {}), ("1", "120'", {"shootout": True})]
    _espn(tmp_path, tune, [_event(ko, "post", (2, 1), goals, "STATUS_FINAL_AET", 4)])
    load.load_espn(s)
    s.commit()
    m = s.scalar(select(Match))
    assert (m.home_goals, m.away_goals) == (1, 1)
    assert [e["minute"] for e in m.events] == [30, 90]


def test_an_extra_time_result_without_goal_minutes_waits(s, tmp_path, tune):  # noqa: F811
    ko = (utcnow() - timedelta(days=1)).replace(second=0, microsecond=0)
    _espn(tmp_path, tune, [_event(ko, "post", (2, 1), [], "STATUS_FINAL_AET", 4)])
    load.load_espn(s)
    s.commit()
    assert s.scalar(select(Match)).status == "live"  # nothing is paid on a score nobody can split


# ---------------------------------------------------------------- prices


def _snap(m, book, home, hours_old=0.0, **x):
    m.odds.append(
        OddsQuote(
            market="1x2",
            book=book,
            timing="snapshot",
            captured_at=utcnow() - timedelta(hours=hours_old),
            price_a=home,
            price_b=3.3,
            price_c=3.5,
            **x,
        )
    )


def test_a_book_that_stopped_quoting_does_not_block_the_selection(s):  # noqa: F811
    m = _match(s, status="scheduled", days=2)
    _snap(m, "gone", 2.60, hours_old=20)
    s.commit()
    u = bets.create_user(s, "ana")
    b = bets.place_bet(s, u, [{"match_id": m.id, "market": "1x2", "selection": "home"}], 10, "live")
    assert b.odds == 2.20


def test_prices_taken_after_kickoff_do_not_replace_the_closing_price(s, tmp_path, tune):  # noqa: F811
    m = _match(s, status="scheduled", days=0)
    m.kickoff = (utcnow() - timedelta(minutes=30)).replace(second=0, microsecond=0)
    for q in m.odds:
        if q.captured_at:
            q.captured_at = m.kickoff - timedelta(hours=1)
    s.commit()
    folder = tmp_path / "raw" / "odds_api"
    folder.mkdir(parents=True)
    names = ("Seattle Sounders FC", "Portland Timbers")
    prices = [(names[0], 9.0), ("Draw", 5.0), (names[1], 1.2)]
    event = {
        "home_team": names[0],
        "away_team": names[1],
        "commence_time": m.kickoff.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "bookmakers": [
            {
                "key": "bet365",
                "markets": [{"key": "h2h", "outcomes": [{"name": n, "price": p} for n, p in prices]}],
            }
        ],
    }
    (folder / "mls_odds.json").write_text(
        json.dumps({"captured_at": utcnow().isoformat(), "events": [event]})
    )
    tune("data_dir", tmp_path)
    before = service.closing_prob(m, "1x2", "home", None)
    load.load_odds_api(s)
    s.commit()
    s.expire_all()
    assert before and service.closing_prob(m, "1x2", "home", None) == pytest.approx(before)


def test_likely_scores_exist_after_a_six_goal_start():
    m = score_matrix(0.4, 0.4, 0.0)
    big = m.__class__((m.shape[0] + 6, m.shape[1] + 6))
    big[:] = 0
    big[6 : 6 + m.shape[0], : m.shape[1]] = m
    top = market_ladder(big)["top_scores"]
    assert top[0]["score"] == "6-0" and top[0]["prob"] > 0.3


# ---------------------------------------------------------------- times


def test_premier_league_kickoffs_are_utc():
    assert load._uk_to_utc(datetime(2024, 8, 17, 15, 0)) == datetime(2024, 8, 17, 14, 0)  # summer time
    assert load._uk_to_utc(datetime(2024, 12, 26, 15, 0)) == datetime(2024, 12, 26, 15, 0)


def test_a_match_without_a_known_kickoff_time_says_so(s):  # noqa: F811
    m = _match(s, league="EPL")
    m.kickoff = datetime(2016, 8, 13)  # the source has no times before 2019-20
    s.commit()
    assert api.match_card(s, m, "replay", False)["time_known"] is False
    m.kickoff = datetime(2024, 8, 17, 14, 0)
    assert api.match_card(s, m, "replay", False)["time_known"] is True


# ---------------------------------------------------------------- names and limits


def test_names_collide_in_every_alphabet(s):  # noqa: F811
    bets.create_user(s, "Žana")
    with pytest.raises(bets.BetError, match="taken"):
        bets.create_user(s, "žana")


@pytest.mark.parametrize("name", ["हिन्दी", "สมชาย ใจดี", "Đorđe", "山田 太郎"])
def test_names_keep_their_vowel_signs(name):
    assert bets.clean_name(name) == __import__("unicodedata").normalize("NFKC", name)


def test_the_last_credit_of_the_loss_limit_can_be_staked(s):  # noqa: F811
    from oddsforge import desk

    u = bets.create_user(s, "ana")
    u.bankroll = 10_000
    desk.set_limits(s, u, 0.3, 100)
    for stake in (0.1, 0.1, 0.1):  # 0.1 + 0.1 + 0.1 is a hair over 0.3 for a computer
        m = _match(s, days=-30 - len(s.scalars(select(Bet)).all()))
        bets.place_bet(s, u, [{"match_id": m.id, "market": "1x2", "selection": "home"}], stake, "replay")


def test_invisible_letters_are_not_a_name():
    assert bets.clean_name("\u3164\u3164\u115f") == "" and bets.clean_name("a\u034fna\ufe0f") == "ana"
