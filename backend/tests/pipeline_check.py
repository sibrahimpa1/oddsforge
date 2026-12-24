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
    first = c.get("/api/replay/day", params={"day": day["day"]}).json()["matches"][0]["id"]
    same = c.post(f"/api/matches/{first}/scenario", json={}).json()
    assert abs(same["model"]["lam_h"] - same["base"]["home"]) < 1e-9
    assert same["controls"]["context"]

    # the two honest answers of the model lab: calibration does not pass, the market blend does
    gates = {
        k: c.get("/api/lab/MLS/gates", params={"challenger": k}).json() for k in ("mls_cal", "mls_blend")
    }
    assert not gates["mls_cal"]["pass"] and gates["mls_blend"]["pass"], gates
    assert c.post("/api/staking", json={}).json()["best_fraction"] == 0
    ht = r["epl"]["inplay"]["scores"]
    assert ht["score_and_clock"]["log_loss"] < ht["pregame_price"]["log_loss"]

    print("pipeline ok:", round(model, 4), "model,", round(market, 4), "market")


if __name__ == "__main__":
    main()
