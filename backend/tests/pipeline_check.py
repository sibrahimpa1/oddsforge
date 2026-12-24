"""Run after `oddsforge all` on the bundled data: the API is ready, and the headline results hold."""

import json

from fastapi.testclient import TestClient

from oddsforge.api import app
from oddsforge.config import settings


def main() -> None:
    c = TestClient(app)
    assert c.get("/api/ready").status_code == 200
    assert len(c.get("/api/matches/upcoming").json()["upcoming"]) >= 5

    r = json.loads((settings.reports_dir / "backtest.json").read_text())
    m = r["mls"]["models"]
    model, market = m["xg_blend_context"]["log_loss"], m["market_pinnacle_close"]["log_loss"]
    assert market < model < m["goals_only"]["log_loss"], (market, model)
    assert abs(model - 1.0375) < 0.002 and abs(market - 1.0236) < 0.0005
    honest = r["mls"]["leakage_audit"]["walk_forward"]["betting"]["roi"]
    leaky = r["mls"]["leakage_audit"]["in_sample_leak"]["betting"]["roi"]
    assert honest < 0 < leaky

    day = c.get("/api/replay/matchdays", params={"season": "2025"}).json()[-1]
    assert not day["revealed"]
    for x in c.get("/api/replay/day", params={"day": day["day"]}).json()["matches"]:
        assert x["score"] is None and x["prediction"]
    print("pipeline ok:", round(model, 4), "model,", round(market, 4), "market")


if __name__ == "__main__":
    main()
