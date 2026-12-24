"""The models a player can put in charge of their desk."""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ModelSpec:
    key: str
    league: str
    name: str
    about: str


MODELS = {
    m.key: m
    for m in [
        ModelSpec(
            "mls_v1", "MLS", "xG and context", "xG ratings adjusted for travel, rest, altitude and turf"
        ),
        ModelSpec("mls_xg", "MLS", "xG ratings", "Ratings on 60% xG and 40% goals, nothing else"),
        ModelSpec("mls_goals", "MLS", "Goals only", "Ratings on goals scored and conceded"),
        ModelSpec("mls_cal", "MLS", "Calibrated", "xG and context, corrected with earlier seasons"),
        ModelSpec("mls_blend", "MLS", "Market blend", "xG and context averaged with the bookmaker price"),
        ModelSpec("epl_v1", "EPL", "Goals only", "Ratings on goals scored and conceded"),
        ModelSpec("epl_cal", "EPL", "Calibrated", "Goals only, corrected with earlier seasons"),
        ModelSpec("epl_blend", "EPL", "Market blend", "Goals only averaged with the bookmaker price"),
    ]
}
DEFAULT_MODEL = {"MLS": "mls_v1", "EPL": "epl_v1"}
HOLDOUT_FROM = {"MLS": "2019", "EPL": "2019-20"}


def for_league(league: str) -> list[ModelSpec]:
    return [m for m in MODELS.values() if m.league == league]
