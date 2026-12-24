"""Regression tests for problems found in the security and reliability review."""

import json
import threading
from datetime import timedelta

import httpx
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text
from test_betting import _match

from oddsforge import api, clock, db, guard
from oddsforge.betting import service as bets
from oddsforge.config import settings
from oddsforge.db import KV, Bet, User, hash_token, utcnow
from oddsforge.etl import sources


@pytest.fixture()
def client(tmp_path):
    db.reset_engine(f"sqlite:///{tmp_path / 'api.db'}")
    guard.limiter.reset()
    return TestClient(api.app, raise_server_exceptions=False)


@pytest.fixture()
def tune(monkeypatch):
    """Change a value on the frozen settings object for one test."""

    def set_(name, value):
        old = getattr(settings, name)
        object.__setattr__(settings, name, value)
        monkeypatch.callbacks.append((name, old))

    monkeypatch.callbacks = []
    yield set_
    for name, old in monkeypatch.callbacks:
        object.__setattr__(settings, name, old)


def _player(client, name="ana"):
    r = client.post("/api/players", json={"name": name})
    assert r.status_code == 200, r.text
    return {"X-Player-Token": r.json()["token"]}


def _new(**kw):
    with db.session() as s:
        m = _match(s, **kw)
        return m.id, bets.local_day(m)


def _slip(mid, stake=10, mode="replay", sel="home", **leg):
    return {
        "legs": [{"match_id": mid, "market": "1x2", "selection": sel, **leg}],
        "stake": stake,
        "mode": mode,
    }


# ---------------------------------------------------------------- accounts


def test_token_is_stored_hashed_and_old_databases_are_upgraded(client, tmp_path):
    h = _player(client)
    with db.session() as s:
        stored = s.scalar(select(User.token))
        assert stored == hash_token(h["X-Player-Token"]) != h["X-Player-Token"]
        s.execute(text("UPDATE users SET token = 'plain-old-token'"))
        s.commit()
    db.reset_engine(f"sqlite:///{tmp_path / 'api.db'}")
    assert client.get("/api/me", headers={"X-Player-Token": "plain-old-token"}).status_code == 200
    with db.session() as s:
        assert s.scalar(select(User.token)) == hash_token("plain-old-token")


def test_a_database_without_the_new_columns_is_upgraded(tmp_path):
    url = f"sqlite:///{tmp_path / 'old.db'}"
    db.reset_engine(url)
    with db.session() as s:
        s.execute(text("ALTER TABLE matches DROP COLUMN asa_id"))
        s.commit()
    db.reset_engine(url)
    with db.session() as s:
        _match(s)
        assert s.execute(text("SELECT asa_id FROM matches")).one() == (None,)


def test_private_endpoints_need_a_valid_token(client):
    for method, path in (("GET", "/api/me"), ("GET", "/api/bets"), ("POST", "/api/bets")):
        r = client.request(method, path, headers={"X-Player-Token": "nope"}, json=_slip(1))
        assert r.status_code == 401, path


def test_a_player_only_sees_their_own_bets(client):
    a, b = _player(client, "ana"), _player(client, "ben")
    mid, _ = _new()
    assert client.post("/api/bets", json=_slip(mid), headers=a).status_code == 200
    assert len(client.get("/api/bets", headers=a).json()) == 1
    assert client.get("/api/bets", headers=b).json() == []


def test_lookalike_names_with_invisible_characters_collide(client):
    _player(client, "ana")
    assert client.post("/api/players", json={"name": "a\u200bna"}).status_code == 400
    assert client.post("/api/players", json={"name": "\u200b\u200b\u200b"}).status_code == 400


# ---------------------------------------------------------------- bets under load


def test_parallel_bets_cannot_overspend_or_pass_the_loss_limit(client):
    h = _player(client)
    mids = [_new(days=-60 + i)[0] for i in range(12)]
    out = []

    def go(mid):
        out.append(client.post("/api/bets", json=_slip(mid, stake=35), headers=h).status_code)

    ts = [threading.Thread(target=go, args=(m,)) for m in mids]
    [t.start() for t in ts]
    [t.join() for t in ts]
    n = out.count(200)
    assert set(out) <= {200, 400} and n == 7  # 7 x 35 = 245, the next one would pass 250
    assert client.get("/api/me", headers=h).json()["bankroll"] == pytest.approx(1000 - 35 * n)


def test_a_repeated_request_places_one_bet(client):
    h = _player(client)
    mid, _ = _new()
    key = {**h, "Idempotency-Key": "slip-0001"}
    first = client.post("/api/bets", json=_slip(mid), headers=key)
    again = client.post("/api/bets", json=_slip(mid), headers=key)
    assert first.json()["bet"]["id"] == again.json()["bet"]["id"]
    assert client.get("/api/me", headers=h).json()["bankroll"] == 990
    other = client.post("/api/bets", json=_slip(mid, stake=11), headers=key)
    assert other.status_code == 409


def test_a_bet_is_paid_once_when_two_settlers_run(client):
    h = _player(client)
    mid, _ = _new(status="scheduled", days=2)
    assert client.post("/api/bets", json=_slip(mid, mode="live"), headers=h).status_code == 200
    with db.session() as s:
        m = s.get(db.Match, mid)
        m.status, m.home_goals, m.away_goals = "final", 2, 0
        s.commit()
    done = []

    def run():
        with db.session() as s:
            done.append(bets.settle_live(s))

    ts = [threading.Thread(target=run) for _ in range(6)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert sum(done) == 1
    assert client.get("/api/me", headers=h).json()["bankroll"] == pytest.approx(990 + 22)


def test_a_worse_price_is_refused_and_a_better_one_accepted(client):
    h = _player(client)
    mid, _ = _new()  # server price 2.10
    r = client.post("/api/bets", json=_slip(mid, expected_price=2.4), headers=h)
    assert r.status_code == 409 and "2.40 to 2.10" in r.json()["detail"]
    r = client.post("/api/bets", json=_slip(mid, expected_price=2.0), headers=h)
    assert r.status_code == 200 and r.json()["bet"]["odds"] == 2.10


def test_a_stale_live_price_cannot_be_bet(client):
    h = _player(client)
    mid, _ = _new(status="scheduled", days=2)
    with db.session() as s:
        for q in s.get(db.Match, mid).odds:
            if q.captured_at:
                q.captured_at -= timedelta(hours=9)
        s.commit()
    r = client.post("/api/bets", json=_slip(mid, mode="live"), headers=h)
    assert r.status_code == 409 and "hours old" in r.json()["detail"]


def test_postponed_match_refunds_the_stake(client):
    h = _player(client)
    mid, _ = _new(status="scheduled", days=2)
    client.post("/api/bets", json=_slip(mid, mode="live"), headers=h)
    with db.session() as s:
        s.get(db.Match, mid).status = "void"
        s.commit()
        assert bets.settle_live(s) == 1
        assert s.scalar(select(Bet.status)) == "void"
    assert client.get("/api/me", headers=h).json()["bankroll"] == 1000


def test_a_result_seen_as_form_cannot_be_bet(client):
    h = _player(client)
    early, _ = _new(days=-30)
    late, _ = _new(days=-20)
    page = client.get(f"/api/matches/{late}", headers=h).json()
    assert page["form"]["home"][0]["gf"] == 2 and page["score"] is None
    r = client.post("/api/bets", json=_slip(early), headers=h)
    assert r.status_code == 400 and "already seen" in r.json()["detail"]
    assert client.post("/api/bets", json=_slip(late), headers=h).status_code == 200


def test_replay_winnings_do_not_show_on_the_live_table(client):
    h = _player(client)
    mid, day = _new()
    client.post("/api/bets", json=_slip(mid, stake=50), headers=h)
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": day}, headers=h)
    live, _ = _new(status="scheduled", days=2)
    client.post("/api/bets", json=_slip(live, mode="live", sel="away"), headers=h)
    with db.session() as s:
        m = s.get(db.Match, live)
        m.status, m.home_goals, m.away_goals = "final", 1, 0
        s.commit()
        bets.settle_live(s)
    row = client.get("/api/leaderboard?mode=live").json()[0]
    assert row["bankroll"] == 990


# ---------------------------------------------------------------- input and access


@pytest.mark.parametrize(
    "method,path,body,status",
    [
        ("GET", "/api/replay/day?day=yesterday", None, 422),
        ("GET", "/api/replay/day?day=0001-01-01", None, 404),
        ("GET", "/api/replay/seasons?league=XX", None, 422),
        ("GET", "/api/leaderboard?mode=XX", None, 422),
        ("POST", "/api/replay/kickoff", {"league": "MLS", "day": "x"}, 400),
        ("POST", "/api/replay/kickoff", {"league": "MLS", "day": "1999-01-01"}, 400),
        ("POST", "/api/bets", {"legs": [], "stake": 1, "mode": "live"}, 422),
        ("POST", "/api/bets", _slip(1, stake=-5), 422),
        ("POST", "/api/bets", {**_slip(1), "odds": 99}, 422),
        ("POST", "/api/matches/1/analysis", {"absent": ["x"] * 100}, 422),
        ("POST", "/api/settle", None, 404),
    ],
)
def test_bad_input_is_a_client_error(client, method, path, body, status):
    r = client.request(method, path, json=body, headers=_player(client))
    assert r.status_code == status, r.text


def test_kickoff_rejects_unknown_days_instead_of_storing_them(client):
    h = _player(client)
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": "2024-02-30"}, headers=h)
    client.post("/api/replay/kickoff", json={"league": "MLS", "day": "2024-02-28"}, headers=h)
    with db.session() as s:
        assert s.scalars(select(KV.key).where(KV.key.like("revealed:%"))).all() == []


def test_settle_needs_the_admin_token(client, tune):
    tune("admin_token", "s3cret-admin")
    assert client.post("/api/settle").status_code == 403
    assert client.post("/api/settle", headers={"X-Admin-Token": "wrong"}).status_code == 403
    assert client.post("/api/settle", headers={"X-Admin-Token": "s3cret-admin"}).json() == {"settled": 0}


def test_large_bodies_are_refused_declared_or_streamed(client):
    big = b"x" * (guard.MAX_BODY + 1)
    assert client.post("/api/players", content=big).status_code == 413
    assert client.post("/api/players", content=iter([big[:40_000], big[:40_000]])).status_code == 413


def test_analysis_and_signup_are_rate_limited(client):
    codes = [client.post("/api/players", json={"name": f"p{i:02d}"}).status_code for i in range(12)]
    assert codes.count(200) == 10 and codes[-1] == 429
    codes = [client.post("/api/matches/1/analysis", json={}).status_code for _ in range(12)]
    assert codes.count(429) == 2


def test_rate_limiter_refills_and_stays_bounded():
    lim = guard.RateLimiter(max_keys=3)
    assert [lim.take(("a",), 2, 10, now=0) > 0 for _ in range(3)] == [False, False, True]
    assert lim.take(("a",), 2, 10, now=5) == 0
    for i in range(20):
        lim.take((i,), 2, 10, now=6)
    assert len(lim._b) == 3


def test_headers_and_hidden_internals(client, monkeypatch):
    r = client.get("/api/live")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]

    def boom(*a):
        raise RuntimeError("secret path /srv/db")

    monkeypatch.setattr(api, "ratings_table", boom)
    r = client.get("/api/ratings")
    assert r.status_code == 500 and "secret" not in r.text


def test_ready_is_not_live(client):
    assert client.get("/api/live").status_code == 200
    assert client.get("/api/ready").status_code == 503


# ---------------------------------------------------------------- data refresh


def _transport(fn):
    return httpx.Client(transport=httpx.MockTransport(fn))


def _espn(day, id_):
    return {"id": id_, "date": f"{day}T23:00Z"}


def test_failed_refresh_keeps_the_previous_snapshot(tmp_path, tune):
    tune("data_dir", tmp_path)
    path = tmp_path / "raw" / "espn" / "scoreboard.json"
    today = utcnow().date().isoformat()
    sources._write(path, json.dumps({"captured_at": "x", "events": [_espn(today, "old")]}).encode())
    with _transport(lambda r: httpx.Response(503)) as c, pytest.raises(RuntimeError):
        sources.fetch_espn(c, 1, 1)
    assert json.loads(path.read_text())["events"][0]["id"] == "old"

    tag = sources.date.today().strftime("%Y%m%d")

    def one_day_down(r):
        if r.url.params["dates"] == tag:
            return httpx.Response(500)
        return httpx.Response(200, json={"events": [_espn("2030-01-01", "new")]})

    with _transport(one_day_down) as c:
        sources.fetch_espn(c, 1, 1)
    assert {e["id"] for e in json.loads(path.read_text())["events"]} == {"old", "new"}
    assert [p.name for p in path.parent.iterdir()] == ["scoreboard.json"]


def test_api_key_never_reaches_the_log(tmp_path, tune, caplog, monkeypatch):
    tune("data_dir", tmp_path)
    tune("odds_api_key", "k3y-v4lue")

    def handler(r):
        return httpx.Response(401) if "odds-api" in r.url.host else httpx.Response(200, json={"events": []})

    db.reset_engine(f"sqlite:///{tmp_path / 'x.db'}")
    monkeypatch.setattr(sources, "_client", lambda: _transport(handler))
    assert sources.refresh() == 0  # the paid source failing does not stop the refresh
    assert "The Odds API failed" in caplog.text and "k3y-v4lue" not in caplog.text


def test_snapshot_clock_only_moves_desk_time(tmp_path, tune):
    db.reset_engine(f"sqlite:///{tmp_path / 'c.db'}")
    with db.session() as s:
        s.add(KV(key="snapshot", value={"captured_at": "2026-11-10T17:00:00"}))
        s.commit()
        tune("clock", "snapshot")
        assert clock.desk_now(s).isoformat() == "2026-11-10T17:00:00"
        m = _match(s, status="scheduled")  # before the real time, after the captured time
        m.kickoff = clock.desk_now(s) + timedelta(days=1)
        s.commit()
        assert api.match_card(s, m, "live", False)["open"]
        tune("clock", "real")
        assert not api.match_card(s, m, "live", False)["open"] or m.kickoff > utcnow()
        assert abs(clock.desk_now(s) - utcnow()) < timedelta(seconds=5)
