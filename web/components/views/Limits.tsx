"use client";

import { useEffect, useState } from "react";
import { api, dateTime, money, post } from "@/lib/api";
import Account from "../Account";
import { useApp } from "../Providers";
import { State, useApi } from "../ui";

type L = {
  daily_loss: number;
  max_stake: number;
  most: { daily_loss: number; max_stake: number };
  lost_last_24h: number;
  pending: { daily_loss: number; max_stake: number; at: string } | null;
  break_until: string | null;
};

function Form({ l, done }: { l: L; done: (text: string) => void }) {
  const want = l.pending ?? l;
  const [loss, setLoss] = useState(String(want.daily_loss));
  const [stake, setStake] = useState(String(want.max_stake));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setLoss(String(want.daily_loss));
    setStake(String(want.max_stake));
  }, [want.daily_loss, want.max_stake]);
  const put = (daily_loss: number, max_stake: number) =>
    api<L>("/api/limits", { method: "PUT", body: JSON.stringify({ daily_loss, max_stake }) })
      .then((r) => {
        setErr(null);
        done(r.pending ? `Higher limits start ${dateTime(r.pending.at)}` : "Limits saved");
      })
      .catch((e) => setErr(e.message));
  return (
    <form
      className="grid content-start gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        put(Number(loss), Number(stake));
      }}
    >
      <h2>Limits</h2>
      <label className="field">
        <span>
          Most I can lose in 24 hours <span className="text-ink">{money(l.lost_last_24h)} lost</span>
        </span>
        <input type="number" min={0} max={l.most.daily_loss} step="any" required value={loss} onChange={(e) => setLoss(e.target.value)} />
      </label>
      <label className="field">
        <span>Most per bet</span>
        <input type="number" min={0} max={l.most.max_stake} step="any" required value={stake} onChange={(e) => setStake(e.target.value)} />
      </label>
      <p className="small soft">Lower limits start now, higher ones after 24 hours.</p>
      {l.pending && (
        <p>
          Now {money(l.daily_loss)} a day and {money(l.max_stake)} a bet. The higher limits start {dateTime(l.pending.at)}.{" "}
          <button type="button" className="link" onClick={() => put(l.daily_loss, l.max_stake)}>
            Keep the current ones
          </button>
        </p>
      )}
      <p role="alert" className="text-down empty:hidden">
        {err}
      </p>
      <button className="btn go justify-self-start">Save limits</button>
    </form>
  );
}

function Break({ l, done }: { l: L; done: (text: string) => void }) {
  const [days, setDays] = useState<number | null>(null);
  return (
    <section className="grid content-start justify-items-start gap-4">
      <h2>Take a break</h2>
      {l.break_until && <p>You are on a break until {dateTime(l.break_until)}.</p>}
      <fieldset className="grid gap-2">
        <legend className="soft mb-2 text-[14px]">No betting for</legend>
        {[
          [1, "1 day"],
          [7, "1 week"],
          [30, "30 days"],
        ].map(([d, text]) => (
          <label key={d} className="flex items-center gap-2">
            <input type="radio" name="break" checked={days === d} onChange={() => setDays(d as number)} />
            {text}
          </label>
        ))}
      </fieldset>
      <p className="small soft">A break can't be ended early.</p>
      <button
        className="btn"
        disabled={!days}
        onClick={() =>
          post<L>("/api/limits/break", { days })
            .then((r) => done(`On a break until ${dateTime(r.break_until!)}`))
            .catch((e) => done(e.message))
        }
      >
        Start the break
      </button>
    </section>
  );
}

export default function Limits() {
  const { me, ready, withPlayer, refreshMe, notify } = useApp();
  const load = useApi<L>(me ? "/api/limits" : null, me?.name);
  const done = (text: string) => {
    notify(text);
    load.reload();
    refreshMe();
  };
  return (
    <Account title="Limits and help">
      {me ? (
        <>
          <State load={load} what="your limits" />
          {load.data && (
            <div className="grid gap-x-16 gap-y-10 md:grid-cols-2">
              <Form l={load.data} done={done} />
              <Break l={load.data} done={done} />
            </div>
          )}
        </>
      ) : (
        ready && (
          <button className="btn" onClick={() => withPlayer(() => {})}>
            Pick a name to set limits
          </button>
        )
      )}
      <section className="mt-12">
        <h2 className="mb-2">Help with gambling</h2>
        <ul className="grid gap-1">
          <li>
            US: <a className="link" href="tel:18004262537">1-800-GAMBLER</a>
          </li>
          <li>
            UK: GamCare <a className="link" href="tel:08088020133">0808 8020 133</a>
          </li>
        </ul>
      </section>
    </Account>
  );
}
