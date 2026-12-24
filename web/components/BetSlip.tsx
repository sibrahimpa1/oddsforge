"use client";

import { useEffect, useRef, useState } from "react";
import { bookName, dateTime, money, pct, post, requestKey, signed } from "@/lib/api";
import { useApp } from "./Providers";
import { Dialog } from "./ui";

function Slip({ onPlaced }: { onPlaced?: () => void }) {
  const { slip, removeLeg, clearSlip, me, refreshMe, withPlayer, notify } = useApp();
  const [stake, setStake] = useState("10");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const odds = slip.reduce((a, l) => a * l.price, 1);
  const ev = slip.every((l) => l.model_prob != null) ? slip.reduce((a, l) => a * l.model_prob! * l.price, 1) - 1 : null;
  const s = Number(stake) || 0;
  // one key per slip and stake: a double click or a retry after a lost reply places one bet
  const key = useRef("");
  useEffect(() => {
    key.current = requestKey();
    setErr(null);
  }, [slip, stake]);

  const place = async () => {
    setBusy(true);
    setErr(null);
    try {
      await post(
        "/api/bets",
        {
          legs: slip.map((l) => ({
            match_id: l.match_id,
            market: l.market,
            selection: l.selection,
            line: l.line,
            expected_price: l.price,
          })),
          stake: s,
          mode: slip[0].mode,
        },
        { headers: { "Idempotency-Key": key.current } },
      );
      notify(`Bet placed, ${money(s)} at ${odds.toFixed(2)}`);
      clearSlip();
      await refreshMe();
      onPlaced?.();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!slip.length) return <p className="soft">Pick a price to start a bet.</p>;
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        withPlayer(place);
      }}
    >
      <ul className="grid gap-3">
        {slip.map((l) => (
          <li key={l.match_id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-3">
            <span className="font-semibold">{l.label}</span>
            <span className="text-right font-semibold">{l.price.toFixed(2)}</span>
            <span className="small soft">
              {l.matchLabel}, {bookName(l.book)}
              {l.model_prob != null && `, model ${pct(l.model_prob)}`}
            </span>
            <button type="button" className="link small text-right" onClick={() => removeLeg(l)} aria-label={`Remove ${l.label}`}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <label className="field">
        <span>Stake {me && <span className="text-ink">most {money(me.stake_limit)}</span>}</span>
        <input type="number" inputMode="decimal" min={0.01} step="any" required value={stake} onChange={(e) => setStake(e.target.value)} />
      </label>
      <dl className="grid grid-cols-[1fr_auto] gap-y-1">
        {slip.length > 1 && (
          <>
            <dt className="soft">Combined odds</dt>
            <dd className="text-right">{odds.toFixed(2)}</dd>
          </>
        )}
        <dt className="soft">Returns</dt>
        <dd className="text-right">{money(s * odds)}</dd>
        {ev != null && (
          <>
            <dt className="soft">Expected, by the model</dt>
            <dd className={`text-right ${ev > 0 ? "text-up" : ""}`}>{signed(ev)}</dd>
          </>
        )}
      </dl>
      <p role="alert" className="text-down empty:hidden">
        {err}
      </p>
      {me?.break_until ? (
        <p>On a break until {dateTime(me.break_until)}.</p>
      ) : (
        <button className="btn go" disabled={busy || s <= 0}>
          {busy ? "Placing" : `Bet ${money(s)} credits`}
        </button>
      )}
    </form>
  );
}

/** Docked beside the prices on wide screens, a bar with a dialog on the rest. */
export default function BetSlip() {
  const { slip } = useApp();
  const [open, setOpen] = useState(false);
  const odds = slip.reduce((a, l) => a * l.price, 1);
  return (
    <>
      <aside className="slip-dock" aria-label="Bet slip">
        <div className="side-panel sticky top-6 grid gap-4">
          <h2>Bet slip</h2>
          <Slip />
        </div>
      </aside>
      {slip.length > 0 && (
        <div className="slip-bar">
          <span>
            {slip.length === 1 ? slip[0].label : `${slip.length} picks`} <b className="font-semibold">{odds.toFixed(2)}</b>
          </span>
          <button className="btn go" onClick={() => setOpen(true)}>
            Open slip
          </button>
        </div>
      )}
      {open && (
        <Dialog title="Bet slip" onClose={() => setOpen(false)}>
          <Slip onPlaced={() => setOpen(false)} />
        </Dialog>
      )}
    </>
  );
}
