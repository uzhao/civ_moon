/** 可序列化的随机数（mulberry32）。随机状态存在 GameState.rng 里，同种子必同局。 */
export function rand(s: { rng: number }): number {
  s.rng = (s.rng + 0x6d2b79f5) | 0;
  let t = s.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export const randInt = (s: { rng: number }, n: number): number => Math.floor(rand(s) * n);

export function pick<T>(s: { rng: number }, list: readonly T[]): T | undefined {
  return list.length ? list[randInt(s, list.length)] : undefined;
}

/** 由种子和编号算出的固定随机数 0..1，不推进状态 */
export function hash01(seed: number, k: number): number {
  let x = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(k + 1, 0xc2b2ae35);
  x = Math.imul(x ^ (x >>> 15), 0x2c1b3c6d);
  x = Math.imul(x ^ (x >>> 12), 0x297a2d39);
  return ((x ^ (x >>> 15)) >>> 0) / 4294967296;
}
