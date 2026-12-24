/** The context model: LightGBM trees and their TreeSHAP contributions. */

/** feature, threshold, left, right, node count, leaf value, leaf count. A child below 0 is leaf ~child. */
export type Tree = [number[], number[], number[], number[], number[], number[], number[]];

const goesLeft = (t: Tree, node: number, x: number[]) => x[t[0][node]] <= t[1][node];

export function predict(trees: Tree[], x: number[]): number {
  let out = 0;
  for (const t of trees) {
    let node = t[0].length ? 0 : -1;
    while (node >= 0) node = goesLeft(t, node, x) ? t[2][node] : t[3][node];
    out += t[5][~node];
  }
  return out;
}

type Step = { f: number; zero: number; one: number; w: number };

function extend(path: Step[], zero: number, one: number, f: number): Step[] {
  const d = path.length;
  const p = path.map((s) => ({ ...s }));
  p.push({ f, zero, one, w: d === 0 ? 1 : 0 });
  for (let i = d - 1; i >= 0; i--) {
    p[i + 1].w += (one * p[i].w * (i + 1)) / (d + 1);
    p[i].w = (zero * p[i].w * (d - i)) / (d + 1);
  }
  return p;
}

function unwind(path: Step[], at: number): Step[] {
  const d = path.length - 1;
  const { zero, one } = path[at];
  const p = path.map((s) => ({ ...s }));
  let next = p[d].w;
  for (let i = d - 1; i >= 0; i--) {
    if (one !== 0) {
      const t = p[i].w;
      p[i].w = (next * (d + 1)) / ((i + 1) * one);
      next = t - (p[i].w * zero * (d - i)) / (d + 1);
    } else p[i].w = (p[i].w * (d + 1)) / (zero * (d - i));
  }
  for (let i = at; i < d; i++) p[i] = { ...p[i + 1], w: p[i].w };
  p.pop();
  return p;
}

/** Contribution of each feature to the log goal rate of one row. */
export function contributions(trees: Tree[], x: number[]): number[] {
  const phi = new Array(x.length).fill(0);
  for (const t of trees) {
    if (!t[0].length) continue;
    const count = (node: number) => (node >= 0 ? t[4][node] : t[6][~node]);
    const walk = (node: number, path: Step[], zero: number, one: number, f: number) => {
      path = extend(path, zero, one, f);
      if (node < 0) {
        for (let i = 1; i < path.length; i++) {
          const w = unwind(path, i).reduce((a, s) => a + s.w, 0);
          phi[path[i].f] += w * (path[i].one - path[i].zero) * t[5][~node];
        }
        return;
      }
      const [hot, cold] = goesLeft(t, node, x) ? [t[2][node], t[3][node]] : [t[3][node], t[2][node]];
      let [z, o] = [1, 1];
      const seen = path.findIndex((s, i) => i > 0 && s.f === t[0][node]);
      if (seen > 0) {
        [z, o] = [path[seen].zero, path[seen].one];
        path = unwind(path, seen);
      }
      walk(hot, path, (z * count(hot)) / count(node), o, t[0][node]);
      walk(cold, path, (z * count(cold)) / count(node), 0, t[0][node]);
    };
    walk(0, [], 1, 1, -1);
  }
  return phi;
}
