export const AXIS = {
  stroke: "var(--color-draw)",
  tick: { fill: "var(--color-soft)", fontSize: 13 },
  tickLine: false,
} as const;
export const TIP = {
  contentStyle: { background: "var(--color-night)", border: "1px solid var(--color-line)", fontSize: 13 },
  itemStyle: { color: "var(--color-ink)" },
  labelStyle: { color: "var(--color-soft)" },
  isAnimationActive: false,
} as const;
