"""Two challengers to the main model, both built on the goal scale.

Changing 1X2 probabilities directly would break their link to handicaps and totals, so both work on
the two expected-goal rates that feed the score matrix.

Calibration:

    level' = level + a          (all goals up or down)
    gap'   = b * gap + h        (shrink the distance between the teams, shift home advantage)

with level = log sqrt(lh * la) and gap = log(lh / la). Three numbers, fitted by Poisson likelihood
on out-of-sample predictions of earlier seasons only.

Blend: a weighted average, in log goals, of the model's rates and the rates implied by the no-vig 1X2
price at decision time. The weight comes from earlier seasons only. A blend forecasts better than the
model alone because the market knows things the model does not; for the same reason it finds less value.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd
from scipy.optimize import minimize

from .dixon_coles import fit_rho, lambdas_from_1x2, outcome_probs, score_matrix

MIN_MATCHES = 700


@dataclass(frozen=True)
class Calibration:
    a: float = 0.0
    b: float = 1.0
    h: float = 0.0

    def apply(self, lh, la):
        level, gap = (np.log(lh) + np.log(la)) / 2 + self.a, self.b * (np.log(lh) - np.log(la)) + self.h
        return np.exp(level + gap / 2), np.exp(level - gap / 2)

    def to_dict(self) -> dict:
        return asdict(self)


def fit_calibration(lh, la, hg, ag, prior_weight: float = 40.0) -> Calibration:
    lh, la, hg, ag = (np.asarray(x, float) for x in (lh, la, hg, ag))
    level, gap = (np.log(lh) + np.log(la)) / 2, np.log(lh) - np.log(la)

    def loss(x):
        a, b, h = x
        eh = level + a + (b * gap + h) / 2
        ea = level + a - (b * gap + h) / 2
        return (np.exp(eh) - hg * eh + np.exp(ea) - ag * ea).sum() + prior_weight * (
            a * a + (b - 1) ** 2 + h * h
        )

    x = minimize(loss, np.array([0.0, 1.0, 0.0]), method="BFGS").x
    return Calibration(float(x[0]), float(np.clip(x[1], 0.2, 1.5)), float(x[2]))


def calibrate_walk_forward(wf: pd.DataFrame) -> pd.DataFrame:
    """Recalibrate each season with parameters fitted on the seasons before it."""
    parts = []
    for season in sorted(wf.season.unique()):
        now = wf[wf.season == season].copy()
        past = wf[(wf.season < season) & wf.hg.notna()]
        if len(past) >= MIN_MATCHES:
            cal = fit_calibration(past.lh, past.la, past.hg, past.ag)
            plh, pla = cal.apply(past.lh, past.la)
            now["rho"] = fit_rho(plh, pla, past.hg, past.ag)
            now["lh"], now["la"] = cal.apply(now.lh, now.la)
            pr = [
                outcome_probs(score_matrix(a, b, r)) for a, b, r in zip(now.lh, now.la, now.rho, strict=True)
            ]
            now[["p_home", "p_draw", "p_away"]] = np.array(pr)
        parts.append(now)
    return pd.concat(parts).sort_values("kickoff").reset_index(drop=True)


BLEND_GRID = [round(x / 20, 2) for x in range(0, 21)]


def pool(lh, la, mlh, mla, weight: float):
    """Log-linear average; `weight` is the model's share."""
    w = weight
    return np.exp(w * np.log(lh) + (1 - w) * np.log(mlh)), np.exp(w * np.log(la) + (1 - w) * np.log(mla))


def _log_loss(lh, la, rho, hg, ag) -> float:
    out = 0.0
    for a, b, r, h, g in zip(lh, la, rho, hg, ag, strict=True):
        p = outcome_probs(score_matrix(a, b, r))
        out -= np.log(max(p[0 if h > g else 1 if h == g else 2], 1e-12))
    return out / max(len(lh), 1)


def fit_blend(past: pd.DataFrame) -> float:
    """Model weight with the lowest log-loss. `past` has lh, la, rho, mlh, mla, hg, ag."""
    if len(past) < MIN_MATCHES:
        return 0.5
    past = past.tail(2500)
    scores = {}
    for w in BLEND_GRID[::2]:
        lh, la = pool(past.lh, past.la, past.mlh, past.mla, w)
        scores[w] = _log_loss(lh, la, past.rho, past.hg, past.ag)
    return min(scores, key=scores.get)


def blend_walk_forward(wf: pd.DataFrame, market: dict[int, list[float]]) -> tuple[pd.DataFrame, dict]:
    """Blend every match that has a market price; the others keep the model's own rates."""
    out = wf.copy()
    rates = {
        r.id: lambdas_from_1x2(market[r.id][0], market[r.id][2], r.rho)
        for r in wf.itertuples(index=False)
        if r.id in market
    }
    out["mlh"] = [rates.get(i, (np.nan, np.nan))[0] for i in out.id]
    out["mla"] = [rates.get(i, (np.nan, np.nan))[1] for i in out.id]
    weights, parts = {}, []
    for season in sorted(out.season.unique()):
        now = out[out.season == season].copy()
        w = fit_blend(out[(out.season < season) & out.hg.notna() & out.mlh.notna()])
        weights[season] = w
        has = now.mlh.notna()
        lh, la = pool(now.lh[has], now.la[has], now.mlh[has], now.mla[has], w)
        now.loc[has, "lh"], now.loc[has, "la"] = lh, la
        pr = [outcome_probs(score_matrix(a, b, r)) for a, b, r in zip(now.lh, now.la, now.rho, strict=True)]
        now[["p_home", "p_draw", "p_away"]] = np.array(pr)
        parts.append(now)
    weights["latest"] = fit_blend(out[out.hg.notna() & out.mlh.notna()])
    return pd.concat(parts).sort_values("kickoff").reset_index(drop=True), weights
