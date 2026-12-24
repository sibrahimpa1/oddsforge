"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, post, saveToken, token, ValueRow } from "@/lib/api";
import { Dialog } from "./ui";

export type SlipLeg = {
  match_id: number;
  market: string;
  selection: string;
  line: number | null;
  price: number;
  book: string;
  label: string;
  matchLabel: string;
  mode: "live" | "replay";
  model_prob?: number;
  /** Expected return by the model, pushes included. */
  ev?: number;
};

export type ModeStats = {
  bets: number;
  open: number;
  settled: number;
  staked: number;
  profit: number;
  roi: number | null;
  won: number;
  avg_model_ev: number | null;
  clv: { n: number; mean: number; beat: number } | null;
};
type Me = {
  name: string;
  bankroll: number;
  starting_bankroll: number;
  stake_limit: number;
  daily_loss_limit: number;
  lost_last_24h: number;
  break_until: string | null;
  live: ModeStats;
  replay: ModeStats;
  pnl_curve: { t: string; pnl: number; mode: string }[];
};
type Toast = { text: string; undo?: () => void };

type Ctx = {
  slip: SlipLeg[];
  toggleLeg: (leg: SlipLeg) => void;
  removeLeg: (leg: SlipLeg) => void;
  clearSlip: () => void;
  /** Reads the prices of the slip again. */
  reprice: () => Promise<void>;
  inSlip: (matchId: number, market: string, selection: string, line: number | null) => boolean;
  me: Me | null;
  ready: boolean;
  refreshMe: () => Promise<Me | null>;
  /** Runs the action, asking for a player name first when there is none. */
  withPlayer: (action: () => void) => void;
  notify: (text: string, undo?: () => void) => void;
};

const SLIP = `oddsforge_slip${process.env.NEXT_PUBLIC_DATA ?? ""}`; // match numbers belong to one set of data

const C = createContext<Ctx | null>(null);

export function useApp() {
  const c = useContext(C);
  if (!c) throw new Error("useApp outside provider");
  return c;
}

function NameForm({ onDone }: { onDone: (token: string) => void }) {
  const [name, setName] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="grid gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        try {
          onDone((await post<{ token: string }>("/api/players", { name })).token);
        } catch (x) {
          setErr((x as Error).message);
          setBusy(false);
        }
      }}
    >
      <label className="field">
        <span>Player name</span>
        <input
          autoFocus
          required
          minLength={2}
          maxLength={24}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-describedby="name-err"
        />
      </label>
      <p id="name-err" role="alert" className="text-bad empty:hidden">
        {err}
      </p>
      <button className="btn go" disabled={busy}>
        Start with 1,000 fake credits
      </button>
    </form>
  );
}

export default function Providers({ children }: { children: React.ReactNode }) {
  const [slip, setSlip] = useState<SlipLeg[]>([]);
  const [restored, setRestored] = useState(false);
  const [me, setMe] = useState<Me | null>(null);
  const [ready, setReady] = useState(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [wants, setWants] = useState<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refreshMe = useCallback(async () => {
    if (!token()) {
      setMe(null);
      setReady(true);
      return null;
    }
    let got: Me | null = null;
    try {
      got = await api<Me>("/api/me");
      setMe(got);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        saveToken(null); // the account is gone, for example after a database reset
        setMe(null);
      }
    }
    setReady(true);
    return got;
  }, []);

  useEffect(() => {
    refreshMe();
    try {
      setSlip(JSON.parse(sessionStorage.getItem(SLIP) ?? "[]"));
    } catch {}
    setRestored(true);
  }, [refreshMe]);
  useEffect(() => {
    if (!restored) return;
    try {
      sessionStorage.setItem(SLIP, JSON.stringify(slip)); // a reload keeps the slip
    } catch {}
  }, [slip, restored]);

  const notify = useCallback((text: string, undo?: () => void) => {
    clearTimeout(timer.current);
    setToast({ text, undo });
    timer.current = setTimeout(() => setToast(null), undo ? 8000 : 5000);
  }, []);

  const value = useMemo<Ctx>(() => {
    const same = (a: SlipLeg, b: SlipLeg) =>
      a.match_id === b.match_id && a.market === b.market && a.selection === b.selection && a.line === b.line;
    return {
      slip,
      toggleLeg: (leg) => {
        if (slip.some((l) => same(l, leg))) return setSlip(slip.filter((l) => !same(l, leg)));
        const other = slip.length > 0 && slip[0].mode !== leg.mode;
        setSlip([...(other ? [] : slip.filter((l) => l.match_id !== leg.match_id)), leg]);
        if (other) notify("Upcoming and replay bets can't share a slip", () => setSlip(slip));
      },
      removeLeg: (leg) => {
        setSlip(slip.filter((l) => !same(l, leg)));
        notify(`${leg.label} removed`, () => setSlip(slip));
      },
      clearSlip: () => setSlip([]),
      reprice: async () => {
        const next = await Promise.all(
          slip.map(async (l) => {
            const m = await api<{ values?: ValueRow[] }>(`/api/matches/${l.match_id}`);
            const v = m.values?.find((x) => x.market === l.market && x.selection === l.selection && x.line === l.line);
            return v ? { ...l, price: v.price, book: v.book, model_prob: v.model_prob, ev: v.ev } : l;
          }),
        );
        setSlip(next);
      },
      inSlip: (id, market, selection, line) =>
        slip.some((l) => l.match_id === id && l.market === market && l.selection === selection && l.line === line),
      me,
      ready,
      refreshMe,
      withPlayer: async (action) => {
        if (me) return action();
        // there may be a player already: made in another tab, or out of reach when the page loaded
        if (token() && (await refreshMe())) return action();
        if (token()) return notify("Your player could not be loaded, try again");
        setWants(() => action);
      },
      notify,
    };
  }, [slip, me, ready, refreshMe, notify]);

  return (
    <C.Provider value={value}>
      {children}
      {wants && (
        <Dialog title="Pick a name" onClose={() => setWants(null)}>
          <NameForm
            onDone={async (t) => {
              saveToken(t);
              await refreshMe();
              setWants(null);
              wants();
            }}
          />
        </Dialog>
      )}
      <div role="status" aria-live="polite">
        {toast && (
          <div className="toast">
            {toast.text}
            {toast.undo && (
              <button
                onClick={() => {
                  toast.undo?.();
                  setToast(null);
                }}
              >
                Undo
              </button>
            )}
          </div>
        )}
      </div>
    </C.Provider>
  );
}
