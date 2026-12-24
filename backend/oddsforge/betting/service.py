"""Paper betting with fake money: accounts, bet slip validation, settlement, P&L, leaderboards.

Guard rails are deliberate (and listed on the Responsible play page):
- prices come from the server, never from the client;
- one bet risks at most 5% of the bankroll (and at most 100 credits);
- a daily loss limit stops play for the day;
- accumulators: at most 6 legs, one leg per match (correlated legs are not allowed);
- replay bets are only accepted on matchdays the player has not revealed yet, and replay
  results never count towards the live leaderboard.
"""

from __future__ import annotations

import hashlib
import json
import math
import secrets
import unicodedata
from datetime import date, datetime, timedelta

from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..clock import desk_now
from ..config import settings
from ..db import KV, Bet, BetLeg, BetRequest, Match, User, hash_token, utcnow
from ..markets.settlement import settle_leg
from ..service import (
    closing_prob,
    latest_results,
    local_day,
    lookup_price,
    prediction,
    replay_timing,
    team_label,
    value_rows,
)


class BetError(ValueError):
    pass


class Conflict(BetError):
    """The request clashes with something that changed (price moved, key reused)."""


# letters and marks that Unicode itself calls invisible (Default_Ignorable_Code_Point)
INVISIBLE = {0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x3164, 0xFFA0}
INVISIBLE |= {*range(0x180B, 0x1810), *range(0xFE00, 0xFE10), *range(0xE0100, 0xE01F0)}


def _in_name(c: str) -> bool:
    if ord(c) in INVISIBLE:
        return False
    return c.isalnum() or c in " -_.'" or unicodedata.category(c)[0] == "M"  # vowel signs, accents


def clean_name(name: str) -> str:
    """NFKC, printable, single spaces: no invisible characters, so two names can't look identical."""
    out = "".join(c for c in unicodedata.normalize("NFKC", name) if _in_name(c))
    return " ".join(out.split())[:32].strip()


def create_user(s: Session, name: str) -> User:
    """The token is returned once on `plain_token`; the database only keeps its hash."""
    name = clean_name(name)
    if len(name) < 2:
        raise BetError("name must be at least 2 characters")
    if s.scalar(select(User).where(func.lower(User.name) == name.lower())):
        raise BetError("that name is taken")
    token = secrets.token_urlsafe(24)
    u = User(name=name, token=hash_token(token), bankroll=settings.starting_bankroll)
    s.add(u)
    try:
        s.commit()
    except IntegrityError as e:  # two people asked for the same name at once
        s.rollback()
        raise BetError("that name is taken") from e
    u.plain_token = token
    return u


def user_by_token(s: Session, token: str | None) -> User | None:
    if not token or len(token) > 128:
        return None
    return s.scalar(select(User).where(User.token == hash_token(token)))


def lock_user(s: Session, user: User) -> User:
    """Take the write lock for this player and reload the row, so bankroll and limits are read and
    changed by one request at a time (row lock on Postgres, database write lock on SQLite)."""
    s.execute(update(User).where(User.id == user.id).values(bankroll=User.bankroll))
    s.refresh(user)
    return user


def revealed_days(s: Session, user: User) -> set[str]:
    kv = s.get(KV, f"revealed:{user.id}")
    return set(kv.value.get("days", [])) if kv else set()


def _mark_revealed(s: Session, user: User, key: str) -> None:
    kv = s.get(KV, f"revealed:{user.id}")
    if kv is None:
        s.add(KV(key=f"revealed:{user.id}", value={"days": [key]}))
    else:
        kv.value = {"days": sorted(set(kv.value.get("days", [])) | {key})}


def seen_matches(s: Session, user: User) -> set[int]:
    kv = s.get(KV, f"seen:{user.id}")
    return set(kv.value.get("ids", [])) if kv else set()


def mark_seen(s: Session, user: User, ids: set[int]) -> None:
    """Results shown as form or head to head on a later match. They can no longer be bet in replay."""
    have = seen_matches(s, user)
    if ids <= have:
        return
    lock_user(s, user)
    kv = s.get(KV, f"seen:{user.id}", populate_existing=True)
    if kv is None:
        s.add(KV(key=f"seen:{user.id}", value={"ids": sorted(ids)}))
    else:
        kv.value = {"ids": sorted(set(kv.value.get("ids", [])) | ids)}
    s.commit()


def day_key(m: Match) -> str:
    return f"{m.league}:{local_day(m)}"


def losses_today(s: Session, user: User) -> float:
    since = utcnow() - timedelta(hours=24)
    bets = s.scalars(select(Bet).where(Bet.user_id == user.id, Bet.placed_at >= since)).all()
    staked = sum(b.stake for b in bets)
    returned = sum(b.payout for b in bets if b.status != "open")
    return max(0.0, staked - returned)


def stake_limit(user: User, own: float | None = None) -> float:
    """5% of the bankroll, at most 100, or less when the player set a lower limit of their own."""
    most = settings.max_stake_abs if own is None else min(own, settings.max_stake_abs)
    return round(min(most, user.bankroll * settings.max_stake_fraction), 2)


def _fingerprint(legs: list[dict], stake: float, mode: str) -> str:
    body = [[lg["match_id"], lg["market"], lg["selection"], lg.get("line")] for lg in legs]
    return hashlib.sha256(json.dumps([body, stake, mode]).encode()).hexdigest()


def place_bet(
    s: Session, user: User, legs: list[dict], stake: float, mode: str, request_key: str | None = None
) -> Bet:
    """Validate and store one bet. With a `request_key`, repeating the same request returns the
    first bet instead of placing another."""
    try:
        lock_user(s, user)
        if request_key:
            seen = s.scalar(
                select(BetRequest).where(BetRequest.user_id == user.id, BetRequest.key == request_key)
            )
            if seen:
                if seen.fingerprint != _fingerprint(legs, stake, mode):
                    raise Conflict("this request key was already used for a different bet")
                s.rollback()
                return s.get(Bet, seen.bet_id)
        bet = _build_bet(s, user, legs, stake, mode)
        user.bankroll = round(user.bankroll - bet.stake, 2)
        s.add(bet)
        s.flush()
        if request_key:
            s.add(
                BetRequest(
                    user_id=user.id,
                    key=request_key,
                    fingerprint=_fingerprint(legs, stake, mode),
                    bet_id=bet.id,
                )
            )
        s.commit()
        return bet
    except BaseException:
        s.rollback()
        raise


def _build_bet(s: Session, user: User, legs: list[dict], stake: float, mode: str) -> Bet:
    if mode not in ("live", "replay"):
        raise BetError("mode must be live or replay")
    if not legs:
        raise BetError("the slip is empty")
    if len(legs) > settings.max_acca_legs:
        raise BetError(f"at most {settings.max_acca_legs} legs in an accumulator")
    if len({lg["match_id"] for lg in legs}) != len(legs):
        raise BetError("one leg per match: same-match legs are correlated and not allowed")
    if not (math.isfinite(stake) and round(stake, 2) > 0):
        raise BetError("stake must be positive")
    from .. import desk  # the desk reads bets, so it is imported late

    own = desk.limits(s, user)
    if own.break_until and own.break_until > utcnow():
        raise BetError(f"you are on a break until {own.break_until:%d %b %H:%M} UTC")
    limit = stake_limit(user, own.max_stake)
    if stake > limit + 1e-9:
        raise BetError(f"stake limit is {limit:.2f} (5% of bankroll, max {own.max_stake:.0f})")
    if losses_today(s, user) + stake > own.daily_loss + 1e-9:
        raise BetError(f"daily loss limit of {own.daily_loss:.0f} credits reached. It resets over 24 hours")

    now = desk_now(s)
    revealed = revealed_days(s, user) if mode == "replay" else set()
    seen = seen_matches(s, user) if mode == "replay" else set()
    public = {m.id for m in latest_results(s)} if mode == "replay" else set()
    bet = Bet(
        user_id=user.id,
        kind="single" if len(legs) == 1 else "acca",
        mode=mode,
        stake=round(stake, 2),
        odds=1.0,
    )
    evs = []
    for lg in legs:
        m = s.get(Match, int(lg["match_id"]))
        if m is None:
            raise BetError("unknown match")
        if mode == "live" and (m.status != "scheduled" or m.kickoff <= now):
            raise BetError(
                f"{_short(m.home_id)} v {_short(m.away_id)} has started; live betting is pregame only"
            )
        if mode == "replay":
            if m.status != "final":
                raise BetError("replay mode is for historical matches")
            if day_key(m) in revealed:
                raise BetError("you already revealed this matchday")
            if m.id in public:
                raise BetError("this result is already on the front page")
            if m.id in seen:
                raise BetError("you have already seen this result as form on a later match")
        line = lg.get("line")
        q = lookup_price(s, m, mode, lg["market"], lg["selection"], line)
        if q is None:
            raise BetError(f"no price available for {lg['market']} {lg['selection']}")
        if mode == "live" and q["captured_at"]:
            age = (now - datetime.fromisoformat(q["captured_at"])).total_seconds() / 3600
            if age > settings.max_price_age_hours:
                raise Conflict(f"this price is {age:.0f} hours old, refresh prices first")
        expected = lg.get("expected_price")
        if expected is not None and q["price"] < expected - 0.005:
            raise Conflict(f"the price moved from {expected:.2f} to {q['price']:.2f}")
        model = desk.model_for(s, user, m.league)
        pred = prediction(s, m, mode, model=model)
        prob = None
        if pred:
            for row in value_rows(pred, {lg["market"]: [q]}):
                prob, evs = row["model_prob"], evs + [row["ev"]]
        bet.legs.append(
            BetLeg(
                match_id=m.id,
                market=lg["market"],
                selection=lg["selection"],
                line=q["line"],
                odds=q["price"],
                model_prob=prob,
                market_prob=q["fair_prob"],
            )
        )
        bet.model = model
        bet.odds *= q["price"]
    bet.odds = round(bet.odds, 3)
    if len(evs) == len(legs):
        bet.model_ev = math.prod(1 + e for e in evs) - 1
    return bet


def _settle_leg(lg: BetLeg) -> None:
    m = lg.match
    if lg.result is not None:
        return
    if m.status == "void":  # postponed or abandoned: the leg is refunded
        lg.result, lg.factor = "void", 1.0
    elif m.is_final:
        out = settle_leg(lg.market, lg.selection, lg.line, lg.odds, m.home_goals, m.away_goals)
        lg.result, lg.factor = out.result, out.factor
        # a replay bet taken at the close has no later price to be compared with
        if lg.bet.mode == "live" or replay_timing(m) == "open":
            p = closing_prob(m, lg.market, lg.selection, lg.line)
            lg.clv = lg.odds * p - 1 if p else None


def _settle_bet(s: Session, bet: Bet) -> bool:
    """Settle one bet in the caller's transaction. The player lock plus the re-read of `status`
    make it pay out exactly once, however many settlers run."""
    user = lock_user(s, bet.user)
    s.refresh(bet)
    if bet.status != "open":
        return False
    for lg in bet.legs:
        _settle_leg(lg)
    lost = any(lg.factor == 0 for lg in bet.legs if lg.factor is not None)
    if not lost and any(lg.result is None for lg in bet.legs):
        return False
    factor = 0.0 if lost else math.prod(lg.factor for lg in bet.legs)
    bet.payout = round(bet.stake * factor, 2)
    if len(bet.legs) == 1:
        bet.status = bet.legs[0].result
    else:
        bet.status = "won" if factor > 1 else ("void" if math.isclose(factor, 1) else "lost")
    bet.settled_at = utcnow()
    user.bankroll = round(user.bankroll + bet.payout, 2)
    return True


def settle_live(s: Session) -> int:
    """Settle live bets whose matches are final. Run after every refresh; commits bet by bet, so a
    crash half way leaves the rest open for the next run."""
    n = 0
    for bet_id in s.scalars(select(Bet.id).where(Bet.status == "open", Bet.mode == "live")).all():
        n += _settle_bet(s, s.get(Bet, bet_id))
        s.commit()
    return n


def replay_kickoff(s: Session, user: User, league: str, day: str) -> dict:
    """Reveal one historical matchday for this player and settle their replay bets on it."""
    try:
        start = date.fromisoformat(day)
    except ValueError as e:
        raise BetError("day must look like 2025-10-18") from e
    if not 2000 <= start.year <= 2100:
        raise BetError("no finished matches on that day")
    around = s.scalars(
        select(Match).where(
            Match.league == league,
            Match.status == "final",
            Match.kickoff >= datetime(start.year, start.month, start.day) - timedelta(hours=12),
            Match.kickoff <= datetime(start.year, start.month, start.day) + timedelta(hours=40),
        )
    ).all()
    if not any(local_day(m) == start.isoformat() for m in around):
        raise BetError("no finished matches on that day")
    key = f"{league}:{start.isoformat()}"
    try:
        lock_user(s, user)
        s.expire_all()
        _mark_revealed(s, user, key)
        s.flush()
        revealed = revealed_days(s, user)
        settled = []
        for bet in s.scalars(
            select(Bet).where(Bet.user_id == user.id, Bet.mode == "replay", Bet.status == "open")
        ).all():
            if all(day_key(lg.match) in revealed for lg in bet.legs) and _settle_bet(s, bet):
                settled.append(bet.id)
        s.commit()
    except BaseException:
        s.rollback()
        raise
    return {"revealed": key, "settled_bets": settled, "bankroll": user.bankroll}


def _short(team_id: str) -> str:
    return team_label(team_id)["short"]


def bet_json(b: Bet) -> dict:
    return {
        "id": b.id,
        "kind": b.kind,
        "mode": b.mode,
        "stake": b.stake,
        "odds": b.odds,
        "status": b.status,
        "payout": b.payout,
        "profit": round(b.payout - b.stake, 2) if b.status != "open" else None,
        "model_ev": b.model_ev,
        "model": b.model,
        "clv": b.legs[0].clv if len(b.legs) == 1 else None,
        "placed_at": b.placed_at.isoformat(),
        "settled_at": b.settled_at.isoformat() if b.settled_at else None,
        "legs": [
            {
                "match_id": lg.match_id,
                "home": _short(lg.match.home_id),
                "away": _short(lg.match.away_id),
                "league": lg.match.league,
                "kickoff": lg.match.kickoff.isoformat(),
                "market": lg.market,
                "selection": lg.selection,
                "line": lg.line,
                "odds": lg.odds,
                "model_prob": lg.model_prob,
                "market_prob": lg.market_prob,
                "result": lg.result,
                "score": f"{lg.match.home_goals}-{lg.match.away_goals}" if lg.result else None,
            }
            for lg in b.legs
        ],
    }


def user_stats(s: Session, user: User) -> dict:
    bets = s.scalars(select(Bet).where(Bet.user_id == user.id).order_by(Bet.placed_at)).all()
    from .. import desk

    own = desk.limits(s, user)
    out = {
        "name": user.name,
        "bankroll": user.bankroll,
        "starting_bankroll": settings.starting_bankroll,
        "stake_limit": stake_limit(user, own.max_stake),
        "daily_loss_limit": own.daily_loss,
        "break_until": own.break_until.isoformat() + "Z"
        if own.break_until and own.break_until > utcnow()
        else None,
        "lost_last_24h": round(losses_today(s, user), 2),
    }
    for mode in ("live", "replay"):
        mb = [b for b in bets if b.mode == mode]
        settled = [b for b in mb if b.status != "open"]
        staked = sum(b.stake for b in settled)
        profit = sum(b.payout - b.stake for b in settled)
        evs = [b.model_ev for b in mb if b.model_ev is not None]
        clv = [b.legs[0].clv for b in settled if len(b.legs) == 1 and b.legs[0].clv is not None]
        out[mode] = {
            "bets": len(mb),
            "open": len(mb) - len(settled),
            "settled": len(settled),
            "staked": round(staked, 2),
            "profit": round(profit, 2),
            "roi": profit / staked if staked else None,
            "won": sum(1 for b in settled if b.payout > b.stake),
            "avg_model_ev": sum(evs) / len(evs) if evs else None,
            "clv": {"n": len(clv), "mean": sum(clv) / len(clv), "beat": sum(c > 0 for c in clv) / len(clv)}
            if clv
            else None,
        }
    cum, curve = 0.0, []
    for b in sorted([b for b in bets if b.settled_at], key=lambda b: b.settled_at):
        cum += b.payout - b.stake
        curve.append({"t": b.settled_at.isoformat(), "pnl": round(cum, 2), "mode": b.mode})
    out["pnl_curve"] = curve
    return out


def leaderboard(s: Session, mode: str = "live", min_bets: int = 1) -> list[dict]:
    rows = []
    for u in s.scalars(select(User)).all():
        settled = [b for b in u.bets if b.mode == mode and b.status != "open"]
        if len(settled) < min_bets:
            continue
        staked = sum(b.stake for b in settled)
        profit = sum(b.payout - b.stake for b in settled)
        rows.append(
            {
                "name": u.name,
                "bets": len(settled),
                "staked": round(staked, 2),
                "profit": round(profit, 2),
                "roi": profit / staked if staked else 0.0,
                # credits from this mode only: replay winnings never show on the live table
                "bankroll": round(settings.starting_bankroll + profit, 2),
            }
        )
    return sorted(rows, key=lambda r: -r["profit"])
