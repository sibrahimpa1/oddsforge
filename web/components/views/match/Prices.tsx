"use client";

import { bookName, pct, pick, Probs, Scenario, ScenarioRow, signed } from "@/lib/api";
import { Price } from "../../Fixtures";
import { Chip, ProbBar } from "../../ui";
import type { Detail } from "../Match";

const MARKETS = [
  ["1x2", "Result", "matches"],
  ["ah", "Asian handicap", "sliders"],
  ["ou", "Total goals", "target"],
] as const;
const ORDER = ["home", "draw", "away", "over", "under"];

function Verdict({ r }: { r: ScenarioRow }) {
  if (r.verdict === "house") return <span className="text-muted">–</span>;
  return (
    <>
      <span className={`badge ${r.verdict === "value" ? "good" : ""}`}>{signed(r.ev)}</span>
      {r.verdict === "caution" && <span className="sub mt-1 text-warn! whitespace-normal!">Check the news</span>}
    </>
  );
}

export default function Prices({ m, sc, changed }: { m: Detail; sc: Scenario | null; changed: boolean }) {
  if (!sc)
    return (
      <div role="status" className="skeleton h-80">
        <span className="sr-only">Loading prices</span>
      </div>
    );
  const rows = [...sc.rows].sort((a, b) => (a.line ?? 0) - (b.line ?? 0) || ORDER.indexOf(a.selection) - ORDER.indexOf(b.selection));
  return (
    <div className="grid min-w-0 gap-5">
      {MARKETS.map(([key, title, icon]) => {
        const rs = rows.filter((r) => r.market === key);
        if (!rs.length) return null;
        return (
          <section key={key} className="card flush fold">
            <div className="card-head">
              <Chip icon={icon}>{title}</Chip>
              <span className="end text-[12px] text-muted">{[...new Set(rs.map((r) => r.book))].map(bookName).join(", ")}</span>
            </div>
            <table className="table-fixed">
              <colgroup>
                <col />
                <col className="w-[82px]" />
                <col className="w-[72px]" />
                <col className="wide-only w-[76px]" />
                <col className="wide-only w-[84px]" />
                <col className="w-[92px]" />
              </colgroup>
              <thead>
                <tr>
                  <th>Pick</th>
                  <th className="text-center!">Price</th>
                  <th className="num">Model</th>
                  <th className="num wide-only">Market</th>
                  <th className="num wide-only">Fair</th>
                  <th className="num">Edge</th>
                </tr>
              </thead>
              <tbody>
                {rs.map((r) => (
                  <tr key={`${r.selection}${r.line}`}>
                    <td>
                      <b>{pick(r.market, r.selection, r.line, m.home.short, m.away.short)}</b>
                      {r.breakeven && (
                        <span className="sub" title="Expected goals at which the price is fair">
                          fair at{" "}
                          <span className="whitespace-nowrap">
                            {r.breakeven.home.toFixed(2)} : {r.breakeven.away.toFixed(2)}
                          </span>
                        </span>
                      )}
                    </td>
                    <td>
                      <Price m={m} market={r.market} selection={r.selection} line={r.line} price={r.price} book={r.book} prob={r.base_prob} ev={r.base_ev} />
                    </td>
                    <td className="num">
                      <b>{pct(r.model_prob, 1)}</b>
                      {changed && Math.abs(r.model_prob - r.base_prob) >= 0.0005 && <span className="sub">was {pct(r.base_prob, 1)}</span>}
                    </td>
                    <td className="num wide-only text-muted">{r.book === "house" ? "–" : pct(r.market_prob, 1)}</td>
                    <td className="num wide-only">{r.fair_price?.toFixed(2) ?? "–"}</td>
                    <td className="num">
                      <Verdict r={r} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        );
      })}
      {m.closing?.home != null && (
        <section className="card">
          <div className="mb-3 text-[13px] text-muted">Closing line</div>
          <ProbBar p={m.closing as Probs} names={[m.home.short, m.away.short]} />
        </section>
      )}
    </div>
  );
}
