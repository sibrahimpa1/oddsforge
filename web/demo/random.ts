/** NumPy's default generator (PCG64), so a simulation draws the same matchdays as the API does. */

/** [state, increment], each as four 32-bit words, highest first: PCG64(seed).state for the seeds in use. */
export type Seed = [number[], number[]];

const MUL = [0x2360ed05, 0x1fc65da4, 0x4385df64, 0x9fccf645]; // PCG_DEFAULT_MULTIPLIER_128

/** `count` integers in [0, below), as Generator.integers does it for ranges under 2^32. */
export function integers([state, inc]: Seed, below: number, count: number): Uint32Array {
  let [a, b, c, d] = state;
  const out = new Uint32Array(count);
  let spare = -1;
  const mulHiLo = (x: number, y: number): [number, number] => {
    const [xh, xl, yh, yl] = [x >>> 16, x & 0xffff, y >>> 16, y & 0xffff];
    const ll = xl * yl;
    const mid = xh * yl + (ll >>> 16);
    const mid2 = xl * yh + (mid % 0x10000);
    return [xh * yh + Math.floor(mid / 0x10000) + Math.floor(mid2 / 0x10000), Math.imul(x, y) >>> 0];
  };
  const step = () => {
    // 128-bit state * multiplier + increment, by 32-bit words from the lowest
    const s = [d, c, b, a];
    const r = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      let carry = 0;
      for (let j = 0; i + j < 4; j++) {
        const [hi, lo] = mulHiLo(s[i], MUL[3 - j]);
        const t = r[i + j] + lo + carry;
        r[i + j] = t >>> 0;
        carry = hi + Math.floor(t / 4294967296);
      }
    }
    let carry = 0;
    for (let i = 0; i < 4; i++) {
      const t = r[i] + inc[3 - i] + carry;
      r[i] = t >>> 0;
      carry = t > 0xffffffff ? 1 : 0;
    }
    [d, c, b, a] = r;
  };
  const next32 = () => {
    if (spare >= 0) {
      const x = spare;
      spare = -1;
      return x;
    }
    step();
    // XSL-RR: high half xor low half, rotated right by the top six bits
    const [hi, lo] = [(a ^ c) >>> 0, (b ^ d) >>> 0];
    const rot = a >>> 26;
    const [x, y] = rot & 32 ? [lo, hi] : [hi, lo];
    const k = rot & 31;
    const low = k ? ((y >>> k) | (x << (32 - k))) >>> 0 : y;
    spare = k ? ((x >>> k) | (y << (32 - k))) >>> 0 : x;
    return low;
  };
  // Lemire's method: multiply, and draw again in the small biased zone
  const zone = (4294967296 - below) % below;
  for (let i = 0; i < count; i++) {
    let hi: number, lo: number;
    do [hi, lo] = mulHiLo(next32(), below);
    while (lo < zone);
    out[i] = hi;
  }
  return out;
}

export function percentile(sorted: ArrayLike<number>, q: number): number {
  const at = ((sorted.length - 1) * q) / 100;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  const t = at - lo;
  // the same two-sided form as numpy, exact at both ends
  const [x, y] = [sorted[lo], sorted[hi]];
  return t >= 0.5 ? y - (y - x) * (1 - t) : x + (y - x) * t;
}
