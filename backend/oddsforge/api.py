"""HTTP API (FastAPI). Run: uvicorn oddsforge.api:app --reload"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from . import analyst
from .betting import service as bets
from .clock import desk_now, snapshot_time
from .config import settings
from .db import KV, Bet, Match, Prediction, User, session
from .guard import GuardMiddleware, limit, require_admin
from .service import (
    MODEL_FOR,
    form,
    h2h,
    lineup_options,
    local_day,
    prediction,
    price_board,
    ratings_table,
    shown_results,
    team_label,
    value_rows,
)

log = logging.getLogger(__name__)
REFRESH_MINUTES = int(os.getenv("ODDSFORGE_REFRESH_MINUTES", "30"))

League = Literal["MLS", "EPL"]
Mode = Literal["live", "replay"]
PlayerId = Annotated[str, StringConstraints(max_length=32, pattern=r"^[A-Za-z0-9_-]+$")]


async def _scheduler():
    """Refresh fixtures, results and prices and settle bets, once at start and then on a schedule."""
    from .etl.sources import redact, refresh

    while True:
        try:
            log.info("scheduled refresh done, settled %d bets", await asyncio.to_thread(refresh))
        except Exception as exc:
            log.warning("scheduled refresh failed: %s", redact(exc))
        await asyncio.sleep(REFRESH_MINUTES * 60)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # httpx logs every URL at INFO, and The Odds API takes its key in the URL
    logging.getLogger("httpx").setLevel(logging.WARNING)
    task = None
    if not settings.offline and os.getenv("ODDSFORGE_SCHEDULER", "1") == "1":
        task = asyncio.create_task(_scheduler())
    yield
    if task:
        task.cancel()


app = FastAPI(title="OddsForge API", version="0.2.0", lifespan=lifespan)
app.add_middleware(GuardMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_methods=["GET", "POST", "PUT", "DELETE"],
    allow_headers=["Content-Type", "X-Player-Token", "Idempotency-Key"],
)


@app.exception_handler(Exception)
async def unexpected(request: Request, exc: Exception):
    log.exception("unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse({"detail": "Something went wrong on the server."}, status_code=500)


def bet_error(e: bets.BetError) -> HTTPException:
    return HTTPException(409 if isinstance(e, bets.Conflict) else 400, str(e))


def db():
    s = session()
    try:
        yield s
    finally:
        s.close()


def current_user(x_player_token: str | None = Header(default=None), s: Session = Depends(db)) -> User:
    u = bets.user_by_token(s, x_player_token)
    if u is None:
        raise HTTPException(401, "create a player first (POST /api/players)")
    return u


def _mode_for(m: Match) -> str:
    return "replay" if m.status == "final" else "live"


def match_card(s: Session, m: Match, mode: str, reveal: bool) -> dict:
    pred = prediction(s, m, mode)
    board = price_board(m, mode, s)
    vals = value_rows(pred, board) if pred else []
    best = next((v for v in vals if v["verdict"] == "value"), None)
    return {
        "id": m.id,
        "league": m.league,
        "season": m.season,
        "kickoff": m.kickoff.isoformat() + "Z",
        "day": local_day(m),
        "status": m.status,
        "open": not reveal if mode == "replay" else m.status == "scheduled" and m.kickoff > desk_now(s),
        "stage": m.stage,
        "knockout": m.knockout,
        "venue": m.venue,
        "home": team_label(m.home_id),
        "away": team_label(m.away_id),
        "score": {"home": m.home_goals, "away": m.away_goals, "home_xg": m.home_xg, "away_xg": m.away_xg}
        if reveal
        else None,
        "prediction": {
            "xg_home": pred["ladder"]["xg_home"],
            "xg_away": pred["ladder"]["xg_away"],
            "p": pred["ladder"]["1x2"],
        }
        if pred
        else None,
        "prices_1x2": {r["selection"]: {"price": r["price"], "book": r["book"]} for r in board["1x2"]},
        "markets_available": [k for k, v in board.items() if v],
        "best_value": best,
    }


@app.get("/api/live")
def alive():
    """Liveness: the process answers. No database access."""
    return {"ok": True}


@app.get("/api/ready")
def ready(s: Session = Depends(db)):
    """Readiness: the data is loaded and the live model is fitted."""
    try:
        has_match = s.scalar(select(Match.id).limit(1)) is not None
        has_model = s.get(KV, "live_model:MLS") is not None
    except Exception as exc:
        log.warning("not ready: %s", type(exc).__name__)
        raise HTTPException(503, "database unavailable") from exc
    if not (has_match and has_model):
        raise HTTPException(503, "no data yet, run `oddsforge all`")
    return {"ok": True}


@app.get("/api/health")
def health(s: Session = Depends(db)):
    n = s.scalar(select(func.count()).select_from(Match))
    live = s.get(KV, "live_model:MLS")
    return {
        "ok": True,
        "matches": n,
        "live_model_as_of": live.value["as_of"] if live else None,
        "claude": bool(settings.anthropic_api_key),
        "odds_api": bool(settings.odds_api_key),
        "offline": settings.offline,
        "clock": settings.clock,
        "now": desk_now(s).isoformat() + "Z",
        "snapshot": snap.isoformat() + "Z" if (snap := snapshot_time(s)) else None,
    }


@app.get("/api/matches/upcoming")
def upcoming(s: Session = Depends(db)):
    now = desk_now(s)
    ms = s.scalars(
        select(Match)
        .where(Match.league == "MLS", Match.status.in_(["scheduled", "live"]), Match.kickoff >= now - timedelta(hours=3))
        .order_by(Match.kickoff)
        .limit(40)
    ).all()
    recent = s.scalars(
        select(Match)
        .where(
            Match.league == "MLS",
            Match.espn_id.is_not(None),
            Match.status == "final",
            Match.kickoff >= now - timedelta(days=30),
        )
        .order_by(Match.kickoff.desc())
        .limit(12)
    ).all()
    return {
        "upcoming": [match_card(s, m, "live", False) for m in ms],
        "recent_results": [
            {
                "id": m.id,
                "kickoff": m.kickoff.isoformat() + "Z",
                "home": team_label(m.home_id),
                "away": team_label(m.away_id),
                "score": f"{m.home_goals}-{m.away_goals}",
            }
            for m in recent
        ],
    }


@app.get("/api/replay/seasons")
def replay_seasons(league: League = "MLS", s: Session = Depends(db)):
    rows = s.execute(
        select(Match.season, func.count())
        .join(Prediction, Prediction.match_id == Match.id)
        .where(Match.league == league, Prediction.model == MODEL_FOR[league])
        .group_by(Match.season)
        .order_by(Match.season.desc())
    ).all()
    return [{"season": r[0], "matches": r[1]} for r in rows]


@app.get("/api/replay/matchdays")
def replay_matchdays(
    league: League = "MLS",
    season: str = Query(..., max_length=16),
    x_player_token: str | None = Header(default=None),
    s: Session = Depends(db),
):
    user = bets.user_by_token(s, x_player_token)
    revealed = bets.revealed_days(s, user) if user else set()
    ms = s.scalars(
        select(Match)
        .join(Prediction, Prediction.match_id == Match.id)
        .where(Match.league == league, Match.season == season, Prediction.model == MODEL_FOR[league])
        .order_by(Match.kickoff)
    ).all()
    days: dict[str, int] = {}
    for m in ms:
        days[local_day(m)] = days.get(local_day(m), 0) + 1
    return [{"day": d, "matches": n, "revealed": f"{league}:{d}" in revealed} for d, n in days.items()]


@app.get("/api/replay/day")
def replay_day(
    league: League = "MLS",
    day: date = Query(...),
    x_player_token: str | None = Header(default=None),
    s: Session = Depends(db),
):
    if not 2000 <= day.year <= 2100:
        raise HTTPException(404, "no matches on that day")
    start, day = datetime(day.year, day.month, day.day), day.isoformat()
    user = bets.user_by_token(s, x_player_token)
    revealed = f"{league}:{day}" in (bets.revealed_days(s, user) if user else set())
    ms = s.scalars(
        select(Match)
        .join(Prediction, Prediction.match_id == Match.id)
        .where(
            Match.league == league,
            Prediction.model == MODEL_FOR[league],
            Match.kickoff >= start - timedelta(hours=12),
            Match.kickoff <= start + timedelta(hours=40),
        )
        .order_by(Match.kickoff)
    ).all()
    ms = [m for m in ms if local_day(m) == day]
    return {
        "league": league,
        "day": day,
        "revealed": revealed,
        "matches": [match_card(s, m, "replay", revealed) for m in ms],
    }


@app.get("/api/matches/{match_id}")
def match_detail(
    match_id: int,
    absent: str = Query("", max_length=800),
    x_player_token: str | None = Header(default=None),
    s: Session = Depends(db),
):
    m = s.get(Match, match_id)
    if m is None:
        raise HTTPException(404, "no such match")
    mode = _mode_for(m)
    user = bets.user_by_token(s, x_player_token)
    reveal = mode == "live" or (user is not None and bets.day_key(m) in bets.revealed_days(s, user))
    absent_ids = [a for a in absent.split(",") if a][:22]
    pred = prediction(s, m, mode, absent_ids if mode == "live" else None)
    board = price_board(m, mode, s)
    card = match_card(s, m, mode, reveal and m.status == "final")
    if mode == "replay" and user is not None and not reveal:
        bets.mark_seen(s, user, shown_results(s, m))
    out = {
        **card,
        "mode": mode,
        "form": {
            "home": form(s, m.home_id, m.kickoff, league=m.league),
            "away": form(s, m.away_id, m.kickoff, league=m.league),
        },
        "h2h": h2h(s, m),
        "board": board,
    }
    if pred:
        out["model"] = {k: v for k, v in pred.items() if not k.startswith("_")}
        out["values"] = value_rows(pred, board)
    if mode == "live" and m.league == "MLS":
        out["lineup_options"] = {"home": lineup_options(m.home_id), "away": lineup_options(m.away_id)}
    return out


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class AnalysisIn(Body):
    absent: list[PlayerId] = Field(default_factory=list, max_length=22)


@app.post("/api/matches/{match_id}/analysis", dependencies=[Depends(limit("analysis", 10, 60))])
def match_analysis(match_id: int, body: AnalysisIn, s: Session = Depends(db)):
    m = s.get(Match, match_id)
    if m is None:
        raise HTTPException(404, "no such match")
    mode = _mode_for(m)
    pred = prediction(s, m, mode, body.absent if mode == "live" else None)
    if pred is None:
        raise HTTPException(404, "no prediction for this match")
    vals = value_rows(pred, price_board(m, mode, s))
    card = {
        "home": team_label(m.home_id),
        "away": team_label(m.away_id),
        "kickoff": m.kickoff.isoformat(),
        "stage": m.stage,
    }
    facts = analyst.fact_sheet(card, pred, vals)
    return {**analyst.explain(facts), "facts": facts}


class PlayerIn(Body):
    name: str = Field(max_length=64)


@app.post("/api/players", dependencies=[Depends(limit("players", 10, 600))])
def create_player(body: PlayerIn, s: Session = Depends(db)):
    try:
        u = bets.create_user(s, body.name)
    except bets.BetError as e:
        raise bet_error(e) from e
    return {"name": u.name, "token": u.plain_token, "bankroll": u.bankroll}


@app.get("/api/me")
def me(u: User = Depends(current_user), s: Session = Depends(db)):
    return bets.user_stats(s, u)


class LegIn(Body):
    match_id: int = Field(ge=1, le=2**31 - 1)
    market: Literal["1x2", "ah", "ou"]
    selection: Literal["home", "draw", "away", "over", "under"]
    line: float | None = Field(default=None, ge=-20, le=20)
    expected_price: float | None = Field(default=None, gt=1, le=10_000)


class BetIn(Body):
    legs: list[LegIn] = Field(min_length=1, max_length=20)
    stake: float = Field(gt=0, le=1_000_000)
    mode: Mode


@app.post("/api/bets", dependencies=[Depends(limit("bets", 60, 60))])
def post_bet(
    body: BetIn,
    u: User = Depends(current_user),
    s: Session = Depends(db),
    idempotency_key: str | None = Header(default=None, min_length=8, max_length=64),
):
    try:
        b = bets.place_bet(
            s, u, [lg.model_dump() for lg in body.legs], body.stake, body.mode, idempotency_key
        )
    except bets.BetError as e:
        raise bet_error(e) from e
    return {"bet": bets.bet_json(b), "bankroll": u.bankroll}


@app.get("/api/bets")
def list_bets(u: User = Depends(current_user), s: Session = Depends(db)):
    rows = s.scalars(select(Bet).where(Bet.user_id == u.id).order_by(Bet.placed_at.desc()).limit(200)).all()
    return [bets.bet_json(b) for b in rows]


class KickoffIn(Body):
    league: League = "MLS"
    day: str = Field(max_length=10)


@app.post("/api/replay/kickoff", dependencies=[Depends(limit("kickoff", 60, 60))])
def kickoff(body: KickoffIn, u: User = Depends(current_user), s: Session = Depends(db)):
    try:
        return bets.replay_kickoff(s, u, body.league, body.day)
    except bets.BetError as e:
        raise bet_error(e) from e


@app.post("/api/settle", dependencies=[Depends(require_admin)])
def settle(s: Session = Depends(db)):
    return {"settled": bets.settle_live(s)}


@app.get("/api/leaderboard")
def board(mode: Mode = "live", s: Session = Depends(db)):
    return bets.leaderboard(s, mode)


@app.get("/api/ratings")
def ratings(s: Session = Depends(db)):
    return ratings_table(s)


@app.get("/api/backtest")
def backtest():
    path = settings.reports_dir / "backtest.json"
    if not path.exists():
        raise HTTPException(404, "run `oddsforge backtest` first")
    return json.loads(path.read_text())
