"use client";

import { useEffect, useId, useRef, useState } from "react";

/** x, y, and a second or third y for bands and error bars. */
type Point = [x: number, y: number, lo?: number, hi?: number];
export type Layer = {
  name: string;
  color: string;
  points: Point[];
  /** line, a band between y and lo, or joined dots with an error bar from lo to hi */
  kind?: "line" | "band" | "dots";
  fill?: boolean;
  width?: number;
  opacity?: number;
};

export function ticks(lo: number, hi: number, n = 4): number[] {
  const raw = (hi - lo) / n || 1;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((k) => k >= raw * 0.999)!;
  const out = [];
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-6; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}

/** Lines, bands and dots on two linear axes, drawn at the width it gets, with the values under the pointer. */
export default function Plot({
  label,
  height = 240,
  x,
  y,
  xTicks,
  yTicks,
  fx,
  fy,
  layers,
  marks = [],
  base,
  diagonal = false,
  at,
  tipTitle,
  tipValue,
  axes,
}: {
  label: string;
  height?: number;
  x: [number, number];
  y: [number, number];
  xTicks?: number[];
  yTicks?: number[];
  fx: (v: number) => string;
  fy: (v: number) => string;
  layers: Layer[];
  marks?: { x: number; color: string; text?: string }[];
  base?: number;
  diagonal?: boolean;
  /** a fixed cursor */
  at?: number;
  tipTitle: (x: number) => string;
  tipValue?: (p: Point) => string;
  axes?: [string, string];
}) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(640);
  const [hover, setHover] = useState<number | null>(null);
  const id = useId().replace(/\W/g, "");
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setW(e.contentRect.width));
    o.observe(box.current!);
    return () => o.disconnect();
  }, []);
  const [left, right, top, bottom] = [axes ? 60 : 46, 14, marks.length ? 26 : 10, axes ? 46 : 26];
  const X = (v: number) => left + ((v - x[0]) / (x[1] - x[0] || 1)) * (w - left - right);
  const Y = (v: number) => top + (1 - (v - y[0]) / (y[1] - y[0] || 1)) * (height - top - bottom);
  const line = (ps: Point[]) => ps.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)} ${Y(p[1]).toFixed(1)}`).join("");
  const band = (ps: Point[]) => `${line(ps)}${line([...ps].reverse().map((p) => [p[0], p[2]!])).replace("M", "L")}Z`;
  const shown = layers.filter((l) => l.points.length);
  const nearest = (ps: Point[]) => ps.reduce((a, b) => (Math.abs(b[0] - hover!) < Math.abs(a[0] - hover!) ? b : a));
  const cursor = hover === null ? null : nearest(shown[0].points)[0];
  const floor = Y(Math.max(base ?? y[0], y[0]));
  return (
    <div
      ref={box}
      className="relative w-full touch-pan-y"
      style={{ height }}
      onPointerMove={(e) => {
        const px = e.clientX - box.current!.getBoundingClientRect().left;
        setHover(px < left - 8 || !shown.length ? null : x[0] + ((px - left) / (w - left - right)) * (x[1] - x[0]));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <svg width={w} height={height} role="img" aria-label={label} className="absolute inset-0 max-w-none">
        <defs>
          {shown.map(
            (l, i) =>
              l.fill && (
                <linearGradient key={i} id={`${id}g${i}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor={l.color} stopOpacity="0.34" />
                  <stop offset="1" stopColor={l.color} stopOpacity="0.02" />
                </linearGradient>
              ),
          )}
          <clipPath id={`${id}clip`}>
            <rect x={left} y={0} width={Math.max(w - left - right + 6, 0)} height={height - bottom + 5} />
          </clipPath>
        </defs>
        {(yTicks ?? ticks(...y)).map((v) => (
          <g key={v}>
            <line x1={left} x2={w - right} y1={Y(v)} y2={Y(v)} stroke="var(--color-line)" />
            <text x={left - 10} y={Y(v) + 4} textAnchor="end" fill="var(--color-muted)" fontSize="12">
              {fy(v)}
            </text>
          </g>
        ))}
        {(xTicks ?? ticks(...x)).map((v) => (
          <text key={v} x={X(v)} y={height - bottom + 18} textAnchor="middle" fill="var(--color-muted)" fontSize="12">
            {fx(v)}
          </text>
        ))}
        {axes && (
          <g fill="var(--color-muted)" fontSize="12" textAnchor="middle">
            <text x={(left + w - right) / 2} y={height - 6}>
              {axes[0]}
            </text>
            <text transform={`translate(12 ${(top + height - bottom) / 2}) rotate(-90)`}>{axes[1]}</text>
          </g>
        )}
        <g clipPath={`url(#${id}clip)`}>
          {diagonal && <line x1={X(x[0])} y1={Y(x[0])} x2={X(x[1])} y2={Y(x[1])} stroke="var(--color-draw)" strokeDasharray="4 5" />}
          {shown.map((l, i) =>
            l.kind === "band" ? (
              <path key={i} d={band(l.points)} fill={l.color} opacity={l.opacity} />
            ) : (
              <g key={i}>
                {l.fill && <path d={`${line(l.points)}V${floor}H${X(l.points[0][0])}Z`} fill={`url(#${id}g${i})`} />}
                {l.kind === "dots" &&
                  l.points.map((p, k) => (
                    <g key={k}>
                      {p[2] !== undefined && (
                        <line x1={X(p[0])} x2={X(p[0])} y1={Y(p[2])} y2={Y(p[3]!)} stroke={l.color} strokeOpacity="0.4" strokeWidth="5" strokeLinecap="round" />
                      )}
                      <circle cx={X(p[0])} cy={Y(p[1])} r="4" fill={l.color} />
                    </g>
                  ))}
                <path d={line(l.points)} fill="none" stroke={l.color} strokeWidth={l.width ?? 2.5} strokeLinejoin="round" strokeLinecap="round" />
              </g>
            ),
          )}
          {base !== undefined && <line x1={left} x2={w - right} y1={Y(base)} y2={Y(base)} stroke="var(--color-muted)" strokeDasharray="4 5" />}
          {marks.map((m, i) => (
            <line key={i} x1={X(m.x)} x2={X(m.x)} y1={top - 6} y2={height - bottom} stroke={m.color} strokeDasharray="2 4" />
          ))}
        </g>
        {marks.map(
          (m, i) =>
            m.text && (
              <text key={i} x={X(m.x)} y={13} textAnchor="middle" fill={m.color} fontSize="12" fontWeight="600">
                {m.text}
              </text>
            ),
        )}
        {at !== undefined && <line x1={X(at)} x2={X(at)} y1={top - 4} y2={height - bottom} stroke="var(--color-ink)" strokeWidth="1.5" />}
        {cursor !== null && (
          <>
            <line x1={X(cursor)} x2={X(cursor)} y1={top - 4} y2={height - bottom} stroke="var(--color-ink)" strokeOpacity="0.35" />
            {shown.map((l, i) => {
              const p = nearest(l.points);
              return l.kind !== "band" && <circle key={i} cx={X(p[0])} cy={Y(p[1])} r="5" fill={l.color} stroke="var(--color-card)" strokeWidth="2.5" />;
            })}
          </>
        )}
      </svg>
      {cursor !== null && (
        <div className="tip" style={X(cursor) > w / 2 ? { right: w - X(cursor) + 14 } : { left: X(cursor) + 14 }}>
          <div className="mb-1 text-muted">{tipTitle(cursor)}</div>
          {shown.map((l) => {
            const p = nearest(l.points);
            return (
              <div key={l.name} className="flex items-center gap-2">
                <i className="dot" style={{ background: l.color }} />
                {l.name}
                <b className="ml-auto pl-3">{tipValue ? tipValue(p) : l.kind === "band" ? `${fy(p[1])} to ${fy(p[2]!)}` : fy(p[1])}</b>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function Legend({ items }: { items: [string, string][] }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-muted">
      {items.map(([name, color]) => (
        <span key={name} className="flex items-center gap-1.5">
          <i className="dot" style={{ background: color }} />
          {name}
        </span>
      ))}
    </div>
  );
}
