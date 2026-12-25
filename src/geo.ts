/**
 * 月面网格与投影。数据管线、规则引擎、渲染器共用这一份几何定义。
 *
 * 世界坐标：尖顶六边形，外接圆半径为 1。x 向东、y 向南。
 * 奇数行向东错半格；东西方向循环，世界宽度 WORLD_W；南北封闭，世界高度 WORLD_H。
 * 经度 -180°..180° 线性铺满 x；纬度经 latOf() 非线性映射到 y，向两极加密，
 * 这样极区能分到可以真正开战的行数，而不是挤成一条线。
 */

export const W = 48;
export const H = 30;
export const N = W * H;
export const SQRT3 = Math.sqrt(3);

export const WORLD_W = W * SQRT3;
export const WORLD_H = 1.5 * (H - 1) + 2;

/** 一个月日的回合数；太阳每回合西移 SUN_COLS 列。 */
export const TURNS_PER_DAY = 24;
export const SUN_COLS = W / TURNS_PER_DAY;

export const idx = (c: number, r: number): number => r * W + (((c % W) + W) % W);
export const colOf = (i: number): number => i % W;
export const rowOf = (i: number): number => (i / W) | 0;

/** 格子中心的世界坐标（x 落在 [0, WORLD_W)）。 */
export const cx = (i: number): number => SQRT3 * (colOf(i) + 0.5 + 0.5 * (rowOf(i) & 1)) % WORLD_W;
export const cy = (i: number): number => 1.5 * rowOf(i) + 1;

/** 世界 y → 纬度（度）。中纬度近似等角，向两极压缩间距。 */
export function latOfY(y: number): number {
  const u = 1 - (2 * y) / WORLD_H;
  return 90 * (0.6 * u + 0.4 * Math.sin((Math.PI / 2) * u));
}

/** 纬度 → 世界 y。latOfY 单调，牛顿迭代几步即收敛。 */
export function yOfLat(lat: number): number {
  let u = lat / 90;
  for (let k = 0; k < 8; k++) {
    const f = 0.6 * u + 0.4 * Math.sin((Math.PI / 2) * u) - lat / 90;
    const d = 0.6 + 0.4 * (Math.PI / 2) * Math.cos((Math.PI / 2) * u);
    u -= f / d;
  }
  return ((1 - u) * WORLD_H) / 2;
}

/** 世界 x → 经度（-180..180，东经为正）。 */
export const lonOfX = (x: number): number => wrap180((x / WORLD_W) * 360 - 180);
export const xOfLon = (lon: number): number => ((wrap180(lon) + 180) / 360) * WORLD_W;

export function wrap180(d: number): number {
  return ((((d + 180) % 360) + 360) % 360) - 180;
}

export const latOf = (i: number): number => latOfY(cy(i));
export const lonOf = (i: number): number => lonOfX(cx(i));

/** 世界坐标 → 所在格子编号；超出南北边界返回 -1。 */
export function tileAt(x: number, y: number): number {
  // 先换到轴向分数坐标再做立方取整
  const q = (SQRT3 / 3) * (x - SQRT3 * 0.5) - (1 / 3) * (y - 1);
  const r = (2 / 3) * (y - 1);
  let rx = Math.round(q);
  let rz = Math.round(r);
  const ry = Math.round(-q - r);
  const dx = Math.abs(rx - q);
  const dz = Math.abs(rz - r);
  const dy = Math.abs(ry + q + r);
  if (dx > dy && dx > dz) rx = -ry - rz;
  else if (dz >= dy) rz = -rx - ry;
  if (rz < 0 || rz >= H) return -1;
  return idx(rx + ((rz - (rz & 1)) >> 1), rz);
}

export const tileAtLatLon = (lat: number, lon: number): number =>
  tileAt(xOfLon(lon), Math.min(WORLD_H - 0.51, Math.max(0.51, yOfLat(lat))));

// 六个方向：东、东北、西北、西、西南、东南
const DC_EVEN = [1, 0, -1, -1, -1, 0];
const DC_ODD = [1, 1, 0, -1, 0, 1];
const DR = [0, -1, -1, 0, 1, 1];

/** 沿方向 d(0..5) 的邻格；越过南北边界返回 -1。 */
export function step(i: number, d: number): number {
  const r = rowOf(i) + DR[d]!;
  if (r < 0 || r >= H) return -1;
  return idx(colOf(i) + (rowOf(i) & 1 ? DC_ODD : DC_EVEN)[d]!, r);
}

export const NEIGHBORS: readonly (readonly number[])[] = Array.from({ length: N }, (_, i) =>
  [0, 1, 2, 3, 4, 5].map((d) => step(i, d)).filter((n) => n >= 0),
);

/** 六边形距离（考虑东西循环）。 */
export function dist(a: number, b: number): number {
  const ra = rowOf(a);
  const rb = rowOf(b);
  const qa = colOf(a) - ((ra - (ra & 1)) >> 1);
  const cb = colOf(b);
  let best = Infinity;
  for (const w of [-W, 0, W]) {
    const qb = cb + w - ((rb - (rb & 1)) >> 1);
    const dq = qa - qb;
    const dr = ra - rb;
    const d = (Math.abs(dq) + Math.abs(dr) + Math.abs(dq + dr)) / 2;
    if (d < best) best = d;
  }
  return best;
}

const WITHIN: number[][][] = [];

/** 距离不超过 n 的所有格子（含自身），按距离由近到远。结果被缓存，调用方不得修改。 */
export function within(i: number, n: number): readonly number[] {
  return ((WITHIN[n] ??= [])[i] ??= spread(i, n));
}

function spread(i: number, n: number): number[] {
  const out = [i];
  const seen = new Set(out);
  let ring = [i];
  for (let k = 0; k < n; k++) {
    const next: number[] = [];
    for (const a of ring)
      for (const b of NEIGHBORS[a]!)
        if (!seen.has(b)) {
          seen.add(b);
          next.push(b);
        }
    out.push(...next);
    ring = next;
  }
  return out;
}

/** 从 a 到 b 的列位移，取东西循环后的最短方向（可为半格）。 */
export function dcol(a: number, b: number): number {
  const d = colOf(b) + 0.5 * (rowOf(b) & 1) - colOf(a) - 0.5 * (rowOf(a) & 1);
  return d > W / 2 ? d - W : d <= -W / 2 ? d + W : d;
}
