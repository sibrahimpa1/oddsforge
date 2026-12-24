"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, pct, Probs, SIDES, Team } from "@/lib/api";
import Icon, { IconName } from "./Icon";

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

export function State({ load, what, height = 180 }: { load: Load<any>; what: string; height?: number }) {
  if (load.err)
    return (
      <div role="alert" className="card flex flex-wrap items-center gap-4">
        <span className="grid size-10 place-items-center rounded-full bg-[rgb(251_113_133/0.13)] text-bad">
          <Icon name="warn" />
        </span>
        <span className="min-w-[200px] flex-1">
          <b>Could not load {what}</b>
          <span className="sub">{load.err}.</span>
        </span>
        <button className="btn" onClick={load.reload}>
          Try again
        </button>
      </div>
    );
  if (!load.data)
    return (
      <div role="status" className="skeleton" style={{ height }}>
        <span className="sr-only">Loading {what}</span>
      </div>
    );
  return null;
}

export function Empty({ icon, title, children }: { icon: IconName; title: string; children?: React.ReactNode }) {
  return (
    <div className="card grid justify-items-center gap-3 py-12! text-center">
      <span className="grid size-14 place-items-center rounded-full bg-soft text-accent">
        <Icon name={icon} size={24} />
      </span>
      <h2>{title}</h2>
      {children && <div className="flex flex-wrap justify-center gap-3">{children}</div>}
    </div>
  );
}

export function Chip({ icon, children }: { icon: IconName; children: React.ReactNode }) {
  return (
    <h2 className="chip">
      <span className="ico">
        <Icon name={icon} size={13} />
      </span>
      {children}
    </h2>
  );
}

export function Kpi({ label, value, note, tone = "", color = "var(--color-home)" }: { label: string; value: string; note?: React.ReactNode; tone?: string; color?: string }) {
  return (
    <div className="card">
      <div className="flex items-center gap-2 text-[13px] text-muted">
        <i className="dot" style={{ background: color }} />
        {label}
      </div>
      <div className="mt-1 flex flex-wrap items-end justify-between gap-x-3 gap-y-1">
        <span className="value">{value}</span>
        {note && <span className={`badge ${tone}`}>{note}</span>}
      </div>
    </div>
  );
}

/** A change with its arrow, green or red. */
export function Edge({ v, children }: { v: number; children: React.ReactNode }) {
  return (
    <span className={`badge ${v > 0 ? "good" : v < 0 ? "bad" : ""}`}>
      {v !== 0 && <Icon name={v > 0 ? "rise" : "fall"} size={13} />}
      {children}
    </span>
  );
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
  const zero = Math.max(min, 0); // a slider that goes both ways fills from its middle
  const at = (v: number) => `${((v - min) / (max - min)) * 100}%`;
  return (
    <label className="field">
      <span>
        {label} <span>{text}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={text}
        style={{ "--from": at(Math.min(value, zero)), "--to": at(Math.max(value, zero)) } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

export function Switch({ checked, onChange, children }: { checked: boolean; onChange: (v: boolean) => void; children: React.ReactNode }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-3">
      {children}
      <input type="checkbox" role="switch" className="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </label>
  );
}

export const SIDE_COLOR = { home: "var(--color-home)", draw: "var(--color-draw)", away: "var(--color-away)" };

const code = (t: Team) => {
  const w = t.short.replace(/[^A-Za-z ]/g, "").split(" ");
  return (/^[a-z]{2,3}$/.test(t.id) ? t.id : w.length > 1 ? w[0][0] + w[1].slice(0, 2) : w[0].slice(0, 3)).toUpperCase();
};
const hue = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/** A round badge with the team's code; the name is always written next to it. */
export function Crest({ t, size = 36 }: { t: Team; size?: number }) {
  return (
    <span
      className="crest"
      aria-hidden
      style={{
        width: size,
        height: size,
        fontSize: Math.max(size * 0.31, 11),
        color: `oklch(0.9 0.06 ${hue(t.id)})`,
        background: `linear-gradient(145deg, oklch(0.46 0.09 ${hue(t.id)}), oklch(0.33 0.07 ${hue(t.id)}))`,
      }}
    >
      {code(t)}
    </span>
  );
}

export function ProbBar({ p, names }: { p: Probs; names?: [string, string] }) {
  return (
    <div className="grid gap-1.5">
      <div className="probs" aria-hidden>
        {SIDES.map((s) => (
          <i key={s} style={{ flex: `${p[s]} 0 0`, background: SIDE_COLOR[s] }} />
        ))}
      </div>
      <div className="flex justify-between gap-2 text-[13px]">
        <span>
          {names ? `${names[0]} ` : <span className="sr-only">Home win </span>}
          <b>{pct(p.home)}</b>
        </span>
        <span className="text-muted">Draw {pct(p.draw)}</span>
        <span>
          {names ? `${names[1]} ` : <span className="sr-only">Away win </span>}
          <b>{pct(p.away)}</b>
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
        <button className="btn sm icon" aria-label="Close" onClick={() => ref.current?.close()}>
          <Icon name="close" size={16} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
