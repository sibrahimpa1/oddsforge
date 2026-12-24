"""Data files for the static demo (web/demo): what the pipeline computed, cut into small JSON files.

The demo has no server, so a TypeScript port of the read and betting side answers the same requests in
the browser. It never fits anything: ratings, context models, predictions and prices all come from here.
`tests/demo_cases.py` records what the API answers on the same database, and `web/demo/parity.test.ts`
checks that the port answers the same.
"""

from __future__ import annotations

import json
import re
import shutil
from collections import defaultdict
from pathlib import Path

import pandas as pd
from sqlalchemy import select
from sqlalchemy.orm import Session, selectinload

from . import api, lab, service
from .clock import desk_now, snapshot_time
from .config import settings
from .db import KV, Match, OddsQuote, Prediction, session
from .model.context import FEATURES
from .model.lineup import team_player_values
from .registry import DEFAULT_MODEL, HOLDOUT_FROM, MODELS, for_league
from .teams import get_team

KM_EDGES = [800, 2000, 3200]


def num(x: float | None) -> float | None:
    """Ten significant digits: enough for the port to agree with the API, half the size."""
    return None if x is None else float(f"{x:.10g}")


def iso(t) -> str:
    return t.isoformat()


def trees(model: str) -> list[list]:
    """A LightGBM text model as [feature, threshold, left, right, node count, leaf value, leaf count]."""
    out = []
    for block in model.split("\nTree=")[1:]:
        f = dict(re.findall(r"^(\w+)=(.*)$", block, re.M))
        # bit 1 is a categorical split, bits 3 and 4 say how a missing value is treated
        if any(int(d) & ~2 for d in f.get("decision_type", "").split()):
            raise ValueError("the demo only knows plain numeric splits")
        col = {k: [float(x) for x in f.get(k, "").split()] for k in ("threshold", "leaf_value")}
        whole = {
            k: [int(x) for x in f.get(k, "").split()]
            for k in ("split_feature", "left_child", "right_child", "internal_count", "leaf_count")
        }
        out.append(
            [
                whole["split_feature"],
                col["threshold"],
                whole["left_child"],
                whole["right_child"],
                whole["internal_count"],
                col["leaf_value"],
                whole["leaf_count"],
            ]
        )
    return out


def _context_rows(frame: pd.DataFrame, ids: list[int]) -> list:
    cols = [f"{side}_{f}" for side in "ha" for f in FEATURES]
    known = frame.reindex(ids)[cols].to_numpy(float).tolist()
    return [r if i in frame.index else None for i, r in zip(ids, known, strict=True)]


def _quote(q: OddsQuote | None) -> list | None:
    return [q.book, q.line, q.price_a, q.price_b, q.price_c] if q else None


def _match_row(m: Match, stages: list[str], venues: list[str]) -> list:
    def ix(names: list[str], x: str) -> int:
        if x not in names:
            names.append(x)
        return names.index(x)

    row = [m.id, iso(m.kickoff), m.home_id, m.away_id, m.home_goals, m.away_goals, m.home_xg, m.away_xg]
    row += [
        m.status,
        int(m.knockout),
        ix(stages, m.stage),
        ix(venues, m.venue),
        m.ht_home,
        m.ht_away,
        m.events,
    ]
    return row


def _season(s: Session, league: str, season: str, ms: list[Match], frame: pd.DataFrame | None) -> dict:
    ids = [m.id for m in ms]
    stages, venues, rows = [], [], []
    for m in ms:
        timing = service.replay_timing(m)
        at = [q for q in m.odds if q.timing == timing]
        board, close = [], []
        for market in ("1x2", "ah", "ou"):
            by_book = {q.book: q for q in at if q.market == market}
            book = next((b for b in service.REPLAY_BOOKS if b in by_book), None)
            board.append(_quote(by_book.get(book)))
            sharp = (q for q in m.odds if (q.market, q.timing, q.book) == (market, "close", "pinnacle"))
            close.append(_quote(next(sharp, None)))
        rows.append([*_match_row(m, stages, venues), timing, board, close])
    preds: dict[str, dict[int, Prediction]] = defaultdict(dict)
    for p in s.scalars(select(Prediction).where(Prediction.match_id.in_(ids))):
        preds[p.model][p.match_id] = p
    models = {}
    for key, by_id in preds.items():
        rhos = {p.rho for p in by_id.values()}
        if len(rhos) != 1:
            raise ValueError(f"{key} {season}: expected one rho per season")
        models[key] = {
            "rho": rhos.pop(),
            "rows": [
                [*(num(x) for x in (p.lam_h, p.lam_a, p.base_lam_h, p.base_lam_a, p.features["home_adv"]))]
                if (p := by_id.get(i))
                else None
                for i in ids
            ],
        }
    plain = preds.get(DEFAULT_MODEL[league], {})
    cm = s.get(KV, f"context:{league}:{season}")
    weights = s.get(KV, f"blend_weights:{league}")
    return {
        "league": league,
        "season": season,
        "stages": stages,
        "venues": venues,
        "matches": rows,
        "as_of": [iso(plain[i].as_of) if i in plain else None for i in ids],
        "models": models,
        "context": _context_rows(frame, ids) if frame is not None else None,
        "trees": trees(cm.value["model"]) if cm and cm.value.get("model") else None,
        "blend_weight": weights.value.get(season, 1.0) if weights else 1.0,
        "profile": api._profile(s, ms[0]).__dict__,
    }


def _live(s: Session, ms: list[Match], frame: pd.DataFrame) -> dict:
    v = s.get(KV, "live_model:MLS").value
    stages, venues, rows = [], [], []
    for m in ms:
        quotes = [
            [q.market, *_quote(q), iso(q.captured_at)]
            for q in service._latest_quotes(m, "live")
            if q.captured_at
        ]
        rows.append([*_match_row(m, stages, venues), quotes])
    teams = sorted({t for m in ms for t in (m.home_id, m.away_id)})
    return {
        "league": "MLS",
        "season": ms[0].season,
        "stages": stages,
        "venues": venues,
        "matches": rows,
        "as_of": v["as_of"],
        "rho": v["rho"],
        "ratings": v["ratings"],
        "variants": v["variants"],
        "trees": trees(v["context_model"]),
        "context": _context_rows(frame, [m.id for m in ms]),
        "profile": api._profile(s, ms[0]).__dict__,
        "players": {
            t: [
                [
                    *(p.player_id, p.name, p.position, p.minutes, p.minutes_share),
                    *(p.attack_loss, p.defence_loss, p.gk_loss, p.replacement),
                ]
                for p in team_player_values(t)
            ]
            for t in teams
        },
    }


def _lab(s: Session, league: str) -> tuple[dict, dict[str, list]]:
    """Every finished match with a prediction: what each model said, the sharp close and the segments."""
    df = lab.table(s, league)
    keys = [m.key for m in for_league(league)]
    df = df[df[f"{DEFAULT_MODEL[league]}:home"].notna()]
    ids = [int(i) for i in df.index]
    lam = {
        (p.match_id, p.model): p
        for p in s.scalars(select(Prediction).join(Match).where(Match.league == league))
    }
    quotes = s.scalars(
        select(OddsQuote)
        .join(Match)
        .where(
            Match.league == league,
            OddsQuote.market == "1x2",
            OddsQuote.book == "pinnacle",
            OddsQuote.timing == "close",
        )
    )
    close = {q.match_id: [q.price_a, q.price_b, q.price_c] for q in quotes}
    seasons = sorted(df.season.unique())
    rho = {k: [lam[next(i for i in ids if df.season[i] == x), k].rho for x in seasons] for k in keys}
    return {
        "seasons": seasons,
        "season": [seasons.index(x) for x in df.season],
        "id": ids,
        "kickoff": [iso(t) for t in df.kickoff],
        "goals": [[int(h), int(a)] for h, a in zip(df.hg, df.ag, strict=True)],
        "knockout": [int(x) for x in df.knockout],
        "km": [sum(x > e for e in KM_EDGES) for x in df.km] if league == "MLS" else None,
        "close": [close.get(i) for i in ids],
        "rho": rho,
    }, {k: [[num(lam[i, k].lam_h), num(lam[i, k].lam_a)] for i in ids] for k in keys}


def _staking_prices(s: Session, league: str, market: str) -> dict:
    """Holdout prices a betting rule can take, and the sharp close they are compared with."""
    timing = "open" if league == "EPL" else "close"
    out: dict[str, dict[int, list]] = {b: {} for b in ("pinnacle", "avg", "best", "after")}
    for q in s.scalars(
        select(OddsQuote)
        .join(Match)
        .where(
            Match.league == league,
            Match.season >= HOLDOUT_FROM[league],
            OddsQuote.market == market,
            OddsQuote.book.in_(["pinnacle", "avg", "best"]),
        )
        .order_by(OddsQuote.match_id, OddsQuote.id)
    ):
        row = [q.price_a, q.price_b, q.price_c] if market == "1x2" else [q.line, q.price_a, q.price_b]
        if q.timing == timing:
            out[q.book][q.match_id] = row
        elif q.timing == "close" and q.book == "pinnacle":
            out["after"][q.match_id] = row
    return out


def _write(path: Path, value) -> None:
    path.write_text(json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False) + "\n")


def export(out: Path) -> None:
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    with session() as s:
        now = desk_now(s)
        ms = list(
            s.scalars(select(Match).options(selectinload(Match.odds)).order_by(Match.kickoff, Match.id))
        )
        frame = service.context_frame("MLS", service.data_stamp(s, "MLS"))
        live = [m for m in ms if m.status != "final"]
        done: dict[tuple, list[Match]] = defaultdict(list)
        for m in ms:
            if m.status == "final":
                done[m.league, m.season].append(m)
        if any(m.league != "MLS" or m.status != "scheduled" or m.kickoff <= now for m in live):
            raise ValueError("the demo needs the bundled snapshot: run with ODDSFORGE_OFFLINE=1")
        _write(out / "live.json", _live(s, live, frame))
        index = []
        for (league, season), rows in done.items():
            name = f"{league}-{season}"
            _write(out / f"{name}.json", _season(s, league, season, rows, frame if league == "MLS" else None))
            days = [service.local_day(m) for m in rows]
            ids: list[list[int]] = []
            for i in sorted(m.id for m in rows):
                if ids and ids[-1][1] == i - 1:
                    ids[-1][1] = i
                else:
                    ids.append([i, i])
            index.append({"league": league, "season": season, "days": [min(days), max(days)], "ids": ids})
        for league in DEFAULT_MODEL:
            _write(
                out / f"results-{league}.json",
                [
                    [
                        m.id,
                        iso(m.kickoff),
                        m.home_id,
                        m.away_id,
                        m.home_goals,
                        m.away_goals,
                        m.home_xg,
                        m.away_xg,
                    ]
                    for m in ms
                    if m.league == league and m.status == "final"
                ],
            )
            base, by_model = _lab(s, league)
            _write(out / f"lab-{league}.json", base)
            for model, rows in by_model.items():
                _write(out / f"lab-{model}.json", rows)
            for market in ("1x2",) if league == "MLS" else ("1x2", "ah", "ou"):
                _write(out / f"prices-{league}-{market}.json", _staking_prices(s, league, market))
        teams = {}
        for t in sorted({t for m in ms for t in (m.home_id, m.away_id)}):
            x = get_team(t)
            teams[t] = {**service.team_label(t), "altitude_m": x.altitude_m if x else None}
        report = json.loads((settings.reports_dir / "backtest.json").read_text())
        for k in ("generated_at", "runtime_seconds"):  # so the same data always gives the same files
            report.pop(k, None)
        _write(out / "backtest.json", report)
        _write(out / "ratings.json", service.ratings_table(s))
        _write(
            out / "core.json",
            {
                "now": iso(now),
                "snapshot": iso(snapshot_time(s) or now),
                "seasons": index,
                "replay": {x: api.replay_seasons(x, s) for x in DEFAULT_MODEL},
                "latest": [
                    [m.id, iso(m.kickoff), m.home_id, m.away_id, m.home_goals, m.away_goals]
                    for m in service.latest_results(s)
                ],
                "teams": teams,
                "models": [[m.key, m.league, m.name, m.about] for m in MODELS.values()],
                "default_model": DEFAULT_MODEL,
                "holdout_from": HOLDOUT_FROM,
                "rules": {
                    "starting_bankroll": settings.starting_bankroll,
                    "max_stake_fraction": settings.max_stake_fraction,
                    "max_stake_abs": settings.max_stake_abs,
                    "daily_loss_limit": settings.daily_loss_limit,
                    "max_acca_legs": settings.max_acca_legs,
                    "max_price_age_hours": settings.max_price_age_hours,
                },
            },
        )
