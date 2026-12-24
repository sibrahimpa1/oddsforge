"use client";

import { useEffect, useState } from "react";
import { api, dateTime, money, post } from "@/lib/api";
import Account from "../Account";
import { useApp } from "../Providers";
import Icon from "../Icon";
import { Chip, Empty, State, useApi } from "../ui";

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
      className="card grid content-start gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        put(Number(loss), Number(stake));
      }}
    >
      <Chip icon="shield">Limits</Chip>
      <label className="field">
        <span>
          Most I can lose in 24 hours <span>{money(l.lost_last_24h)} lost</span>
        </span>
        <input type="number" min={0} max={l.most.daily_loss} step="any" required value={loss} onChange={(e) => setLoss(e.target.value)} />
      </label>
      <label className="field">
        <span>Most per bet</span>
        <input type="number" min={0} max={l.most.max_stake} step="any" required value={stake} onChange={(e) => setStake(e.target.value)} />
      </label>
      <p className="small text-muted">Lower limits start now, higher ones after 24 hours.</p>
      {l.pending && (
        <p className="well">
          Now {money(l.daily_loss)} a day and {money(l.max_stake)} a bet. The higher limits start {dateTime(l.pending.at)}.{" "}
          <button type="button" className="link" onClick={() => put(l.daily_loss, l.max_stake)}>
            Keep the current ones
          </button>
        </p>
      )}
      <p role="alert" className="text-bad empty:hidden">
        {err}
      </p>
      <button className="btn go justify-self-start">Save limits</button>
    </form>
  );
}

function Break({ l, done }: { l: L; done: (text: string) => void }) {
  const [days, setDays] = useState<number | null>(null);
  return (
    <section className="card grid content-start gap-4">
      <Chip icon="pause">Take a break</Chip>
      {l.break_until && <p className="well">You are on a break until {dateTime(l.break_until)}.</p>}
      <fieldset className="grid gap-2">
        <legend className="mb-2 text-[13px] text-muted">No betting for</legend>
        {[
          [1, "1 day"],
          [7, "1 week"],
          [30, "30 days"],
        ].map(([d, text]) => (
          <label key={d} className="well flex cursor-pointer items-center gap-3 py-2.5! has-checked:border-home has-checked:bg-soft">
            <input type="radio" name="break" checked={days === d} onChange={() => setDays(d as number)} />
            {text}
          </label>
        ))}
      </fieldset>
      <p className="small text-muted">A break can't be ended early.</p>
      <button
        className="btn justify-self-start"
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
      {me
        ? (load.data && (
            <div className="grid gap-5 md:grid-cols-2">
              <Form l={load.data} done={done} />
              <Break l={load.data} done={done} />
            </div>
          )) || <State load={load} what="your limits" height={320} />
        : ready && (
            <Empty icon="shield" title="Set your limits">
              <button className="btn go" onClick={() => withPlayer(() => {})}>
                Pick a name
              </button>
            </Empty>
          )}
      <section className="card">
        <div className="card-head">
          <Chip icon="help">Help with gambling</Chip>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {[
            ["United States", "1-800-GAMBLER", "tel:18004262537"],
            ["United Kingdom, GamCare", "0808 8020 133", "tel:08088020133"],
          ].map(([where, number, href]) => (
            <a key={href} href={href} className="well flex items-center gap-3 transition-colors hover:border-line2">
              <span className="min-w-0 flex-1">
                <span className="sub">{where}</span>
                <b className="text-[16px]">{number}</b>
              </span>
              <Icon name="right" />
            </a>
          ))}
        </div>
      </section>
    </Account>
  );
}
