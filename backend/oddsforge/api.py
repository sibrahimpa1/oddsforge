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
from sqlalchemy.orm import Session, selectinload

from . import analyst, desk, inplay, lab, scenario, staking
from .betting import luck
from .betting import service as bets
from .clock import desk_now, snapshot_time
from .config import settings
from .db import KV, Bet, Match, Prediction, Scenario, User, session
from .guard import GuardMiddleware, limit, require_admin
from .markets.derive import market_ladder
from .registry import MODELS
from .service import (
    MODEL_FOR,
    as_prediction,
    closing_prob,
    form,
    h2h,
    latest_results,
    lineup_options,
    local_day,
    market_view,
    prediction,
    price_board,
    rates,
    ratings_table,
    replay_timing,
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


def maybe_user(x_player_token: str | None = Header(default=None), s: Session = Depends(db)) -> User | None:
    return bets.user_by_token(s, x_player_token)


def current_user(x_player_token: str | None = Header(default=None), s: Session = Depends(db)) -> User:
    u = bets.user_by_token(s, x_player_token)
    if u is None:
        raise HTTPException(401, "create a player first (POST /api/players)")
    return u


def _mode_for(m: Match) -> str:
    return "replay" if m.status == "final" else "live"


def line_move(m: Match, board: dict) -> dict | None:
    """How far each result moved from the opening price taken to the close, as a chance without the margin."""
    moved = {
        r["selection"]: (closing_prob(m, "1x2", r["selection"], None), r["fair_prob"]) for r in board["1x2"]
    }
    if replay_timing(m) != "open" or not moved or any(c is None for c, _ in moved.values()):
        return None
    return {k: c - o for k, (c, o) in moved.items()}


def match_card(s: Session, m: Match, mode: str, reveal: bool, model: str | None = None) -> dict:
    pred = prediction(s, m, mode, model=model)
    board = price_board(m, mode, s)
    vals = value_rows(pred, board) if pred else []
    best = next((v for v in vals if v["verdict"] == "value"), None)
    return {
        "id": m.id,
        "league": m.league,
        "season": m.season,
        "kickoff": m.kickoff.isoformat() + "Z",
        "time_known": m.time_known,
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
        "moved": line_move(m, board) if reveal and mode == "replay" else None,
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
def upcoming(s: Session = Depends(db), user: User | None = Depends(maybe_user)):
    model = desk.model_for(s, user, "MLS")
    now = desk_now(s)
    ms = s.scalars(
        select(Match)
        .where(
            Match.league == "MLS",
            Match.status.in_(["scheduled", "live"]),
            Match.kickoff >= now - timedelta(hours=3),
        )
        .order_by(Match.kickoff, Match.id)
        .limit(40)
    ).all()
    return {
        "upcoming": [match_card(s, m, "live", False, model) for m in ms],
        "recent_results": [
            {
                "id": m.id,
                "kickoff": m.kickoff.isoformat() + "Z",
                "home": team_label(m.home_id),
                "away": team_label(m.away_id),
                "score": f"{m.home_goals}-{m.away_goals}",
            }
            for m in latest_results(s)
        ],
        # set when the clock is pinned to the bundled data, so nobody takes old prices for live ones
        "prices_from": snap.isoformat() + "Z"
        if settings.clock == "snapshot" and (snap := snapshot_time(s))
        else None,
    }


@app.get("/api/replay/seasons")
def replay_seasons(league: League = "MLS", s: Session = Depends(db)):
    rows = s.execute(
        select(Match.season, func.count())
        .join(Prediction, Prediction.match_id == Match.id)
        .where(Match.league == league, Match.status == "final", Prediction.model == MODEL_FOR[league])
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
        .where(
            Match.league == league,
            Match.season == season,
            Match.status == "final",  # fixtures get a prediction too, but there is nothing to replay
            Prediction.model == MODEL_FOR[league],
        )
        .order_by(Match.kickoff, Match.id)
    ).all()
    public = {m.id for m in latest_results(s)}
    days: dict[str, list[int]] = {}
    for m in ms:
        days.setdefault(local_day(m), []).append(m.id)
    return [
        {"day": d, "matches": len(ids), "revealed": f"{league}:{d}" in revealed or public.issuperset(ids)}
        for d, ids in days.items()
    ]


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
            Match.status == "final",
            Prediction.model == MODEL_FOR[league],
            Match.kickoff >= start - timedelta(hours=12),
            Match.kickoff <= start + timedelta(hours=40),
        )
        .order_by(Match.kickoff, Match.id)
    ).all()
    ms = [m for m in ms if local_day(m) == day]
    model = desk.model_for(s, user, league)
    public = {m.id for m in latest_results(s)}
    revealed = revealed or bool(ms) and all(m.id in public for m in ms)
    return {
        "league": league,
        "day": day,
        "revealed": revealed,
        "price": replay_timing(ms[0]) if ms else None,
        "matches": [match_card(s, m, "replay", revealed or m.id in public, model) for m in ms],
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
    reveal = mode == "live" or _revealed(s, user, m)
    absent_ids = [a for a in absent.split(",") if a][:22]
    model = desk.model_for(s, user, m.league)
    pred = prediction(s, m, mode, absent_ids if mode == "live" else None, model)
    board = price_board(m, mode, s)
    card = match_card(s, m, mode, reveal and m.status == "final", model)
    if user is not None:  # the page shows these results whatever match it is about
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
        out["model_name"] = MODELS[model].name
        out["controls"] = scenario.current_context(s, m, mode, model)
        out["market"] = market_view(m, mode, pred["rho"])
    out["price"] = "live" if mode == "live" else replay_timing(m)
    if reveal and m.is_final:
        out["closing"] = {o: closing_prob(m, "1x2", o, None) for o in ("home", "draw", "away")}
        out["half_time"] = [m.ht_home, m.ht_away] if m.ht_home is not None else None
        out["events"] = m.events
    if mode == "live" and m.league == "MLS":
        out["lineup_options"] = {"home": lineup_options(m.home_id), "away": lineup_options(m.away_id)}
    return out


class Body(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class AnalysisIn(Body):
    absent: list[PlayerId] = Field(default_factory=list, max_length=22)


@app.post("/api/matches/{match_id}/analysis", dependencies=[Depends(limit("analysis", 10, 60))])
def match_analysis(
    match_id: int, body: AnalysisIn, s: Session = Depends(db), user: User | None = Depends(maybe_user)
):
    m = s.get(Match, match_id)
    if m is None:
        raise HTTPException(404, "no such match")
    mode = _mode_for(m)
    pred = prediction(s, m, mode, body.absent if mode == "live" else None, desk.model_for(s, user, m.league))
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


# ---------------------------------------------------------------- what-if


def _match(s: Session, match_id: int) -> Match:
    m = s.get(Match, match_id)
    if m is None or m.status == "void":
        raise HTTPException(404, "no such match")
    return m


def _revealed(s: Session, user: User | None, m: Match) -> bool:
    if user is not None and bets.day_key(m) in bets.revealed_days(s, user):
        return True
    return m.id in {x.id for x in latest_results(s)}


@app.post("/api/matches/{match_id}/scenario", dependencies=[Depends(limit("scenario", 240, 60))])
def run_scenario(
    match_id: int,
    body: scenario.Inputs,
    s: Session = Depends(db),
    user: User | None = Depends(maybe_user),
):
    m = _match(s, match_id)
    out = scenario.run(s, m, _mode_for(m), desk.model_for(s, user, m.league), body)
    if out is None:
        raise HTTPException(404, "no prediction for this match")
    return out


class ScenarioIn(Body):
    name: str = Field(max_length=48)
    inputs: scenario.Inputs


@app.get("/api/matches/{match_id}/scenarios")
def saved_scenarios(match_id: int, u: User = Depends(current_user), s: Session = Depends(db)):
    rows = s.scalars(
        select(Scenario).where(Scenario.user_id == u.id, Scenario.match_id == match_id).order_by(Scenario.id)
    )
    return [desk.scenario_json(x) for x in rows]


@app.post("/api/matches/{match_id}/scenarios", dependencies=[Depends(limit("save", 60, 60))])
def save_scenario(match_id: int, body: ScenarioIn, u: User = Depends(current_user), s: Session = Depends(db)):
    m = _match(s, match_id)
    mode, model = _mode_for(m), desk.model_for(s, u, m.league)
    out = scenario.run(s, m, mode, model, body.inputs)
    if out is None:
        raise HTTPException(404, "no prediction for this match")
    if mode == "live":
        blind = m.status == "scheduled" and m.kickoff > desk_now(s)
    else:
        blind = not _revealed(s, u, m) and m.id not in bets.seen_matches(s, u)
    lad = out["model"]["ladder"]
    result = {
        "mode": mode,
        "home": out["model"]["lam_h"],
        "away": out["model"]["lam_a"],
        "p": lad["1x2"],
        "over_2_5": next(t["over_prob"] for t in lad["totals"] if t["line"] == 2.5),
        "base_p": out["base"]["p"],
        "market_p": out["market"]["p"] if out["market"] else None,
    }
    try:
        x = desk.save_scenario(s, u, m, body.name, model, body.inputs.model_dump(), result, blind)
    except desk.DeskError as e:
        raise HTTPException(400, str(e)) from e
    return desk.scenario_json(x)


@app.delete("/api/scenarios/{scenario_id}", status_code=204)
def delete_scenario(scenario_id: int, u: User = Depends(current_user), s: Session = Depends(db)):
    x = s.get(Scenario, scenario_id)
    if x is None or x.user_id != u.id:  # same answer for "not yours" and "not there"
        raise HTTPException(404, "no such what-if")
    s.delete(x)
    s.commit()


# ---------------------------------------------------------------- in-play


def _profile(s: Session, m: Match) -> inplay.Profile:
    """Fitted on Premier League seasons that ended before this match."""
    kv = s.get(KV, "inplay_profiles")
    if kv is None:
        return inplay.Profile()
    if m.league == "EPL":
        got = kv.value.get(m.season)
    elif m.status != "final":
        got = kv.value.get("latest")
    else:
        # MLS season 2025 may use everything before the EPL season that starts in 2025
        got = kv.value.get(next((k for k in sorted(kv.value) if k.startswith(m.season)), ""))
        got = got or (kv.value.get(max(k for k in kv.value if k != "latest")) if m.season > "2025" else None)
    return inplay.Profile(**got) if got else inplay.Profile()


@app.get("/api/matches/{match_id}/inplay", dependencies=[Depends(limit("inplay", 240, 60))])
def in_play(
    match_id: int,
    minute: int = Query(0, ge=0, le=90),
    home: int = Query(0, ge=0, le=9),
    away: int = Query(0, ge=0, le=9),
    red_home: int = Query(0, ge=0, le=3),
    red_away: int = Query(0, ge=0, le=3),
    s: Session = Depends(db),
    user: User | None = Depends(maybe_user),
):
    m = _match(s, match_id)
    r = rates(s, m, _mode_for(m), desk.model_for(s, user, m.league))
    if r is None:
        raise HTTPException(404, "no prediction for this match")
    p = _profile(s, m)
    state = (minute, home, away, red_home, red_away)
    rh, ra = inplay.remaining_rates(r["lh"], r["la"], p, *state)
    lad = market_ladder(inplay.final_matrix(r["lh"], r["la"], r["rho"], p, *state))
    out = {
        "minute": minute,
        "score": [home, away],
        "left": {"home": rh, "away": ra},
        "p": lad["1x2"],
        "btts": lad["btts"],
        "totals": [t for t in lad["totals"] if t["line"] in (1.5, 2.5, 3.5, 4.5) and t["line"] > home + away],
        "next_goal": inplay.next_goal(rh, ra),
        "top_scores": lad["top_scores"][:5],
        "pregame": as_prediction(r)["ladder"]["1x2"],
        "timeline": None,
    }
    if m.is_final and _revealed(s, user, m) and m.events is not None:
        out["timeline"] = {
            "events": m.events,
            "path": inplay.path(r["lh"], r["la"], r["rho"], p, m.events),
        }
    return out


# ---------------------------------------------------------------- model lab


@app.get("/api/lab/{league}", dependencies=[Depends(limit("lab", 60, 60))])
def lab_compare(
    league: League,
    champion: str = Query("", max_length=32),
    challenger: str = Query("", max_length=32),
    season_from: str | None = Query(None, max_length=16),
    season_to: str | None = Query(None, max_length=16),
    segment: Literal["season", "favourite", "month", "stage", "travel"] = "season",
    only: str | None = Query(None, max_length=40),
    s: Session = Depends(db),
    user: User | None = Depends(maybe_user),
):
    champion = champion or desk.model_for(s, user, league)
    challenger = challenger or champion
    if not lab.valid(league, champion, challenger):
        raise HTTPException(422, "unknown model")
    if segment in ("travel", "stage") and league == "EPL":
        raise HTTPException(422, "the EPL has no travel or stage segments")
    return lab.compare(s, league, champion, challenger, season_from, season_to, segment, only)


@app.get("/api/lab/{league}/gates", dependencies=[Depends(limit("lab", 60, 60))])
def lab_gates(
    league: League,
    challenger: str = Query(..., max_length=32),
    s: Session = Depends(db),
    user: User | None = Depends(maybe_user),
):
    champion = desk.model_for(s, user, league)
    if not lab.valid(league, challenger):
        raise HTTPException(422, "unknown model")
    return {"champion": champion, "challenger": challenger, **lab.gates(s, league, champion, challenger)}


@app.get("/api/desk/{league}")
def desk_state(league: League, s: Session = Depends(db), user: User | None = Depends(maybe_user)):
    return desk.model_state(s, user, league)


class PromoteIn(Body):
    model: str = Field(max_length=32)


@app.post("/api/desk/{league}/promote", dependencies=[Depends(limit("save", 60, 60))])
def desk_promote(league: League, body: PromoteIn, u: User = Depends(current_user), s: Session = Depends(db)):
    try:
        desk.promote(s, u, league, body.model)
    except desk.DeskError as e:
        raise HTTPException(409, str(e)) from e
    return desk.model_state(s, u, league)


@app.post("/api/desk/{league}/rollback", dependencies=[Depends(limit("save", 60, 60))])
def desk_rollback(league: League, u: User = Depends(current_user), s: Session = Depends(db)):
    try:
        desk.rollback(s, u, league)
    except desk.DeskError as e:
        raise HTTPException(409, str(e)) from e
    return desk.model_state(s, u, league)


# ---------------------------------------------------------------- staking


class StakingIn(Body):
    league: League = "MLS"
    model: str | None = Field(default=None, max_length=32)
    market: Literal["1x2", "ah", "ou"] = "1x2"
    price: Literal["pinnacle", "avg", "best"] = "best"
    min_edge: float = Field(default=0.03, ge=0, le=0.25)
    max_edge: float = Field(default=0.25, ge=0.01, le=1)
    staking: Literal["kelly", "flat"] = "kelly"
    size: float = Field(default=0.25, gt=0, le=1)
    cap: float = Field(default=0.05, gt=0, le=0.05)
    day_cap: float = Field(default=0.25, gt=0, le=1)
    stop: float | None = Field(default=None, ge=0.05, le=0.95)
    horizon: int = Field(default=300, ge=30, le=1000)
    dd_limit: float = Field(default=0.2, ge=0.05, le=0.9)
    season_from: str | None = Field(default=None, max_length=16)
    season_to: str | None = Field(default=None, max_length=16)


@app.post("/api/staking", dependencies=[Depends(limit("staking", 60, 60))])
def run_staking(body: StakingIn, s: Session = Depends(db), user: User | None = Depends(maybe_user)):
    if body.league == "MLS" and body.market != "1x2":
        raise HTTPException(422, "MLS has 1X2 prices only")
    if body.min_edge >= body.max_edge:
        raise HTTPException(422, "the smallest edge must be below the largest")
    model = body.model or desk.model_for(s, user, body.league)
    if not lab.valid(body.league, model):
        raise HTTPException(422, "unknown model")
    timing = "open" if body.league == "EPL" else "close"
    c = staking.candidates(s, body.league, model, body.market, body.price, timing)
    out = staking.simulate(c, **body.model_dump(exclude={"league", "model", "market", "price"}))
    return {**out, "model": model, "timing": timing}


# ---------------------------------------------------------------- limits and track record


class LimitsIn(Body):
    daily_loss: float = Field(ge=0, le=10_000)
    max_stake: float = Field(ge=0, le=10_000)


@app.get("/api/limits")
def get_limits(u: User = Depends(current_user), s: Session = Depends(db)):
    return desk.limits_json(s, u)


@app.put("/api/limits", dependencies=[Depends(limit("save", 60, 60))])
def put_limits(body: LimitsIn, u: User = Depends(current_user), s: Session = Depends(db)):
    try:
        desk.set_limits(s, u, body.daily_loss, body.max_stake)
    except desk.DeskError as e:
        raise HTTPException(400, str(e)) from e
    return desk.limits_json(s, u)


class BreakIn(Body):
    days: Literal[1, 7, 30]


@app.post("/api/limits/break", dependencies=[Depends(limit("save", 60, 60))])
def post_break(body: BreakIn, u: User = Depends(current_user), s: Session = Depends(db)):
    desk.take_break(s, u, body.days)
    return desk.limits_json(s, u)


@app.get("/api/calls")
def my_calls(u: User = Depends(current_user), s: Session = Depends(db)):
    return desk.calls(s, u)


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


@app.get("/api/luck", dependencies=[Depends(limit("luck", 60, 60))])
def my_luck(u: User = Depends(current_user), s: Session = Depends(db)):
    mine = select(Bet).where(Bet.user_id == u.id).options(selectinload(Bet.legs))
    return luck.check(list(s.scalars(mine)))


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
