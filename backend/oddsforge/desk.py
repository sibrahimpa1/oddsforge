"""A player's desk: which model is in charge per league, their saved what-ifs, and their limits."""

from __future__ import annotations

import unicodedata
from datetime import timedelta

import numpy as np
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import lab
from .betting import service as bets
from .config import settings
from .db import Match, ModelChange, PlayerLimits, Scenario, User, utcnow
from .registry import DEFAULT_MODEL, MODELS

MAX_SCENARIOS = 12


class DeskError(ValueError):
    pass


# ---------------------------------------------------------------- model in charge


def _history(s: Session, user: User, league: str) -> list[ModelChange]:
    return list(
        s.scalars(
            select(ModelChange)
            .where(ModelChange.user_id == user.id, ModelChange.league == league)
            .order_by(ModelChange.id)
        )
    )


def _stack(history: list[ModelChange], league: str) -> list[str]:
    """Models in charge so far, newest last; a rollback pops the last promotion."""
    out = [DEFAULT_MODEL[league]]
    for h in history:
        if h.action == "promote":
            out.append(h.model)
        elif len(out) > 1:
            out.pop()
    return out


def model_for(s: Session, user: User | None, league: str) -> str:
    if user is None:
        return DEFAULT_MODEL[league]
    return _stack(_history(s, user, league), league)[-1]


def promote(s: Session, user: User, league: str, model: str) -> ModelChange:
    if not lab.valid(league, model):
        raise DeskError("unknown model")
    bets.lock_user(s, user)
    now = model_for(s, user, league)
    if model == now:
        raise DeskError(f"{MODELS[model].name} is already in charge")
    g = lab.gates(s, league, now, model)
    if not g["pass"]:
        failed = "; ".join(c["label"] for c in g["checks"] if not c["pass"])
        raise DeskError(f"not promoted, failed: {failed}")
    row = ModelChange(user_id=user.id, league=league, action="promote", model=model, previous=now, evidence=g)
    s.add(row)
    s.commit()
    return row


def rollback(s: Session, user: User, league: str) -> ModelChange:
    bets.lock_user(s, user)
    stack = _stack(_history(s, user, league), league)
    if len(stack) == 1:
        raise DeskError("nothing to roll back")
    row = ModelChange(user_id=user.id, league=league, action="rollback", model=stack[-2], previous=stack[-1])
    s.add(row)
    s.commit()
    return row


def model_state(s: Session, user: User | None, league: str) -> dict:
    h = _history(s, user, league) if user else []
    stack = _stack(h, league)
    return {
        "league": league,
        "model": stack[-1],
        "can_roll_back": len(stack) > 1,
        "models": lab.league_models(league),
        "history": [
            {"action": x.action, "model": x.model, "previous": x.previous, "at": x.at.isoformat() + "Z"}
            for x in reversed(h)
        ],
    }


# ---------------------------------------------------------------- saved what-ifs


def clean_label(text: str) -> str:
    """Free text of one line: control and invisible characters go, punctuation stays."""
    text = "".join(c if c.isprintable() else " " for c in unicodedata.normalize("NFKC", text))
    return " ".join(text.split())[:48]


def save_scenario(
    s: Session, user: User, m: Match, name: str, model: str, inputs: dict, result: dict, blind: bool
) -> Scenario:
    bets.lock_user(s, user)
    name = clean_label(name) or "What-if"
    mine = s.scalars(select(Scenario).where(Scenario.user_id == user.id, Scenario.match_id == m.id)).all()
    if len(mine) >= MAX_SCENARIOS:
        raise DeskError(f"at most {MAX_SCENARIOS} saved what-ifs per match")
    row = Scenario(
        user_id=user.id, match_id=m.id, name=name, model=model, inputs=inputs, result=result, blind=blind
    )
    s.add(row)
    s.commit()
    return row


def scenario_json(x: Scenario) -> dict:
    return {
        "id": x.id,
        "match_id": x.match_id,
        "name": x.name,
        "model": x.model,
        "inputs": x.inputs,
        "result": x.result,
        "blind": x.blind,
        "at": x.created_at.isoformat() + "Z",
    }


def calls(s: Session, user: User) -> dict:
    """Did the player's own adjustments beat the plain model? The last what-if saved before the result
    was known counts, one per match, scored with log-loss."""
    revealed = bets.revealed_days(s, user)
    last: dict[int, Scenario] = {}
    for x in s.scalars(select(Scenario).where(Scenario.user_id == user.id).order_by(Scenario.id)):
        if x.blind:
            last[x.match_id] = x
    rows = []
    for x in last.values():
        m = x.match
        if not m.is_final or (x.result.get("mode") == "replay" and bets.day_key(m) not in revealed):
            continue
        o = "home" if m.home_goals > m.away_goals else "draw" if m.home_goals == m.away_goals else "away"
        rows.append(
            {
                "match_id": m.id,
                "home": bets._short(m.home_id),
                "away": bets._short(m.away_id),
                "score": f"{m.home_goals}-{m.away_goals}",
                "name": x.name,
                "you": -float(np.log(max(x.result["p"][o], 1e-12))),
                "model": -float(np.log(max(x.result["base_p"][o], 1e-12))),
                "market": -float(np.log(max(x.result["market_p"][o], 1e-12)))
                if x.result.get("market_p")
                else None,
            }
        )
    out = {"n": len(rows), "waiting": len(last) - len(rows), "rows": rows[::-1][:50]}
    if rows:
        d = lab.paired(np.array([r["you"] for r in rows]), np.array([r["model"] for r in rows]))
        out |= {
            "you": float(np.mean([r["you"] for r in rows])),
            "model": float(np.mean([r["model"] for r in rows])),
            "delta": d,
        }
    return out


# ---------------------------------------------------------------- limits

LOOSEN_AFTER = timedelta(hours=24)


def limits(s: Session, user: User) -> PlayerLimits:
    """The player's limits, after applying a waiting change that has become due."""
    row = s.get(PlayerLimits, user.id)
    if row is None:
        return PlayerLimits(
            user_id=user.id, daily_loss=settings.daily_loss_limit, max_stake=settings.max_stake_abs
        )
    if row.pending and row.pending_at and row.pending_at <= utcnow():
        row.daily_loss, row.max_stake = row.pending["daily_loss"], row.pending["max_stake"]
        row.pending = row.pending_at = None
    return row


def set_limits(s: Session, user: User, daily_loss: float, max_stake: float) -> PlayerLimits:
    """Each limit moves on its own: down now, up in 24 hours."""
    if not (0 <= daily_loss <= settings.daily_loss_limit and 0 <= max_stake <= settings.max_stake_abs):
        raise DeskError(
            f"limits go from 0 to {settings.daily_loss_limit:.0f} a day and {settings.max_stake_abs:.0f} a bet"
        )
    bets.lock_user(s, user)
    row = limits(s, user)
    s.add(row)
    up = daily_loss > row.daily_loss or max_stake > row.max_stake
    row.daily_loss, row.max_stake = min(row.daily_loss, daily_loss), min(row.max_stake, max_stake)
    row.pending = {"daily_loss": daily_loss, "max_stake": max_stake} if up else None
    row.pending_at = utcnow() + LOOSEN_AFTER if up else None
    s.commit()
    return row


def take_break(s: Session, user: User, days: int) -> PlayerLimits:
    """A break can be made longer, never shorter."""
    bets.lock_user(s, user)
    row = limits(s, user)
    s.add(row)
    until = utcnow() + timedelta(days=days)
    row.break_until = max(until, row.break_until or until)
    s.commit()
    return row


def limits_json(s: Session, user: User) -> dict:
    r = limits(s, user)
    on_break = r.break_until is not None and r.break_until > utcnow()
    return {
        "daily_loss": r.daily_loss,
        "max_stake": r.max_stake,
        "most": {"daily_loss": settings.daily_loss_limit, "max_stake": settings.max_stake_abs},
        "lost_last_24h": round(bets.losses_today(s, user), 2),
        "pending": {**r.pending, "at": r.pending_at.isoformat() + "Z"} if r.pending else None,
        "break_until": r.break_until.isoformat() + "Z" if on_break else None,
    }
