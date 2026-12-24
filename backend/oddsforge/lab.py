"""Model lab: how good are the stored walk-forward probabilities, where, and which model should be in
charge. Every comparison uses the same matches for all models and the market.

Promotion is decided by fixed gates on the whole holdout, never on a slice the player picked.
"""

from __future__ import annotations

import functools

import numpy as np
import pandas as pd
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .backtest import metrics as M
from .db import Match, OddsQuote, Prediction, session
from .markets.odds import devig
from .registry import DEFAULT_MODEL, HOLDOUT_FROM, MODELS, for_league
from .teams import get_team, haversine_km

OUTCOMES = ("home", "draw", "away")
MIN_SEGMENT = 40

GATE_MATCHES = 1000
GATE_ECE = 0.005
GATE_SEGMENT = 150


def _probs(cols: str, model: str) -> list[str]:
    return [f"{model}:{o}" for o in cols.split()]


@functools.lru_cache(maxsize=4)
def _table(league: str, stamp: tuple) -> pd.DataFrame:
    """One row per finished match: every model's 1X2, the no-vig Pinnacle close and the segments."""
    with session() as s:
        ms = s.execute(
            select(
                Match.id,
                Match.season,
                Match.kickoff,
                Match.home_id,
                Match.away_id,
                Match.home_goals,
                Match.away_goals,
                Match.knockout,
            ).where(Match.league == league, Match.status == "final", Match.home_goals.is_not(None))
        ).all()
        preds = s.execute(
            select(
                Prediction.match_id, Prediction.model, Prediction.p_home, Prediction.p_draw, Prediction.p_away
            )
            .join(Match, Match.id == Prediction.match_id)
            .where(Match.league == league)
        ).all()
        odds = s.execute(
            select(OddsQuote.match_id, OddsQuote.price_a, OddsQuote.price_b, OddsQuote.price_c)
            .join(Match, Match.id == OddsQuote.match_id)
            .where(
                Match.league == league,
                OddsQuote.market == "1x2",
                OddsQuote.book == "pinnacle",
                OddsQuote.timing == "close",
            )
        ).all()
    df = pd.DataFrame(
        ms, columns=["id", "season", "kickoff", "home", "away", "hg", "ag", "knockout"]
    ).set_index("id")
    p = pd.DataFrame(preds, columns=["id", "model", *OUTCOMES])
    for key, g in p.groupby("model"):
        g = g.drop_duplicates("id").set_index("id")
        for o in OUTCOMES:
            df[f"{key}:{o}"] = g[o]
    mk = {i: devig([a, b, c]) for i, a, b, c in odds if a and b and c and min(a, b, c) > 1}
    for k, o in enumerate(OUTCOMES):
        df[f"market:{o}"] = pd.Series({i: v[k] for i, v in mk.items()}, dtype=float)
    df["y"] = M.outcome_index(df.hg, df.ag)

    def km(r) -> float:
        a, b = get_team(r.home), get_team(r.away)
        return haversine_km(a.lat, a.lon, b.lat, b.lon) if a and b else np.nan

    df["km"] = [km(r) for r in df.itertuples()] if league == "MLS" else np.nan
    return df.sort_index().sort_values("kickoff", kind="stable")


def table(s: Session, league: str) -> pd.DataFrame:
    n, last, results = s.execute(
        select(func.count(Prediction.id), func.max(Prediction.id), func.count(Match.home_goals))
        .join(Match, Match.id == Prediction.match_id)
        .where(Match.league == league)
    ).one()
    return _table(league, (str(s.get_bind().url), n, last, results))


def _segments(df: pd.DataFrame, dim: str, model: str) -> pd.Series:
    if dim == "season":
        return df.season
    if dim == "favourite":
        top = df[[f"{model}:{o}" for o in OUTCOMES]].max(axis=1)
        return pd.cut(
            top, [0, 0.45, 0.55, 0.65, 1], labels=["Under 45%", "45 to 55%", "55 to 65%", "Over 65%"]
        ).astype(str)
    if dim == "month":
        return df.kickoff.dt.strftime("%m %B")
    if dim == "stage":
        return pd.Series(np.where(df.knockout, "Knockout", "Regular season"), index=df.index)
    if dim == "travel":
        return pd.cut(
            df.km,
            [-1, 800, 2000, 3200, 9999],
            labels=["Under 800 km", "800 to 2,000 km", "2,000 to 3,200 km", "Over 3,200 km"],
        ).astype(str)
    raise ValueError(dim)


def _losses(df: pd.DataFrame, model: str) -> np.ndarray:
    P = df[[f"{model}:{o}" for o in OUTCOMES]].to_numpy(float)
    return -np.log(np.clip(P[np.arange(len(df)), df.y.to_numpy()], 1e-12, 1))


def paired(a: np.ndarray, b: np.ndarray) -> dict:
    """Mean of a - b with a 95% interval. Negative: a is better."""
    d = a - b
    half = 1.96 * d.std(ddof=1) / np.sqrt(len(d)) if len(d) > 1 else 0.0
    return {"delta": float(d.mean()), "lo": float(d.mean() - half), "hi": float(d.mean() + half)}


def wilson(k: float, n: int, z: float = 1.96) -> tuple[float, float]:
    if n == 0:
        return 0.0, 1.0
    p = k / n
    mid, half = p + z * z / (2 * n), z * np.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
    return float((mid - half) / (1 + z * z / n)), float((mid + half) / (1 + z * z / n))


def _reliability(df: pd.DataFrame, model: str, outcome: str, bins: int) -> list[dict]:
    p = df[f"{model}:{outcome}"].to_numpy(float)
    hit = (df.y.to_numpy() == OUTCOMES.index(outcome)).astype(float)
    out = []
    for r in M.reliability(p, hit, bins):
        lo, hi = wilson(r["obs"] * r["n"], r["n"])
        out.append({**r, "lo": lo, "hi": hi})
    return out


def shared(df: pd.DataFrame, *models: str) -> pd.DataFrame:
    return df.dropna(subset=[f"{m}:home" for m in (*models, "market")])


def compare(
    s: Session,
    league: str,
    champion: str,
    challenger: str,
    season_from: str | None = None,
    season_to: str | None = None,
    segment: str = "season",
    only: str | None = None,
) -> dict:
    df = shared(table(s, league), champion, challenger)
    seasons = sorted(df.season.unique())
    lo, hi = season_from or HOLDOUT_FROM[league], season_to or (seasons[-1] if seasons else "")
    df = df[(df.season >= lo) & (df.season <= hi)]
    seg = _segments(df, segment, champion) if len(df) else pd.Series(dtype=str)
    rows = []
    for name in sorted(
        seg.unique(),
        key=lambda x: (x.startswith("Over"), x) if x.startswith(("Under", "Over")) else (False, x),
    ):
        g = df[seg == name]
        if name == "nan" or len(g) < 5:
            continue
        a, b, k = _losses(g, champion), _losses(g, challenger), _losses(g, "market")
        rows.append(
            {
                "name": name.split(" ", 1)[1] if segment == "month" else name,
                "key": name,
                "n": len(g),
                "champion": float(a.mean()),
                "challenger": float(b.mean()),
                "market": float(k.mean()),
                "small": len(g) < MIN_SEGMENT,
                **paired(b, a),
            }
        )
    rows.sort(
        key=lambda r: {"Under": 0}.get(r["key"].split(" ")[0], 1) if segment in ("favourite", "travel") else 0
    )
    if only is not None:
        df = df[seg == only]
    out = {
        "league": league,
        "seasons": seasons,
        "from": lo,
        "to": hi,
        "n": len(df),
        "segments": rows,
        "models": {},
    }
    if len(df) < MIN_SEGMENT:
        return out
    bins = 10 if len(df) >= 800 else 6 if len(df) >= 200 else 4
    for key in dict.fromkeys((champion, challenger, "market")):
        P = df[[f"{key}:{o}" for o in OUTCOMES]].to_numpy(float)
        m = M.summary(P, df.y.to_numpy())
        out["models"][key] = {
            "log_loss": m["log_loss"],
            "brier": m["brier"],
            "ece": m["ece"],
            "accuracy": m["accuracy"],
            "mean_pred": m["mean_pred"],
            "observed": m["observed"],
            "reliability": {o: _reliability(df, key, o, bins) for o in OUTCOMES},
        }
    out["challenger_vs_champion"] = paired(_losses(df, challenger), _losses(df, champion))
    out["champion_vs_market"] = paired(_losses(df, champion), _losses(df, "market"))
    return out


def gates(s: Session, league: str, champion: str, challenger: str) -> dict:
    """Promotion rules, always on the full holdout."""
    df = shared(table(s, league), champion, challenger)
    df = df[df.season >= HOLDOUT_FROM[league]]
    n = len(df)
    checks = [
        {
            "key": "sample",
            "label": f"At least {GATE_MATCHES:,} shared matches",
            "pass": n >= GATE_MATCHES,
            "detail": f"{n:,}",
        }
    ]
    if n < MIN_SEGMENT:
        return {"checks": checks, "pass": False, "n": n}
    a, b = _losses(df, champion), _losses(df, challenger)
    d = paired(b, a)
    y = df.y.to_numpy()
    ece = [
        M.summary(df[[f"{m}:{o}" for o in OUTCOMES]].to_numpy(float), y)["ece"]
        for m in (champion, challenger)
    ]
    worse = []
    for dim in ("season", "favourite", "stage"):
        seg = _segments(df, dim, champion)
        for name in seg.unique():
            mask = (seg == name).to_numpy()
            if mask.sum() >= GATE_SEGMENT and paired(b[mask], a[mask])["lo"] > 0:
                worse.append(name)
    counts = df.season.value_counts()
    last = max((x for x in counts.index if counts[x] >= GATE_SEGMENT), default=None)
    recent = paired(b[(df.season == last).to_numpy()], a[(df.season == last).to_numpy()]) if last else None
    checks += [
        {
            "key": "better",
            "label": "Lower log-loss, 95% interval below zero",
            "pass": d["hi"] < 0,
            "detail": f"{d['delta']:+.4f} ({d['lo']:+.4f} to {d['hi']:+.4f})",
        },
        {
            "key": "calibration",
            "label": f"Calibration error not more than {GATE_ECE} worse",
            "pass": ece[1] <= ece[0] + GATE_ECE,
            "detail": f"{ece[0]:.4f} to {ece[1]:.4f}",
        },
        {
            "key": "segments",
            "label": f"No segment of {GATE_SEGMENT}+ matches clearly worse",
            "pass": not worse,
            "detail": ", ".join(worse) if worse else "none",
        },
        {
            "key": "recent",
            "label": "Not worse in the latest season",
            "pass": recent is not None and recent["delta"] <= 0,
            "detail": f"{last}: {recent['delta']:+.4f}" if recent else "no season with enough matches",
        },
    ]
    return {"checks": checks, "pass": all(c["pass"] for c in checks), "n": n}


def league_models(league: str) -> list[dict]:
    return [
        {"key": m.key, "name": m.name, "about": m.about, "default": DEFAULT_MODEL[league] == m.key}
        for m in for_league(league)
    ]


def valid(league: str, *keys: str) -> bool:
    return all(k in MODELS and MODELS[k].league == league for k in keys)
