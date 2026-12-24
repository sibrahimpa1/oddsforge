"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, pct, Probs, SIDES } from "@/lib/api";

export type Load<T> = { data: T | null; err: string | null; loading: boolean; reload: () => void };

/** GET with the previous answer kept on screen while the next one loads; late answers are dropped. */
export function useApi<T = any>(path: string | null, key: unknown = null): Load<T> {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) {
      setLoading(false);
      return;
    }
    const c = new AbortController();
    setLoading(true);
    api<T>(path, { signal: c.signal })
      .then((d) => {
        setData(d);
        setErr(null);
        setLoading(false);
      })
      .catch((e) => {
        if (c.signal.aborted) return;
        setErr(e.message);
        setLoading(false);
      });
    return () => c.abort();
  }, [path, key, n]);
  return { data, err, loading, reload: useCallback(() => setN((x) => x + 1), []) };
}

export function State({ load, what }: { load: Load<any>; what: string }) {
  if (load.err)
    return (
      <div role="alert" className="flex flex-wrap items-center gap-4 py-6">
        <span>
          Could not load {what}. {load.err}.
        </span>
        <button className="btn" onClick={load.reload}>
          Try again
        </button>
      </div>
    );
  if (!load.data) return <p className="soft py-6">Loading {what}</p>;
  return null;
}

export function Seg<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
}) {
  return (
    <div className="seg" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <label key={v}>
          <input type="radio" name={label} checked={v === value} onChange={() => onChange(v)} />
          {text}
        </label>
      ))}
    </div>
  );
}

export function Pick({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </label>
  );
}

export function Range({
  label,
  value,
  text,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string;
  value: number;
  text: string;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
}) {
  return (
    <label className="field">
      <span>
        {label} <span className="text-ink">{text}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={text}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export const SIDE_COLOR = { home: "var(--color-board)", draw: "var(--color-draw)", away: "var(--color-away)" };

export function ProbBar({ p, names }: { p: Probs; names?: [string, string] }) {
  return (
    <div className="probs">
      <div className="bar" aria-hidden>
        {SIDES.map((s) => (
          <i key={s} style={{ flex: `${p[s]} 0 0`, background: SIDE_COLOR[s] }} />
        ))}
      </div>
      <div className="nums">
        <span>
          {names ? `${names[0]} ` : <span className="sr-only">Home win </span>}
          {pct(p.home)}
        </span>
        <span className="soft">
          {names ? "Draw " : <span className="sr-only">Draw </span>}
          {pct(p.draw)}
        </span>
        <span>
          {names ? `${names[1]} ` : <span className="sr-only">Away win </span>}
          {pct(p.away)}
        </span>
      </div>
    </div>
  );
}

export function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onClose={onClose} onClick={(e) => e.target === ref.current && ref.current?.close()}>
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2>{title}</h2>
        <button className="link small" onClick={() => ref.current?.close()}>
          Close
        </button>
      </div>
      {children}
    </dialog>
  );
}
