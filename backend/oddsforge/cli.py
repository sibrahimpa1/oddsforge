"""Command line: `oddsforge fetch | load | backtest | refresh | serve | demo | all`."""

from __future__ import annotations

import argparse
import logging
from pathlib import Path


def main() -> None:
    p = argparse.ArgumentParser(prog="oddsforge")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("fetch", help="download fresh raw snapshots from all public sources")
    sub.add_parser("load", help="load raw snapshots into the database")
    sub.add_parser("backtest", help="tune, walk forward, evaluate, write data/reports/backtest.json")
    sub.add_parser("refresh", help="fixtures/results/odds only (ESPN + The Odds API), then settle bets")
    sub.add_parser("all", help="load + backtest (offline-safe: uses the bundled raw data)")
    sv = sub.add_parser("serve", help="run the API")
    sv.add_argument("--host", default="127.0.0.1", help="use 0.0.0.0 to accept other machines")
    sv.add_argument("--port", type=int, default=8000)
    dm = sub.add_parser("demo", help="write the data files of the static demo")
    dm.add_argument("out", type=Path)
    a = p.parse_args()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)

    if a.cmd == "fetch":
        from .etl.sources import fetch_all

        fetch_all()
    elif a.cmd == "load":
        from .etl.load import load_all

        load_all()
    elif a.cmd == "backtest":
        from .backtest.report import run_all

        run_all()
    elif a.cmd == "refresh":
        from .etl.sources import refresh

        print("settled", refresh())
    elif a.cmd == "all":
        from .backtest.report import run_all
        from .etl.load import load_all

        load_all()
        run_all()
    elif a.cmd == "demo":
        from .demo import export

        export(a.out)
    elif a.cmd == "serve":
        import uvicorn

        uvicorn.run("oddsforge.api:app", host=a.host, port=a.port, timeout_graceful_shutdown=20)


if __name__ == "__main__":
    main()
