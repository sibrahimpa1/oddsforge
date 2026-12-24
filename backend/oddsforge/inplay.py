"""In-play prices: the pregame goal rates, the clock, the score and red cards.

Goals still to come are Poisson with the pregame rate times the share of the match left, times a
score-state effect (teams that trail score more, teams that lead score less than their pregame rate
says, or the reverse if the lead shows they were underrated). Both the first-half share of goals and
the state effects are measured on Premier League half-time scores of earlier seasons; the walk-forward
test of that is in `evaluate`. Half-time scores are the only in-play data in the free sources, so the
clock inside a half is assumed to run evenly.

Red cards: the sources have no card minutes to fit on, so the published estimate of Vecer, Kopriva and
Ichiba (2009) is used: 2/3 of the usual rate for the team that is short, 5/4 for the other one.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass

import numpy as np
import pandas as pd

from .backtest import metrics as M
from .model.dixon_coles import outcome_probs, score_matrix

RED_OWN, RED_OPP = 2 / 3, 5 / 4
SHRINK_GOALS = 60.0


@dataclass(frozen=True)
class Profile:
    first_half: float = 0.45
    lead: float = 1.0
    level: float = 1.0
    trail: float = 1.0
    n: int = 0

    def left(self, minute: float) -> float:
        """Share of a match's goals still to come."""
        t = float(np.clip(minute, 0, 90))
        if t <= 45:
            return self.first_half * (1 - t / 45) + 1 - self.first_half
        return (1 - self.first_half) * (90 - t) / 45

    def state(self, own: int, opp: int, minute: float) -> float:
        full = self.lead if own > opp else self.trail if own < opp else self.level
        # measured from half-time on; before that the effect builds up from kickoff
        return float(full ** min(1.0, max(0.0, minute) / 45))


def fit_profile(rows: pd.DataFrame) -> Profile:
    """rows: lh, la (pregame, out of sample), hg, ag, ht_h, ht_a."""
    r = rows.dropna(subset=["ht_h", "ht_a", "hg", "ag"])
    if len(r) < 300:
        return Profile()
    share = float((r.ht_h + r.ht_a).sum() / (r.hg + r.ag).sum())
    lam = np.r_[r.lh, r.la] * (1 - share)
    late = np.r_[r.hg - r.ht_h, r.ag - r.ht_a]
    diff = np.r_[r.ht_h - r.ht_a, r.ht_a - r.ht_h]

    def effect(mask) -> float:
        return float((late[mask].sum() + SHRINK_GOALS) / (lam[mask].sum() + SHRINK_GOALS))

    return Profile(share, effect(diff > 0), effect(diff == 0), effect(diff < 0), len(r))


def remaining_rates(
    lh: float, la: float, p: Profile, minute: float, hg: int, ag: int, red_h: int = 0, red_a: int = 0
) -> tuple[float, float]:
    left = p.left(minute)
    rh = lh * left * p.state(hg, ag, minute) * RED_OWN**red_h * RED_OPP**red_a
    ra = la * left * p.state(ag, hg, minute) * RED_OWN**red_a * RED_OPP**red_h
    return rh, ra


def final_matrix(
    lh: float,
    la: float,
    rho: float,
    p: Profile,
    minute: float,
    hg: int,
    ag: int,
    red_h: int = 0,
    red_a: int = 0,
) -> np.ndarray:
    """Distribution of the final score. At kickoff and 0-0 it is exactly the pregame matrix."""
    rh, ra = remaining_rates(lh, la, p, minute, hg, ag, red_h, red_a)
    # the low-score correction belongs to 0-0 and fades with the time left
    rem = score_matrix(rh, ra, rho * p.left(minute) if hg == ag == 0 else 0.0)
    n = rem.shape[0] + max(hg, ag)
    out = np.zeros((n, n))
    out[hg : hg + rem.shape[0], ag : ag + rem.shape[1]] = rem
    return out


def next_goal(rh: float, ra: float) -> dict[str, float]:
    any_ = 1 - float(np.exp(-(rh + ra)))
    share = rh / (rh + ra) if rh + ra > 0 else 0.0
    return {"home": any_ * share, "none": 1 - any_, "away": any_ * (1 - share)}


def path(lh: float, la: float, rho: float, p: Profile, events: list[dict]) -> list[dict]:
    """1X2 after every minute of a finished match."""
    out = []
    for t in range(0, 91):
        past = [e for e in events if e["minute"] <= t]

        def count(kind, side, past=past):
            return sum(1 for e in past if e["kind"] == kind and e["side"] == side)

        m = final_matrix(
            lh,
            la,
            rho,
            p,
            t,
            count("goal", "home"),
            count("goal", "away"),
            count("red", "home"),
            count("red", "away"),
        )
        h, d, a = outcome_probs(m)
        out.append({"minute": t, "home": round(h, 4), "draw": round(d, 4), "away": round(a, 4)})
    return out


def evaluate(wf: pd.DataFrame, test_from: str) -> tuple[dict, dict[str, dict]]:
    """Walk-forward check at half-time: what is each price worth once the half-time score is known?
    Returns the scores and one profile per season, each fitted on earlier seasons only."""
    profiles, parts = {}, []
    for season in sorted(wf.season.unique()):
        p = fit_profile(wf[wf.season < season])
        profiles[season] = asdict(p)
        g = wf[(wf.season == season) & wf.ht_h.notna() & wf.hg.notna()]
        if season < test_from:
            continue
        for r in g.itertuples(index=False):
            h, a = int(r.ht_h), int(r.ht_a)
            flat = Profile(first_half=p.first_half)
            parts.append(
                (
                    (r.p_home, r.p_draw, r.p_away),
                    outcome_probs(final_matrix(r.lh, r.la, r.rho, flat, 45, h, a)),
                    outcome_probs(final_matrix(r.lh, r.la, r.rho, p, 45, h, a)),
                    int(M.outcome_index(r.hg, r.ag)),
                )
            )
    y = np.array([x[3] for x in parts])
    P = [np.array([x[k] for x in parts]) for k in range(3)]
    names = ("pregame_price", "score_and_clock", "with_score_state")
    scores = {
        n: {"log_loss": M.log_loss(q, y), "ece": M.summary(q, y)["ece"]}
        for n, q in zip(names, P, strict=True)
    }
    d = -np.log(P[2][np.arange(len(y)), y]) + np.log(P[1][np.arange(len(y)), y])
    half = 1.96 * d.std(ddof=1) / np.sqrt(len(d))
    latest = fit_profile(wf)
    profiles["latest"] = asdict(latest)
    return {
        "n": len(y),
        "scores": scores,
        "state_effect_delta": [float(d.mean()), float(d.mean() - half), float(d.mean() + half)],
        "profile": asdict(latest),
    }, profiles
