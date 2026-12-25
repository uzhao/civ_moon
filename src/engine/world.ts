/**
 * 世界查询：谁在哪、归谁、能看见什么、能走到哪。
 * 所有派生数据按"版本戳"缓存；任何写状态的代码在改动后必须调用 touch()。
 */
import { N, NEIGHBORS, W, dist, within } from '../geo.ts';
import { RESOURCE, RULES, TECH, TERRAIN, UNIT } from '../content.ts';
import type { City, Civ, GameState, Resource, TechId, Terrain, Unit } from '../types.ts';
import { WILD } from '../types.ts';
import { dayOf, isLit, isNearSide } from './sun.ts';

// ───────── 缓存 ─────────

interface Cache {
  cityById?: Map<number, City>;
  unitById?: Map<number, Unit>;
  unitsByTile?: Map<number, Unit[]>;
  cityByTile?: Map<number, City>;
  visible: Map<number, Uint8Array>;
  roads: Map<number, Set<number>>;
  resources?: Set<string>;
}
const caches = new WeakMap<GameState, Cache>();
const cacheOf = (s: GameState): Cache => {
  let c = caches.get(s);
  if (!c) caches.set(s, (c = { visible: new Map(), roads: new Map() }));
  return c;
};
/** 状态被修改后调用，令派生缓存失效。 */
export const touch = (s: GameState): void => void caches.delete(s);

// ───────── 基本查询 ─────────

export const terrainAt = (s: GameState, i: number): Terrain => s.terrain[i] as Terrain;
export const resourceAt = (s: GameState, i: number): Resource | null =>
  s.resource[i] === '.' ? null : (s.resource[i] as Resource);

export function cityById(s: GameState, id: number): City | undefined {
  const c = cacheOf(s);
  c.cityById ??= new Map(s.cities.map((x) => [x.id, x]));
  return c.cityById.get(id);
}
export function unitById(s: GameState, id: number): Unit | undefined {
  const c = cacheOf(s);
  c.unitById ??= new Map(s.units.map((x) => [x.id, x]));
  return c.unitById.get(id);
}
export function cityAt(s: GameState, tile: number): City | undefined {
  const c = cacheOf(s);
  c.cityByTile ??= new Map(s.cities.map((x) => [x.tile, x]));
  return c.cityByTile.get(tile);
}
export function unitsAt(s: GameState, tile: number): readonly Unit[] {
  const c = cacheOf(s);
  if (!c.unitsByTile) {
    c.unitsByTile = new Map();
    for (const u of s.units) {
      const l = c.unitsByTile.get(u.tile);
      if (l) l.push(u);
      else c.unitsByTile.set(u.tile, [u]);
    }
  }
  return c.unitsByTile.get(tile) ?? [];
}

export const isMilitary = (u: Unit): boolean => !UNIT[u.type].civilian;
export const citiesOf = (s: GameState, civ: number): City[] => s.cities.filter((c) => c.civ === civ);
export const unitsOf = (s: GameState, civ: number): Unit[] => s.units.filter((u) => u.civ === civ);
export const capitalOf = (s: GameState, civ: number): City | undefined =>
  s.cities.find((c) => c.civ === civ && c.capitalOf === civ) ?? citiesOf(s, civ)[0];

/** 格子归属的文明；无主返回 -1 */
export function ownerCiv(s: GameState, tile: number): number {
  const id = s.owner[tile]!;
  return id < 0 ? -1 : (cityById(s, id)?.civ ?? -1);
}

export const hasTech = (c: Civ, t: TechId | null | undefined): boolean => !t || c.techs.includes(t);
export const eraOf = (c: Civ): number => c.techs.reduce((e, t) => Math.max(e, TECH[t].era), 0);
export const hasDoctrine = (c: Civ, d: Civ['doctrines'][number]): boolean => c.doctrines.includes(d);

export function hostile(s: GameState, a: number, b: number): boolean {
  if (a === b) return false;
  if (a === WILD || b === WILD) return true;
  return s.relations[a]![b]!.war;
}
export const covenant = (s: GameState, a: number, b: number): boolean =>
  a !== b && a !== WILD && b !== WILD && s.relations[a]![b]!.covenant;

/** 是否允许进入该格所在领土 */
export function mayEnter(s: GameState, civ: number, tile: number): boolean {
  const o = ownerCiv(s, tile);
  return o < 0 || o === civ || hostile(s, civ, o) || covenant(s, civ, o);
}

/** 文明（含盟友）的城市范围内是否有某种已会利用的资源 */
export function hasResource(s: GameState, civ: number, res: Resource): boolean {
  if (ownsResource(s, civ, res)) return true;
  return s.civs.some((o) => o.id !== civ && o.alive && covenant(s, civ, o.id) && ownsResource(s, o.id, res));
}
const ownsResource = (s: GameState, civ: number, res: Resource): boolean => hasTech(s.civs[civ]!, RESOURCE[res].tech) && holdsResource(s, civ, res);
/** 领土里有没有这样东西，不管会不会用 */
export function holdsResource(s: GameState, civ: number, res: Resource): boolean {
  const c = cacheOf(s);
  if (!c.resources) {
    c.resources = new Set();
    for (let i = 0; i < N; i++) if (s.resource[i] !== '.' && s.owner[i]! >= 0) c.resources.add(ownerCiv(s, i) + s.resource[i]!);
  }
  return c.resources.has(civ + res);
}

// ───────── 单位属性 ─────────

export function unitStr(s: GameState, u: Unit): number {
  if (u.type === 'nightwalker') return UNIT.nightwalker.str + RULES.wildGrow * (dayOf(s.turn) - 1);
  return UNIT[u.type].str;
}
export const frozen = (u: Unit): boolean => u.charge <= 0 && u.type !== 'nightwalker';

/** 黑暗里这一回合掉不掉体光。正面的夜有蓝星照着，两回合才掉一格；背面没有地照，回回都掉 */
export const drains = (tile: number, turn: number): boolean => !isNearSide(tile) || turn % 2 === 0;
/** 原地不动，几回合后冻僵；天亮之前都撑得住、或正在亮着灯的城里，则为 Infinity */
export function frostIn(s: GameState, u: Unit, tile: number = u.tile, from = 0, charge: number = u.charge): number {
  if (u.type === 'nightwalker') return Infinity;
  const home = cityAt(s, tile);
  if (home && home.civ === u.civ && home.awake) return Infinity;
  for (let k = 1; k <= 24; k++) {
    if (isLit(s, tile, s.turn + from + k)) return Infinity;
    if (drains(tile, s.turn + from + k) && --charge <= 0) return k;
  }
  return Infinity;
}

/** 沿 path 走到头时体光还剩多少；turns 是每一格第几回合走到（0 为本回合） */
export function chargeAfter(s: GameState, u: Unit, path: readonly number[], turns: readonly number[]): number {
  const full = maxCharge(s, u);
  let q = u.charge;
  let at = path[0]!;
  for (let k = 1, i = 0; k <= (turns[turns.length - 1] ?? 0); k++) {
    // 回合结束时，人停在这一回合走到的最后一格
    while (i < path.length && turns[i]! < k) at = path[i++]!;
    const c = cityAt(s, at);
    if (isLit(s, at, s.turn + k) || (c?.civ === u.civ && c.awake)) q = full;
    else if (drains(at, s.turn + k)) q = Math.max(0, q - 1);
  }
  return q;
}

export function maxCharge(s: GameState, u: Unit): number {
  const c = s.civs[u.civ];
  return UNIT[u.type].charge + (u.gourd ? 3 : 0) + (c && hasDoctrine(c, 'nightraiders') ? 3 : 0);
}
export function maxMove(s: GameState, u: Unit, turn = s.turn, tile = u.tile): number {
  if (frozen(u)) return 1;
  let m = UNIT[u.type].move;
  const c = s.civs[u.civ];
  if (c && isLit(s, tile, turn)) {
    if (c.tribe === 'tranq') m++;
    if (hasDoctrine(c, 'sunchasers')) m++;
  }
  return m;
}

// ───────── 视野 ─────────

/** 某文明当前可见的格子。1=可见 */
export function visibleTo(s: GameState, civ: number): Uint8Array {
  const c = cacheOf(s);
  let v = c.visible.get(civ);
  if (v) return v;
  v = new Uint8Array(N);
  const see = (tile: number, r: number): void => {
    let n = r + (s.terrain[tile] === 'r' || s.terrain[tile] === 'e' ? 1 : 0);
    // 背面的夜没有地照，是真正的黑
    if (!isLit(s, tile) && !isNearSide(tile)) n--;
    for (const t of within(tile, Math.max(1, n))) v![t] = 1;
  };
  for (const u of s.units) if (u.civ === civ) see(u.tile, UNIT[u.type].vision);
  for (const k of s.cities) if (k.civ === civ) see(k.tile, 2 + (k.buildings.includes('earstone') ? 2 : 0));
  for (let i = 0; i < N; i++) if (s.owner[i]! >= 0 && ownerCiv(s, i) === civ) v[i] = 1;
  // 谁在光路上动剪子，两头塔上的人看得见
  for (const u of s.units) if (u.order === 'cut' && s.links.some((l) => l.civ === civ && l.cutTile < 0 && l.path.includes(u.tile))) v[u.tile] = 1;
  c.visible.set(civ, v);
  return v;
}

export const isExplored = (c: Civ, tile: number): boolean => ((c.explored[tile >> 5]! >>> (tile & 31)) & 1) === 1;
export function markExplored(c: Civ, tile: number): boolean {
  if (isExplored(c, tile)) return false;
  c.explored[tile >> 5] = (c.explored[tile >> 5]! | (1 << (tile & 31))) >>> 0;
  return true;
}

// ───────── 光路即道路 ─────────

const edgeKey = (a: number, b: number): number => (a < b ? a * N + b : b * N + a);
export function roadsOf(s: GameState, civ: number): Set<number> {
  const c = cacheOf(s);
  let r = c.roads.get(civ);
  if (!r) {
    r = new Set();
    for (const l of s.links)
      if (l.civ === civ && l.cutTile < 0)
        for (let i = 1; i < l.path.length; i++) r.add(edgeKey(l.path[i - 1]!, l.path[i]!));
    c.roads.set(civ, r);
  }
  return r;
}

// ───────── 移动与寻路 ─────────

export function moveCost(s: GameState, u: Unit, from: number, to: number): number {
  if (UNIT[u.type].leap || roadsOf(s, u.civ).has(edgeKey(from, to))) return 1;
  return TERRAIN[terrainAt(s, to)].move;
}

export interface Step {
  /** 第几回合到达（0=本回合） */
  turns: number;
  /** 到达后剩余移动力 */
  left: number;
  prev: number;
}

export interface PathOpts {
  /** 只展开这么多回合以内 */
  maxTurns?: number;
  /** 以该文明的视野判断敌情，避免向玩家泄露迷雾中的单位 */
  fog?: boolean;
  target?: number;
  /** 允许把目标格当成可进入（用于攻击寻路） */
  allowTarget?: boolean;
}

/**
 * 从单位当前位置出发的最短路展开。规则同《文明 5》：只要还有移动力就能进入任意地形，
 * 不足部分扣到 0。标签为 (回合数, 已用移动力)，字典序更小者更优。
 * 每过一回合，移动力按歇脚那一格当时的昼夜重算：有日照加成的人走进黑夜会慢下来。
 */
export function explorePaths(s: GameState, u: Unit, o: PathOpts = {}): Map<number, Step> {
  const vis = o.fog ? visibleTo(s, u.civ) : null;
  const civ = s.civs[u.civ];
  const blocked = new Uint8Array(N);
  for (const x of s.units) if (x.civ !== u.civ && (!vis || vis[x.tile])) blocked[x.tile] = 1;
  for (const c of s.cities) if (c.civ !== u.civ && (!vis || vis[c.tile] || (civ && isExplored(civ, c.tile)))) blocked[c.tile] = 1;
  // 盟约没了、人还在对方地界里：只许在这一家的地界里往外走，不许穿进第三家
  const inside = mayEnter(s, u.civ, u.tile) ? -1 : ownerCiv(s, u.tile);

  const best = new Map<number, Step>([[u.tile, { turns: 0, left: u.mp, prev: -1 }]]);
  const key = (x: Step): number => x.turns * 64 + (32 - x.left);
  const buckets: number[][] = [];
  const push = (t: number, k: number): void => void (buckets[k] ??= []).push(t);
  push(u.tile, key(best.get(u.tile)!));
  for (let k = 0; k < buckets.length; k++) {
    const b = buckets[k];
    if (!b) continue;
    for (let q = 0; q < b.length; q++) {
      const a = b[q]!;
      const sa = best.get(a)!;
      if (key(sa) !== k) continue;
      if (a === o.target) return best;
      for (const n of NEIGHBORS[a]!) {
        const isT = o.allowTarget && n === o.target;
        if (blocked[n] && !isT) continue;
        if (!isT && !mayEnter(s, u.civ, n) && ownerCiv(s, n) !== inside) continue;
        let { turns, left } = sa;
        if (left <= 0) {
          turns++;
          left = maxMove(s, u, s.turn + turns, a);
        }
        if (o.maxTurns !== undefined && turns > o.maxTurns) continue;
        const next: Step = { turns, left: Math.max(0, left - moveCost(s, u, a, n)), prev: a };
        const old = best.get(n);
        if (!old || key(next) < key(old)) {
          best.set(n, next);
          push(n, key(next));
        }
      }
    }
  }
  return best;
}

export function pathTo(s: GameState, u: Unit, to: number, o: PathOpts = {}): number[] | null {
  if (to === u.tile) return [u.tile];
  const m = explorePaths(s, u, { ...o, target: to });
  if (!m.has(to)) return null;
  const path = [to];
  for (let t = m.get(to)!.prev; t >= 0; t = m.get(t)!.prev) path.push(t);
  return path.reverse();
}

/** 谁占着这一格，让这个单位停不下来（同类单位不叠放）。给了 vis 就只管看得见的，免得漏出迷雾里藏着的人 */
export function blocker(s: GameState, u: Unit, tile: number, vis?: Uint8Array): Unit | undefined {
  return unitsAt(s, tile).find((x) => x.id !== u.id && (x.civ !== u.civ ? !vis || vis[tile] : isMilitary(x) === isMilitary(u)));
}
/** 该格能否让这个单位停留 */
export function canRest(s: GameState, u: Unit, tile: number, vis?: Uint8Array): boolean {
  if (blocker(s, u, tile, vis)) return false;
  const c = cityAt(s, tile);
  return !c || c.civ === u.civ;
}

/** 本回合能停留的格子 */
export function reachable(s: GameState, u: Unit): Set<number> {
  const out = new Set<number>();
  if (u.mp <= 0) return out;
  const vis = visibleTo(s, u.civ);
  for (const [t] of explorePaths(s, u, { maxTurns: 0, fog: true })) if (t !== u.tile && canRest(s, u, t, vis)) out.add(t);
  return out;
}

/** 本回合能攻击的格子 */
export function attackable(s: GameState, u: Unit): Set<number> {
  const out = new Set<number>();
  const d = UNIT[u.type];
  if (u.mp <= 0 || d.civilian || frozen(u)) return out;
  const vis = visibleTo(s, u.civ);
  const r = d.range ?? 1;
  for (const t of within(u.tile, r)) {
    if (t === u.tile || !vis[t]) continue;
    const c = cityAt(s, t);
    if (c ? hostile(s, u.civ, c.civ) : unitsAt(s, t).some((x) => hostile(s, u.civ, x.civ))) out.add(t);
  }
  return out;
}

/** 能否在此建城；返回原因，null 为可以 */
export function whyNotFound(s: GameState, civ: number, tile: number): string | null {
  if (terrainAt(s, tile) === 'p') return '永夜坑底冷得站不住脚，不能建城';
  const o = ownerCiv(s, tile);
  if (o >= 0 && o !== civ) return '这里是别人的领土';
  for (const c of s.cities) if (dist(c.tile, tile) < RULES.cityGap) return `离「${c.name}」太近，城市至少相隔 ${RULES.cityGap} 格`;
  return null;
}

/** 正面的城都蒙上了灰的部族，新落在正面的城也照办 */
export function staysDark(s: GameState, civ: number, tile: number): boolean {
  const rest = citiesOf(s, civ).filter((c) => c.tile !== tile && isNearSide(c.tile));
  return isNearSide(tile) && rest.length > 0 && rest.every((c) => c.concealed);
}

export const COLS = W;
