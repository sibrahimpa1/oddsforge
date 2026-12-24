"""What-if pricing: change the assumptions of one match and re-price every market from them.

The steps run in the same order as the model itself, so a scenario with no changes gives exactly the
model's own price, and each step reports what it did to both teams' expected goals.

- rest, altitude, turf, knockout: the context model is asked again with the changed inputs
- neutral venue: the home advantage of the ratings is removed
- absences: the lineup module (upcoming MLS matches only, no dated player data for old ones)
- goals up or down, team up or down: the player's own judgement, nothing in the data behind it
- market weight: average with the goals implied by the bookmaker's 1X2 price
"""

from __future__ import annotations

import math

import numpy as np
from pydantic import BaseModel, ConfigDict, Field
from scipy.optimize import brentq
from sqlalchemy.orm import Session

from .db import KV, Match
from .markets.derive import asian_breakdown, ev_from_breakdown, one_x_two, total_breakdown
from .model.calibrate import Calibration, pool
from .model.context import FEATURES, _alt, side_matrix
from .model.dixon_coles import score_matrix
from .model.engine import ContextModel
from .service import (
    absences,
    as_prediction,
    context_frame,
    data_stamp,
    live_model,
    market_view,
    price_board,
    rates,
    season_context,
    value_rows,
)
from .teams import get_team


class Inputs(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    absent: list[str] = Field(default_factory=list, max_length=22)
    rest_home: int | None = Field(default=None, ge=2, le=14)
    rest_away: int | None = Field(default=None, ge=2, le=14)
    neutral: bool = False
    altitude_m: int | None = Field(default=None, ge=0, le=3000)
    turf: bool | None = None
    knockout: bool | None = None
    goals_pct: float = Field(default=0, ge=-40, le=40)
    home_pct: float = Field(default=0, ge=-50, le=50)
    away_pct: float = Field(default=0, ge=-50, le=50)
    market_weight: float = Field(default=0, ge=0, le=1)

    @property
    def touches_context(self) -> bool:
        return self.neutral or any(
            v is not None for v in (self.rest_home, self.rest_away, self.altitude_m, self.turf, self.knockout)
        )


CONTEXT_MODELS = {"mls_v1", "mls_cal", "mls_blend"}


def _context_model(s: Session, m: Match, mode: str, model: str) -> tuple[ContextModel | None, object]:
    if model not in CONTEXT_MODELS:
        return None, None
    frame = context_frame(m.league, data_stamp(s, m.league))
    if m.id not in frame.index:
        return None, None
    if mode == "live":
        lm = live_model(s, m.league)
        cm = lm.context if lm else None
    else:
        cm = season_context(s, m)
    return cm, frame.loc[[m.id]]


def _changed(row, x: Inputs, m: Match):
    row = row.copy()

    def put(name, home=None, away=None):
        if home is not None:
            row[f"h_{name}"] = float(home)
        if away is not None:
            row[f"a_{name}"] = float(away)

    put("rest_own", x.rest_home, x.rest_away)
    put("rest_opp", x.rest_away, x.rest_home)
    if x.turf is not None:
        put("venue_turf", x.turf, x.turf)
    if x.knockout is not None:
        put("knockout", x.knockout, x.knockout)
    if x.altitude_m is not None:
        alt = _alt(x.altitude_m)
        put("venue_altitude", alt, alt)
        low = [(t := get_team(i)) is not None and _alt(t.altitude_m) == 0 for i in (m.home_id, m.away_id)]
        put("altitude_unaccustomed", alt if low[0] and x.neutral else 0.0, alt if low[1] else 0.0)
    if x.neutral:
        put("is_home", 0)
    return row


def current_context(s: Session, m: Match, mode: str, model: str) -> dict:
    """Which controls work for this match, and what the model assumes now."""
    cm, row = _context_model(s, m, mode, model)
    r = rates(s, m, mode, model) or {}
    out = {
        "context": cm is not None,
        "neutral": r.get("home_adv") is not None,
        "lineups": mode == "live" and m.league == "MLS",
        "market": market_view(m, mode, r.get("rho", -0.05)) is not None,
    }
    if cm is not None:
        t = get_team(m.home_id)
        out["now"] = {
            "rest_home": round(float(row["h_rest_own"].iloc[0])),
            "rest_away": round(float(row["a_rest_own"].iloc[0])),
            "altitude_m": t.altitude_m if t else 0,
            "turf": bool(row["h_venue_turf"].iloc[0]),
            "knockout": bool(row["h_knockout"].iloc[0]),
        }
    return out


def _ev(mat: np.ndarray, market: str, sel: str, line: float | None, price: float) -> float:
    if market == "1x2":
        return one_x_two(mat)[sel] * price - 1
    bd = asian_breakdown(mat, line, sel) if market == "ah" else total_breakdown(mat, line, sel)
    return ev_from_breakdown(bd, price)


def breakeven(lh: float, la: float, rho: float, row: dict) -> dict | None:
    """The smallest change in expected goals that takes this selection's EV to zero. For a team it is a
    shift between the two sides with the total kept, for a total or a draw it is more or fewer goals."""
    gap = row["market"] == "ah" or (row["market"] == "1x2" and row["selection"] != "draw")

    def at(x: float) -> tuple[float, float]:
        if not gap:
            return lh * math.exp(x), la * math.exp(x)
        total = lh + la
        share = 1 / (1 + math.exp(-(math.log(lh / la) + x)))
        return total * share, total * (1 - share)

    def f(x: float) -> float:
        h, a = at(x)
        return _ev(score_matrix(h, a, rho), row["market"], row["selection"], row["line"], row["price"])

    xs = np.linspace(-1.2, 1.2, 49)
    vals = [f(x) for x in xs]
    roots = [
        brentq(f, xs[i], xs[i + 1], xtol=1e-4)
        for i in range(len(xs) - 1)
        if (vals[i] <= 0) != (vals[i + 1] <= 0)
    ]
    if not roots:
        return None
    h, a = at(min(roots, key=abs))
    return {
        "kind": "gap" if gap else "goals",
        "home": h,
        "away": a,
        "shift": (h - lh) if gap else (h + a - lh - la),
    }


def run(s: Session, m: Match, mode: str, model: str, x: Inputs) -> dict | None:
    r = rates(s, m, mode, model)
    if r is None:
        return None
    base = as_prediction(dict(r))
    can = current_context(s, m, mode, model)
    ignored = []
    steps = []

    def step(key: str, lh: float, la: float) -> None:
        steps.append({"key": key, "home": float(lh), "away": float(la)})

    lh, la = r["base_lh"], r["base_la"]
    if x.neutral and r["home_adv"] is not None:
        lh *= math.exp(-r["home_adv"])
    elif x.neutral:
        ignored.append("neutral")
    step("ratings", lh, la)

    cm, row = _context_model(s, m, mode, model)
    if cm is not None:
        row = _changed(row, x, m) if x.touches_context else row
        lh *= float(cm.multiplier(side_matrix(row, "h"))[0])
        la *= float(cm.multiplier(side_matrix(row, "a"))[0])
        step("context", lh, la)
        r["context"] = _contributions(cm, row)
    elif x.touches_context:
        ignored += [
            k
            for k in ("rest_home", "rest_away", "altitude_m", "turf", "knockout")
            if getattr(x, k) is not None
        ]

    # whatever else the model does (calibration, blend) is replayed exactly, on the changed rates
    lh, la, extra = _model_tail(s, m, mode, model, r, lh, la, x)
    if extra:
        step(extra, lh, la)

    lineup = None
    if x.absent and can["lineups"]:
        lh, la, lineup = absences(m, x.absent, lh, la)
        step("absences", lh, la)
    elif x.absent:
        ignored.append("absent")
    if x.goals_pct:
        lh, la = lh * (1 + x.goals_pct / 100), la * (1 + x.goals_pct / 100)
        step("goals", lh, la)
    if x.home_pct or x.away_pct:
        lh, la = lh * (1 + x.home_pct / 100), la * (1 + x.away_pct / 100)
        step("judgement", lh, la)
    mv = market_view(m, mode, r["rho"])
    if x.market_weight and mv:
        lh, la = pool(lh, la, mv["home"], mv["away"], 1 - x.market_weight)
        step("market", lh, la)
    elif x.market_weight:
        ignored.append("market_weight")

    r["lh"], r["la"] = float(np.clip(lh, 0.05, 6)), float(np.clip(la, 0.05, 6))
    changed = as_prediction(r, lineup)
    board = price_board(m, mode, s)
    before = {(v["market"], v["selection"], v["line"]): v for v in value_rows(base, board)}
    rows = []
    for v in value_rows(changed, board):
        b = before[(v["market"], v["selection"], v["line"])]
        rows.append(
            {
                **v,
                "base_prob": b["model_prob"],
                "base_ev": b["ev"],
                "base_verdict": b["verdict"],
                "breakeven": breakeven(r["lh"], r["la"], r["rho"], v) if v["book"] != "house" else None,
            }
        )
    public = {k: v for k, v in changed.items() if not k.startswith("_")}
    return {
        "model": public,
        "base": {
            "home": base["lam_h"],
            "away": base["lam_a"],
            "p": base["ladder"]["1x2"],
            "totals": base["ladder"]["totals"],
            "asian_handicap": base["ladder"]["asian_handicap"],
        },
        "market": mv,
        "steps": steps,
        "rows": rows,
        "ignored": ignored,
        "controls": can,
    }


def _model_tail(s, m, mode, model, r, lh, la, x) -> tuple[float, float, str | None]:
    if model not in ("mls_cal", "mls_blend", "epl_cal", "epl_blend"):
        return lh, la, None
    changed = x.neutral or x.touches_context
    if mode == "live":
        v = live_model(s, m.league).variants.get(model, {})
        if "calibration" in v:
            lh, la = Calibration(**v["calibration"]).apply(lh, la)
        elif "weight" in v and (mv := market_view(m, mode, r["rho"])):
            lh, la = pool(lh, la, mv["home"], mv["away"], v["weight"])
    elif not changed:
        lh, la = r["lh"], r["la"]  # stored result of the walk-forward run
    else:
        # the stored run gives this match's correction; carry it over to the changed rates
        plain = rates(s, m, mode, {"MLS": "mls_v1", "EPL": "epl_v1"}[m.league])
        kv = s.get(KV, f"blend_weights:{m.league}")
        w = (kv.value.get(m.season, 1.0) if kv else 1.0) if model.endswith("blend") else 1.0
        lh = r["lh"] * (lh / plain["lh"]) ** w
        la = r["la"] * (la / plain["la"]) ** w
    return float(lh), float(la), "calibration" if model.endswith("cal") else "blend"


def _contributions(cm: ContextModel, row) -> dict:
    xh, xa = side_matrix(row, "h"), side_matrix(row, "a")
    ch, ca = cm.contributions(xh)[0], cm.contributions(xa)[0]
    return {
        f: {
            "home": float(ch[i]),
            "away": float(ca[i]),
            "value_home": float(xh[0, i]),
            "value_away": float(xa[0, i]),
        }
        for i, f in enumerate(FEATURES)
    }
