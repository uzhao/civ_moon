/**
 * 光路与光网。
 * 城市是节点、光路是边；连通分量共享电池。环月闭合是一个拓扑条件：
 * 给每座城一个"展开后的列坐标"，如果沿光路绕回来时坐标差了整整一圈，环就闭合了。
 */
import { N, NEIGHBORS, W, colOf, dcol, dist, latOf } from '../geo.ts';
import { RULES } from '../content.ts';
import type { City, Civ, GameState, Link } from '../types.ts';
import { capitalOf, citiesOf, cityAt, cityById, covenant, hasDoctrine, hasTech, isExplored, ownerCiv, terrainAt } from './world.ts';
import { TERRAIN } from '../content.ts';

/** 当前科技允许的最大跨度（格）；0 表示还不会架光路 */
export function linkSpan(s: GameState, c: Civ): number {
  const base = hasTech(c, 'supercable') ? RULES.linkSpan.supercable
    : hasTech(c, 'alcable') ? RULES.linkSpan.alcable
    : hasTech(c, 'relay') ? RULES.linkSpan.relay : 0;
  const tower = s.wonders.some((w) => w.id === 'w_lighthouse' && w.civ === c.id);
  return base ? base + (tower ? 1 : 0) : 0;
}

/**
 * 光路是否通着：没被剪断，起点在架设者手里，终点在自己或盟友手里。
 * 通往盟友的光路不共用电池，但算进光环。
 */
export function linkLive(s: GameState, l: Link): boolean {
  if (l.cutTile >= 0 || cityById(s, l.a)?.civ !== l.civ) return false;
  const b = cityById(s, l.b)?.civ;
  return b !== undefined && (b === l.civ || covenant(s, l.civ, b));
}
export const liveLinks = (s: GameState, civ: number): Link[] => s.links.filter((l) => l.civ === civ && linkLive(s, l));

/** 还算数的光路，暂时剪断的也算；一头落到外人手里就作废了 */
export const linkStands = (s: GameState, l: Link): boolean => linkLive(s, l.cutTile < 0 ? l : { ...l, cutTile: -1 });
/** 两城之间还算数的光路。作废的不碍着新主人重架 */
export const linked = (s: GameState, a: number, b: number): Link | undefined => s.links.find((l) => joins(l, a, b) && linkStands(s, l));
export const joins = (l: Link, a: number, b: number): boolean => (l.a === a && l.b === b) || (l.a === b && l.b === a);

/** 我们的几条光路合起来怎么叫：一两条报两头的城名，再多只报条数 */
export const wiresName = (s: GameState, list: readonly Link[]): string => (list.length > 2 ? `我们的 ${list.length} 条光路`
  : `${list.map((l) => `「${cityById(s, l.a)?.name ?? ''}」到「${cityById(s, l.b)?.name ?? ''}」`).join('、')}的光路`);

/** 断口没人管时，几回合后自己接上 */
export const repairTime = (s: GameState, civ: number): number => (hasDoctrine(s.civs[civ]!, 'lampbearers') ? 1 : RULES.linkRepair);

/** 规划两城间的光路；不可达或超出跨度返回 null。优先少走格子，其次走好走的地形。 */
export function planLink(s: GameState, civ: Civ, a: City, b: City, span = linkSpan(s, civ)): number[] | null {
  if (span <= 0 || dist(a.tile, b.tile) > span) return null;
  const ok = (t: number): boolean => {
    if (t === a.tile || t === b.tile) return true;
    if (!isExplored(civ, t) || cityAt(s, t)) return false;
    const o = ownerCiv(s, t);
    return o < 0 || o === civ.id || covenant(s, civ.id, o);
  };
  const cost = new Float64Array(N).fill(Infinity);
  const prev = new Int32Array(N).fill(-1);
  const open = new Set<number>([a.tile]);
  cost[a.tile] = 0;
  while (open.size) {
    let cur = -1;
    for (const t of open) if (cur < 0 || cost[t]! < cost[cur]!) cur = t;
    open.delete(cur);
    if (cur === b.tile) break;
    if (cost[cur]! >= span + 0.99) continue;
    for (const n of NEIGHBORS[cur]!) {
      if (!ok(n)) continue;
      const c = cost[cur]! + 1 + TERRAIN[terrainAt(s, n)].move * 0.01;
      if (c < cost[n]!) {
        cost[n] = c;
        prev[n] = cur;
        open.add(n);
      }
    }
  }
  if (cost[b.tile] === Infinity) return null;
  const path = [b.tile];
  while (path[path.length - 1] !== a.tile) path.push(prev[path[path.length - 1]!]!);
  return path.length - 1 <= span ? path.reverse() : null;
}

/** 按连通分量分组的城市。首都所在的光网排在最前。 */
export function gridsOf(s: GameState, civ: number): City[][] {
  const cities = citiesOf(s, civ);
  const root = new Map(cities.map((c) => [c.id, c.id]));
  const find = (x: number): number => {
    while (root.get(x) !== x) x = root.get(x)!;
    return x;
  };
  for (const l of liveLinks(s, civ)) if (root.has(l.b)) root.set(find(l.a), find(l.b));
  const groups = new Map<number, City[]>();
  for (const c of cities) {
    const r = find(c.id);
    const g = groups.get(r);
    if (g) g.push(c);
    else groups.set(r, [c]);
  }
  const cap = capitalOf(s, civ)?.id;
  return [...groups.values()].sort((x, y) => Number(y.some((c) => c.id === cap)) - Number(x.some((c) => c.id === cap)) || y.length - x.length);
}

export interface RingStatus {
  /** 首尾相接绕月一周，每列都在中低纬有光路，且自己架的不少于规定比例 */
  closed: boolean;
  /** 最大的一张网覆盖的经度比例 0..1，盟友的光路也算 */
  coverage: number;
  /** 其中自己架的 */
  own: number;
  /** 各列由谁覆盖：0 没有，1 自己，2 盟友 */
  cols: Uint8Array;
}

/** 这一格的光路算不算进光环 */
export const inBelt = (tile: number): boolean => Math.abs(latOf(tile)) <= RULES.ringLat;

const shift = (path: number[]): number => {
  let d = 0;
  for (let i = 1; i < path.length; i++) d += dcol(path[i - 1]!, path[i]!);
  return d;
};

export function ringStatus(s: GameState, civ: number): RingStatus {
  const ally = (c: number | undefined): boolean => c !== undefined && (c === civ || covenant(s, civ, c));
  const adj = new Map<number, { to: number; d: number; path: number[]; mine: boolean }[]>();
  const add = (a: number, to: number, d: number, path: number[], mine: boolean): void => {
    const l = adj.get(a);
    if (l) l.push({ to, d, path, mine });
    else adj.set(a, [{ to, d, path, mine }]);
  };
  for (const l of s.links) {
    if (!ally(l.civ) || !linkLive(s, l) || !ally(cityById(s, l.b)?.civ)) continue;
    const d = shift(l.path);
    add(l.a, l.b, d, l.path, l.civ === civ);
    add(l.b, l.a, -d, l.path, l.civ === civ);
  }
  const best: RingStatus = { closed: false, coverage: 0, own: 0, cols: new Uint8Array(W) };
  const pos = new Map<number, number>();
  for (const c of citiesOf(s, civ)) {
    if (pos.has(c.id)) continue;
    pos.set(c.id, 0);
    const cols = new Uint8Array(W);
    let around = false;
    const stack = [c.id];
    while (stack.length) {
      const a = stack.pop()!;
      const home = cityById(s, a)!;
      const k = colOf(home.tile);
      if (inBelt(home.tile)) cols[k] = home.civ === civ ? 1 : cols[k] || 2;
      for (const e of adj.get(a) ?? []) {
        for (const t of e.path) {
          if (!inBelt(t)) continue;
          if (e.mine) cols[colOf(t)] = 1;
          else cols[colOf(t)] ||= 2;
        }
        const p = pos.get(a)! + e.d;
        const q = pos.get(e.to);
        if (q === undefined) {
          pos.set(e.to, p);
          stack.push(e.to);
        } else if (Math.abs(q - p) > W / 2) around = true;
      }
    }
    let own = 0;
    let all = 0;
    for (const x of cols) {
      if (x) all++;
      if (x === 1) own++;
    }
    const closed = around && all === W && own >= W * RULES.ringShare;
    if (closed || (!best.closed && all / W > best.coverage)) Object.assign(best, { closed, coverage: all / W, own: own / W, cols });
  }
  return best;
}

/** 假如沿 path 架上 a 到 b 这条光路，光环会是什么样。局面不变 */
export function ringWith(s: GameState, civ: number, a: City, b: City, path: number[]): RingStatus {
  s.links.push({ id: -1, civ, a: a.id, b: b.id, path, cutTile: -1, cutUntil: 0 });
  const r = ringStatus(s, civ);
  s.links.pop();
  return r;
}
