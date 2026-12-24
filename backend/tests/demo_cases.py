"""Record what the API answers, for web/demo/parity.test.ts to compare the browser port with.

Run after `oddsforge all`: python tests/demo_cases.py cases.json
"""

import json
import random
import sys
import tempfile
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import select, text

from oddsforge import api, db, scenario
from oddsforge.db import Match
from oddsforge.guard import limiter
from oddsforge.registry import for_league

SEGMENTS = {
    "MLS": ("season", "favourite", "month", "stage", "travel"),
    "EPL": ("season", "favourite", "month"),
}
rnd = random.Random(20261110)


def private_copy(folder: str) -> None:
    """The recorded session creates a player, so it runs on a copy of the database."""
    copy = Path(folder) / "copy.db"
    with db.engine().connect() as c:
        c.execute(text("VACUUM INTO :p"), {"p": str(copy)})
    db.reset_engine(f"sqlite:///{copy}")


def what_if(players: list[str]) -> dict:
    out = {}
    if rnd.random() < 0.4:
        out |= {"rest_home": rnd.randint(2, 14), "rest_away": rnd.choice([None, rnd.randint(2, 14)])}
    for key, value in (
        ("neutral", True),
        ("altitude_m", rnd.choice([0, 900, 1600, 2300, 3000])),
        ("turf", rnd.random() < 0.5),
        ("knockout", rnd.random() < 0.5),
        ("goals_pct", rnd.randint(-40, 40)),
        ("home_pct", rnd.randint(-50, 50)),
        ("away_pct", rnd.randint(-50, 50)),
        ("market_weight", rnd.choice([0.25, 0.5, 1])),
    ):
        if rnd.random() < 0.3:
            out[key] = value
    if players and rnd.random() < 0.6:
        out["absent"] = rnd.sample(players, rnd.randint(1, 5))
    return out


class Recorder:
    def __init__(self) -> None:
        self.client = TestClient(api.app)
        self.cases: list[dict] = []
        self.token: str | None = None

    def ask(self, method: str, path: str, body: dict | None = None, key: str | None = None):
        limiter.reset()
        headers = {"X-Player-Token": self.token} if self.token else {}
        if key:
            headers["Idempotency-Key"] = key
        r = self.client.request(method, path, json=body, headers=headers)
        out = r.json() if r.content else None
        self.cases.append(
            {"method": method, "path": path, "body": body, "key": key, "status": r.status_code, "out": out}
        )
        return out

    def get(self, path: str):
        return self.ask("GET", path)

    def direct(self, kind: str, m: Match, model: str, args: dict, out: dict) -> None:
        self.cases.append({"kind": kind, "id": m.id, "model": model, "args": args, "out": out})


def reads(r: Recorder, s) -> None:
    live = r.get("/api/matches/upcoming")
    for path in ("/api/ratings", "/api/backtest", "/api/leaderboard?mode=live"):
        r.get(path)
    ids = [m["id"] for m in live["upcoming"] + live["recent_results"]]
    for league in ("MLS", "EPL"):
        for x in r.get(f"/api/replay/seasons?league={league}"):
            days = r.get(f"/api/replay/matchdays?league={league}&season={x['season']}")
            for d in rnd.sample(days, 2):
                day = r.get(f"/api/replay/day?league={league}&day={d['day']}")
                ids.append(rnd.choice(day["matches"])["id"])
    ids += [1, 6328]  # seasons before the first prediction
    for i in ids:
        r.get(f"/api/matches/{i}")
    for i in rnd.sample(ids[:-2], 25):
        r.ask("POST", f"/api/matches/{i}/analysis", {"absent": []})
        q = f"minute={rnd.randint(0, 90)}&home={rnd.randint(0, 4)}&away={rnd.randint(0, 4)}"
        r.get(f"/api/matches/{i}/inplay?{q}&red_home={rnd.randint(0, 1)}&red_away={rnd.randint(0, 2)}")
    first = live["upcoming"][0]["id"]
    out = [p["player_id"] for p in r.get(f"/api/matches/{first}")["lineup_options"]["home"][:3]]
    r.get(f"/api/matches/{first}?absent={','.join(out)}")
    r.ask("POST", f"/api/matches/{first}/analysis", {"absent": out})
    for path in (
        f"/api/matches/{first}/inplay?minute=91",
        "/api/matches/999999",
        "/api/me",
        "/api/lab/EPL?segment=travel",
    ):
        r.get(path)


def what_ifs(r: Recorder, s, n: int = 260) -> None:
    """Every model, live and past, with random changes."""
    live = list(s.scalars(select(Match).where(Match.status != "final").order_by(Match.id)))
    past = list(
        s.scalars(select(Match).where(Match.status == "final", Match.season >= "2014").order_by(Match.id))
    )
    for k in range(n):
        m = rnd.choice(live) if k % 3 == 0 else rnd.choice(past)
        model = rnd.choice(for_league(m.league)).key
        mode = api._mode_for(m)
        players = (
            [p["player_id"] for t in (m.home_id, m.away_id) for p in api.lineup_options(t)]
            if mode == "live"
            else []
        )
        x = what_if(players)
        out = scenario.run(s, m, mode, model, scenario.Inputs(**x))
        if out:
            r.direct("scenario", m, model, x, out)


def lab_and_staking(r: Recorder) -> None:
    for league in ("MLS", "EPL"):
        keys = [m.key for m in for_league(league)]
        for challenger in keys[1:]:
            r.get(f"/api/lab/{league}/gates?challenger={challenger}")
            for seg in SEGMENTS[league]:
                out = r.get(f"/api/lab/{league}?champion={keys[0]}&challenger={challenger}&segment={seg}")
                name = rnd.choice(out["segments"])["key"]
                span = "&season_from=2017&season_to=2022" if league == "MLS" else "&season_from=2017-18"
                r.ask("GET", f"/api/lab/{league}?challenger={challenger}&segment={seg}{span}&only={name}")
    r.ask("POST", "/api/staking", {})
    for _ in range(45):
        league = rnd.choice(["MLS", "EPL"])
        rule = {
            "league": league,
            "model": rnd.choice(for_league(league)).key,
            "market": "1x2" if league == "MLS" else rnd.choice(["1x2", "ah", "ou"]),
            "price": rnd.choice(["pinnacle", "avg", "best"]),
            "min_edge": rnd.choice([0, 0.02, 0.03, 0.06]),
            "max_edge": rnd.choice([0.15, 0.25, 1]),
            "staking": rnd.choice(["kelly", "kelly", "flat"]),
            "day_cap": rnd.choice([0.1, 0.25, 1]),
            "stop": rnd.choice([None, 0.3, 0.5]),
            "horizon": rnd.choice([100, 300, 1000]),
            "dd_limit": rnd.choice([0.1, 0.2, 0.5]),
        }
        rule["size"] = 0.02 if rule["staking"] == "flat" else rnd.choice([0.1, 0.25, 1])
        r.ask("POST", "/api/staking", rule)


def session(r: Recorder) -> None:
    """One player from sign-up to settled bets, with the refusals on the way."""
    r.token = r.ask("POST", "/api/players", {"name": "  Žofia\u200b   हिन्दी \u3164"})["token"]
    live = r.get("/api/matches/upcoming")["upcoming"]

    def leg(m: dict, market="1x2", selection="home", line=None, **x) -> dict:
        return {"match_id": m["id"], "market": market, "selection": selection, "line": line, **x}

    def bet(legs: list[dict], stake: float, mode: str, key: str | None = None):
        r.ask("POST", "/api/bets", {"legs": legs, "stake": stake, "mode": mode}, key)

    bet([leg(live[0])], 20, "live", "first-request")
    bet([leg(live[0])], 20, "live", "first-request")
    bet([leg(live[0])], 21, "live", "first-request")
    bet([leg(live[0]), leg(live[1], selection="draw")], 12.345, "live")
    bet([leg(live[0]), leg(live[0], selection="draw")], 5, "live")
    bet([leg(live[0], expected_price=99)], 5, "live")
    bet([leg(live[0])], 500, "live")
    bet([leg(live[0], market="ah", line=9)], 5, "live")
    bet([leg({"id": 100})], 5, "live")
    bet([leg({"id": 999_999})], 5, "live")
    bet([leg(live[0])], 5, "replay")

    what = {"name": "  Star   out!", "inputs": {"home_pct": -20}}
    first = r.ask("POST", f"/api/matches/{live[0]['id']}/scenarios", what)
    r.ask("DELETE", f"/api/scenarios/{first['id']}")
    r.ask("DELETE", f"/api/scenarios/{first['id']}")
    r.ask("POST", f"/api/matches/{live[0]['id']}/scenarios", what)
    r.get(f"/api/matches/{live[0]['id']}/scenarios")

    for league, season in (("EPL", "2023-24"), ("EPL", "2018-19"), ("MLS", "2024"), ("MLS", "2017")):
        days = r.get(f"/api/replay/matchdays?league={league}&season={season}")
        for d in rnd.sample([d for d in days if d["matches"] >= 4], 3):
            path = f"/api/replay/day?league={league}&day={d['day']}"
            ms = r.get(path)["matches"]
            r.ask("POST", f"/api/matches/{ms[0]['id']}/scenarios", {"name": "Mine", "inputs": what_if([])})
            for m in ms[:3]:
                board = r.get(f"/api/matches/{m['id']}")["board"]
                rows = [(k, x) for k in board for x in board[k]]
                k, x = rnd.choice(rows)
                bet(
                    [leg(m, k, x["selection"], x["line"], expected_price=x["price"])],
                    rnd.randint(2, 9),
                    "replay",
                )
            combo = [leg(m, selection=rnd.choice(["home", "draw", "away"])) for m in ms[-2:]]
            bet(combo, 4, "replay")
            r.get("/api/me")
            r.ask("POST", "/api/replay/kickoff", {"league": league, "day": d["day"]})
            bet([leg(ms[0])], 5, "replay")
            r.get(path)
            r.get(f"/api/matches/{ms[0]['id']}")
            r.get("/api/luck")
    r.ask("POST", "/api/replay/kickoff", {"league": "EPL", "day": "2024-07-01"})
    for path in (
        "/api/bets",
        "/api/me",
        "/api/calls",
        "/api/luck",
        "/api/leaderboard?mode=replay",
        "/api/leaderboard?mode=live",
    ):
        r.get(path)

    for league, no, yes in (("MLS", "mls_cal", "mls_blend"), ("EPL", "epl_cal", "epl_blend")):
        r.ask("POST", f"/api/desk/{league}/rollback", {})
        r.ask("POST", f"/api/desk/{league}/promote", {"model": no})
        r.ask("POST", f"/api/desk/{league}/promote", {"model": yes})
        r.ask("POST", f"/api/desk/{league}/promote", {"model": yes})
        r.get(f"/api/lab/{league}/gates?challenger={no}")
        r.get(f"/api/lab/{league}")
    r.get("/api/matches/upcoming")
    r.get(f"/api/matches/{live[2]['id']}")
    r.ask("POST", "/api/staking", {"league": "EPL", "market": "ah"})
    bet([leg(live[2], market="ou", selection="over", line=2.5)], 3, "live")
    r.ask("POST", "/api/desk/MLS/rollback", {})
    r.get("/api/desk/EPL")

    r.get("/api/limits")
    for body in (
        {"daily_loss": 200, "max_stake": 20},
        {"daily_loss": 100, "max_stake": 50},
        {"daily_loss": 999, "max_stake": 5},
    ):
        r.ask("PUT", "/api/limits", body)
    bet([leg(live[3])], 25, "live")
    r.ask("PUT", "/api/limits", {"daily_loss": 1, "max_stake": 20})
    bet([leg(live[3])], 5, "live")
    r.ask("POST", "/api/limits/break", {"days": 7})
    r.ask("POST", "/api/limits/break", {"days": 1})
    bet([leg(live[3])], 1, "live")
    r.get("/api/me")


def main(out: str) -> None:
    with tempfile.TemporaryDirectory() as folder:
        private_copy(folder)
        r = Recorder()
        with db.session() as s:
            reads(r, s)
            what_ifs(r, s)
        lab_and_staking(r)
        session(r)
    Path(out).write_text(json.dumps(r.cases))
    print(len(r.cases), "cases")


if __name__ == "__main__":
    main(sys.argv[1])
