"use client";

import { Fragment } from "react";
import { bookName, pct, pick, Scenario, ScenarioRow, signed } from "@/lib/api";
import { Price } from "../../Fixtures";
import type { Detail } from "../Match";

const MARKETS = [
  ["1x2", "Result"],
  ["ah", "Asian handicap"],
  ["ou", "Total goals"],
] as const;
const ORDER = ["home", "draw", "away", "over", "under"];

function Verdict({ r }: { r: ScenarioRow }) {
  if (r.verdict === "house") return <span className="soft">–</span>;
  return (
    <>
      <span className={r.verdict === "value" ? "font-semibold text-up" : ""}>{signed(r.ev)}</span>
      {r.verdict === "caution" && <span className="block text-[13px]">Check the news</span>}
    </>
  );
}

function Needs({ r, m }: { r: ScenarioRow; m: Detail }) {
  const b = r.breakeven;
  if (!b) return <span className="soft">–</span>;
  return (
    <span title={`${m.home.short} ${b.home.toFixed(2)}, ${m.away.short} ${b.away.toFixed(2)} expected goals`}>
      {b.home.toFixed(2)} : {b.away.toFixed(2)}
    </span>
  );
}

export default function Prices({ m, sc, changed }: { m: Detail; sc: Scenario | null; changed: boolean }) {
  if (!sc) return <p className="soft">Loading prices</p>;
  const rows = [...sc.rows].sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || ORDER.indexOf(a.selection) - ORDER.indexOf(b.selection));
  return (
    <div className="min-w-0">
      <table>
        <thead>
          <tr>
            <th>Pick</th>
            <th className="num">Price</th>
            <th className="num">Model</th>
            <th className="num wide-only">Market</th>
            <th className="num wide-only">Fair price</th>
            <th className="num">Edge</th>
            <th className="num wide-only">Break-even goals</th>
          </tr>
        </thead>
        <tbody>
          {MARKETS.map(([key, title]) => {
            const rs = rows.filter((r) => r.market === key);
            if (!rs.length) return null;
            const books = [...new Set(rs.map((r) => r.book))];
            return (
              <Fragment key={key}>
                <tr className="group">
                  <th colSpan={7} scope="rowgroup">
                    {title} <span className="soft font-sans text-[13px] font-normal">{books.map(bookName).join(", ")}</span>
                  </th>
                </tr>
                {rs.map((r) => (
                  <tr key={`${r.selection}${r.line}`}>
                    <td className="font-medium">{pick(r.market, r.selection, r.line, m.home.short, m.away.short)}</td>
                    <td className="num">
                      <Price
                        m={m}
                        market={r.market}
                        selection={r.selection}
                        line={r.line}
                        price={r.price}
                        book={r.book}
                        prob={r.base_prob}
                      />
                    </td>
                    <td className="num">
                      {pct(r.model_prob, 1)}
                      {changed && Math.abs(r.model_prob - r.base_prob) >= 0.0005 && (
                        <span className="soft block text-[13px]">was {pct(r.base_prob, 1)}</span>
                      )}
                    </td>
                    <td className="num wide-only">{r.book === "house" ? "–" : pct(r.market_prob, 1)}</td>
                    <td className="num wide-only">{r.fair_price?.toFixed(2) ?? "–"}</td>
                    <td className="num">
                      <Verdict r={r} />
                    </td>
                    <td className="num wide-only">
                      <Needs r={r} m={m} />
                    </td>
                  </tr>
                ))}
              </Fragment>
            );
          })}
        </tbody>
      </table>
      {m.closing?.home != null && (
        <p className="small soft mt-4">
          Closing line: {m.home.short} {pct(m.closing.home, 1)}, draw {pct(m.closing.draw, 1)}, {m.away.short} {pct(m.closing.away, 1)}.
        </p>
      )}
    </div>
  );
}
