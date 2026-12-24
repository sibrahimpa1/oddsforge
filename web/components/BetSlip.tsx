"use client";

import { useEffect, useRef, useState } from "react";
import { ApiError, bookName, dateTime, money, pct, post, requestKey, signed } from "@/lib/api";
import { useApp } from "./Providers";
import Icon from "./Icon";
import { Chip, Dialog } from "./ui";

function Slip({ onPlaced }: { onPlaced?: () => void }) {
  const { slip, removeLeg, clearSlip, reprice, me, refreshMe, withPlayer, notify } = useApp();
  const [stake, setStake] = useState("10");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const odds = slip.reduce((a, l) => a * l.price, 1);
  const ev = slip.every((l) => l.ev != null) ? slip.reduce((a, l) => a * (1 + l.ev!), 1) - 1 : null;
  const s = Number(stake) || 0;
  // one key per slip and stake: a double click or a retry after a lost reply places one bet
  const key = useRef("");
  const repriced = useRef(false);
  useEffect(() => {
    key.current = requestKey();
    if (!repriced.current) setErr(null);
    repriced.current = false;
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
      const status = e instanceof ApiError ? e.status : 0;
      if (status === 409) {
        // show the new price next to the reason, so the next click takes it or leaves it
        repriced.current = true;
        await reprice().catch(() => (repriced.current = false));
      } else if (status === 401) {
        await refreshMe();
        setErr("This player no longer exists. Bet again to pick a name");
      }
    } finally {
      setBusy(false);
    }
  };

  if (!slip.length)
    return (
      <div className="grid justify-items-center gap-3 py-6 text-center text-muted">
        <span className="grid size-12 place-items-center rounded-full bg-well">
          <Icon name="plus" />
        </span>
        Pick a price
      </div>
    );
  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        withPlayer(place);
      }}
    >
      <ul className="grid gap-2">
        {slip.map((l) => (
          <li key={l.match_id} className="well flex items-start gap-3 py-3! pr-2.5!">
            <span className="min-w-0 flex-1">
              <b>{l.label}</b>
              <span className="sub">{l.matchLabel}</span>
              <span className="sub">
                {bookName(l.book)}
                {l.model_prob != null && `, model ${pct(l.model_prob)}`}
              </span>
            </span>
            <b className="text-[16px]">{l.price.toFixed(2)}</b>
            <button type="button" className="grid size-6 place-items-center rounded-lg text-muted hover:bg-lift hover:text-ink" onClick={() => removeLeg(l)} aria-label={`Remove ${l.label}`}>
              <Icon name="close" size={14} />
            </button>
          </li>
        ))}
      </ul>
      <label className="field">
        <span>Stake {me && <span>most {money(me.stake_limit)}</span>}</span>
        <input type="number" inputMode="decimal" min={0.01} step="any" required value={stake} onChange={(e) => setStake(e.target.value)} />
      </label>
      <dl className="grid grid-cols-[1fr_auto] gap-y-1.5">
        {slip.length > 1 && (
          <>
            <dt className="text-muted">Combined odds</dt>
            <dd className="text-right">{odds.toFixed(2)}</dd>
          </>
        )}
        <dt className="text-muted">Returns</dt>
        <dd className="text-right font-semibold">{money(s * odds)}</dd>
        {ev != null && (
          <>
            <dt className="text-muted">Expected, by the model</dt>
            <dd className={`text-right ${ev > 0 ? "text-good" : ""}`}>{signed(ev)}</dd>
          </>
        )}
      </dl>
      <p role="alert" className="text-bad empty:hidden">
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

/** Docked beside the prices on wide screens, a floating bar with a dialog on the rest. */
export default function BetSlip({ dock = true }: { dock?: boolean }) {
  const { slip } = useApp();
  const [open, setOpen] = useState(false);
  const odds = slip.reduce((a, l) => a * l.price, 1);
  return (
    <>
      {dock && (
        <aside className="slip-dock card" aria-label="Bet slip">
          <div className="card-head">
            <Chip icon="bets">Bet slip</Chip>
            {slip.length > 0 && <span className="text-[12px] text-muted">{slip.length}</span>}
          </div>
          <Slip />
        </aside>
      )}
      {slip.length > 0 && (
        <div className={`slip-bar ${dock ? "" : "slip-float"}`}>
          <span className="min-w-0">
            <span className="block truncate font-medium">{slip.length === 1 ? slip[0].label : `${slip.length} picks`}</span>
            <span className="sub">at {odds.toFixed(2)}</span>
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
