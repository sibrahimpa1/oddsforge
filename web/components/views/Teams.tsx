"use client";

import { useState } from "react";
import { delta } from "@/lib/api";
import Board from "../Board";
import { Seg, State, useApi } from "../ui";

type Row = { id: string; name: string; short: string; conference: string; net: number; xg_for: number; xg_against: number };
type Key = "net" | "xg_for" | "xg_against";

export default function Teams() {
  const load = useApi<Row[]>("/api/ratings?league=MLS");
  const [conf, setConf] = useState<"all" | "East" | "West">("all");
  const [sort, setSort] = useState<Key>("net");
  const all = load.data ?? [];
  const rows = all
    .filter((r) => conf === "all" || r.conference === conf)
    .sort((a, b) => (sort === "xg_against" ? a[sort] - b[sort] : b[sort] - a[sort]));
  const max = Math.max(...all.map((r) => Math.abs(r.net)), 0.01);
  const head = (k: Key, label: string) => (
    <th className="num" aria-sort={sort === k ? (k === "xg_against" ? "ascending" : "descending") : undefined}>
      <button className={sort === k ? "font-semibold text-ink underline" : "link"} onClick={() => setSort(k)}>
        {label}
      </button>
    </th>
  );
  const [a, b] = [...all].sort((x, y) => y.net - x.net);
  return (
    <>
      <Board
        title="Team ratings"
        left={{ name: a?.short ?? "First", value: a ? delta(a.net) : "–" }}
        right={{ name: b?.short ?? "Second", value: b ? delta(b.net) : "–" }}
      >
        Two strongest MLS teams, net rating
      </Board>
      <main id="main" className="wrap max-w-[960px] pt-6">
        <Seg
          label="Conference"
          value={conf}
          onChange={setConf}
          options={[
            ["all", "All"],
            ["East", "East"],
            ["West", "West"],
          ]}
        />
        <State load={load} what="ratings" />
        {load.data && (
          <table className="mt-4">
            <thead>
              <tr>
                <th>Team</th>
                {head("xg_for", "Goals for")}
                {head("xg_against", "Against")}
                {head("net", "Net")}
                <th className="wide-only w-2/5">
                  <span className="sr-only">Net rating bar</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={r.id}>
                  <td>
                    <span className="soft inline-block w-7">{i + 1}</span>
                    <span className="wide-only font-semibold">{r.name}</span>
                    <span className="font-semibold min-[761px]:hidden">{r.short}</span>
                  </td>
                  <td className="num">{r.xg_for.toFixed(2)}</td>
                  <td className="num">{r.xg_against.toFixed(2)}</td>
                  <td className="num font-semibold">{delta(r.net)}</td>
                  <td className="wide-only" aria-hidden>
                    <div className="relative h-2">
                      <div
                        className="absolute h-2"
                        style={{
                          background: r.net >= 0 ? "var(--color-board)" : "var(--color-draw)",
                          left: r.net >= 0 ? "50%" : `${50 - (Math.abs(r.net) / max) * 50}%`,
                          width: `${(Math.abs(r.net) / max) * 50}%`,
                        }}
                      />
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {load.data && <p className="small soft mt-4">Expected goals per match against an average team at a neutral venue.</p>}
      </main>
    </>
  );
}
