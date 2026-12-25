/**
 * 经济：格子产出 → 市民分配 → 城市 → 光网 → 文明。
 * plan() 是纯函数，结算与界面预告共用同一份计算，保证"看到的就是会发生的"。
 */
import { NEIGHBORS, TURNS_PER_DAY, dist, within } from '../geo.ts';
import {
  BUILDING, BUILDING_IDS, DIFFICULTY, ERAS, ERA_GATE, FOCUS, PROJECT, RESOURCE, RULES, TECH, TECH_IDS, TERRAIN, TRIBE, UNIT, UNIT_IDS,
  type Effects,
} from '../content.ts';
import type { BuildItem, BuildingId, City, Civ, GameState, Resource, TechId, Yields } from '../types.ts';
import { WILD } from '../types.ts';
import { flaring, isEclipse, isLit, isNearSide, isNoon, turnsToFlip } from './sun.ts';
import {
  capitalOf, citiesOf, cityById, covenant, hasDoctrine, hasResource, hasTech, holdsResource, hostile, isMilitary, resourceAt, terrainAt, unitsAt, unitsOf,
} from './world.ts';
import { gridsOf, linkSpan, linked, planLink } from './links.ts';

export const zero = (): Yields => ({ light: 0, prod: 0, water: 0, sci: 0 });

// ───────── 格子 ─────────

/** 某文明在某回合从一个格子能得到的产出（未计城市加成） */
export function tileYield(s: GameState, civ: Civ, tile: number, turn: number): Yields {
  const t = terrainAt(s, tile);
  const lit = isLit(s, tile, turn);
  const b = TERRAIN[t].yields;
  const out: Yields = { light: lit ? b.light : 0, prod: b.prod, water: b.water, sci: b.sci };
  if (t === 'e' && lit && civ.tribe === 'south') out.light += 2;
  const r = resourceAt(s, tile);
  if (r && hasTech(civ, RESOURCE[r].tech)) {
    const d = RESOURCE[r];
    if (d.steady || lit) out.light += d.bonus.light;
    out.prod += d.bonus.prod;
    out.water += d.bonus.water + (r === 'i' && civ.tribe === 'south' ? 2 : 0);
    out.sci += d.bonus.sci;
  }
  if (!lit) out.prod = Math.floor(out.prod * RULES.nightProd);
  if (lit && flaring(s, turn)) out.light = Math.ceil(out.light * 1.5);
  return out;
}

/** 市中心格：有保底产出 */
export function centerYield(s: GameState, civ: Civ, tile: number, turn: number): Yields {
  const o = tileYield(s, civ, tile, turn);
  if (isLit(s, tile, turn)) o.light = Math.max(RULES.center.light, o.light);
  o.prod = Math.max(RULES.center.prod, o.prod);
  o.water = Math.max(RULES.center.water, o.water);
  return o;
}

// ───────── 城市 ─────────

export function sumFx(c: City): Required<Effects> {
  const o: Required<Effects> = {
    cap: 0, steadyLight: 0, dayLight: 0, prod: 0, mirrorProd: 0, prodPct: 0, water: 0, sci: 0, sciPct: 0,
    housing: 0, nightSave: 0, defense: 0, hp: 0, vision: 0, unitDiscount: 0,
  };
  for (const b of c.buildings) {
    const f = BUILDING[b].fx;
    for (const k of Object.keys(f) as (keyof Effects)[]) o[k] += f[k]!;
  }
  return o;
}

export const isTubeCity = (s: GameState, c: City): boolean => s.resource[c.tile] === 't';

export function capOf(s: GameState, c: City): number {
  return RULES.baseCap + sumFx(c).cap + (s.civs[c.civ]!.tribe === 'proc' ? 10 : 0);
}
export function housingOf(s: GameState, c: City): number {
  return RULES.baseHousing + sumFx(c).housing + (isTubeCity(s, c) ? 3 : 0) + (hasDoctrine(s.civs[c.civ]!, 'airlocklords') ? 1 : 0);
}
/** 每人口夜耗 */
export function nightRate(s: GameState, c: City): number {
  return Math.max(0.5, RULES.nightUpkeep - (isTubeCity(s, c) ? 1 : 0) - sumFx(c).nightSave);
}
/** 夜里整座城的固定取暖 */
export const nightBase = (s: GameState, c: City): number => RULES.nightBase * (isTubeCity(s, c) ? 0.5 : 1);
export const upkeepOf = (s: GameState, c: City, turn: number): number =>
  isLit(s, c.tile, turn) ? c.pop * RULES.dayUpkeep : nightBase(s, c) + c.pop * nightRate(s, c);

export const growthNeed = (pop: number): number => Math.round(10 + 6 * (pop - 1) + 0.8 * (pop - 1) ** 2);

/** 攒水添人，水够了又住得下就多一个；返回是否添了 */
export function grow(s: GameState, c: City, water: number): boolean {
  c.water += water;
  const need = growthNeed(c.pop);
  if (c.pop >= housingOf(s, c)) {
    c.water = Math.min(c.water, need);
    return false;
  }
  if (c.water < need) return false;
  c.water -= need;
  c.pop++;
  return true;
}

/** 可派市民的格子（不含市中心） */
export function workable(s: GameState, c: City): number[] {
  return within(c.tile, 2).filter(
    (t) => t !== c.tile && s.owner[t] === c.id && !unitsAt(s, t).some((u) => hostile(s, c.civ, u.civ)),
  );
}

/** 市民这一回合的去处：下地的格子，留在城里观星（智 +1）的人数，汲霜（水 +1）的人数 */
export interface Shift { worked: number[]; stars: number; frost: number }

export interface CityPlan extends Shift {
  city: City;
  lit: boolean;
  awake: boolean;
  /** 含全部加成的产出；light 为发电量 */
  out: Yields;
  upkeep: number;
}

/** 智识的天时：夜里观星翻倍，永昼峰上的城在背阴处观星 */
export const skyOf = (s: GameState, tile: number, turn: number): number =>
  !isLit(s, tile, turn) ? RULES.nightSci : s.terrain[tile] === 'e' ? RULES.peakSci : 1;

/** 按侧重给每个市民挑活：地里的活不如在城里观星、汲霜，就留在城里 */
function assign(s: GameState, c: City, turn: number, lightW: number): Shift {
  const civ = s.civs[c.civ]!;
  const w = FOCUS[c.focus].w;
  const water = w.water * (c.pop >= housingOf(s, c) ? 0.15 : 1);
  const sci = w.sci * skyOf(s, c.tile, turn);
  const home = Math.max(water, sci);
  const worked = workable(s, c)
    .map((t) => {
      const q = tileYield(s, civ, t, turn);
      return { t, v: q.light * w.light * lightW + q.prod * w.prod + q.water * water + q.sci * sci };
    })
    .filter((x) => x.v >= home)
    .sort((a, b) => b.v - a.v || a.t - b.t)
    .slice(0, c.pop)
    .map((x) => x.t);
  const rest = c.pop - worked.length;
  return { worked, stars: sci >= water ? rest : 0, frost: sci >= water ? 0 : rest };
}

function output(s: GameState, c: City, turn: number, job: Shift, awake: boolean): Yields {
  const civ = s.civs[c.civ]!;
  const lit = isLit(s, c.tile, turn);
  const fx = sumFx(c);
  const o = centerYield(s, civ, c.tile, turn);
  o.sci += job.stars;
  o.water += job.frost;
  for (const t of job.worked) {
    const q = tileYield(s, civ, t, turn);
    o.light += q.light;
    o.prod += q.prod;
    o.water += q.water;
    o.sci += q.sci;
  }
  o.light += fx.steadyLight + (lit ? fx.dayLight : 0);
  o.prod += fx.prod + (lit ? fx.mirrorProd * (isNoon(s, c.tile, turn) ? 2 : 1) : 0);
  o.water += fx.water;
  o.sci += c.pop + fx.sci;
  if (c.buildings.includes('radioear') && !isNearSide(c.tile)) o.sci += RULES.farEar;
  if (c.buildings.includes('w_echohall')) o.sci += 5 * s.civs.filter((x) => covenant(s, c.civ, x.id)).length;
  if (hasDoctrine(civ, 'mirrorpriests')) o.sci += 2 * Number(c.buildings.includes('heliostat')) + 2 * Number(c.buildings.includes('w_firstmirror'));

  let prodPct = 1 + fx.prodPct;
  let sciPct = 1 + fx.sciPct;
  if (civ.tribe === 'far') sciPct += RULES.farSci;
  if (hasDoctrine(civ, 'silentschool')) sciPct += RULES.schoolSci * (isNearSide(c.tile) ? 1 : 2);
  if (!lit && awake && hasDoctrine(civ, 'vigilants')) {
    prodPct += RULES.vigilBonus;
    sciPct += RULES.vigilBonus;
  }
  const ai = civ.human ? 1 : DIFFICULTY[s.difficulty]!.ai * TRIBE[civ.tribe].ai.edge;
  o.prod *= prodPct * ai;
  o.sci *= sciPct * ai * (awake ? skyOf(s, c.tile, turn) : 1);
  if (!awake) {
    // 冬眠：恒定热源仍在发热，水照收，睡着也长个子；其余停摆，只有穴居部睡着也能干一半
    const k = civ.tribe === 'proc' ? 0.5 : 0;
    o.prod *= k;
    o.sci *= k;
  }
  return o;
}

// ───────── 光网 ─────────

export interface GridPlan {
  cities: CityPlan[];
  cap: number;
  /** 结算前的存量 */
  pool: number;
  gen: number;
  need: number;
  /** 单位维护费与盟约进账等城市之外的收支 */
  extra: number;
  /** 「聚能」把料换来的光 */
  fed: number;
  /** 结算后的存量（已封顶） */
  after: number;
  overflow: number;
}

const working = (c: City, id: 'storelight' | 'stargaze'): boolean => c.item?.k === 'project' && c.item.id === id;

export function planGrid(s: GameState, cities: City[], turn: number, pool: number, extra = 0): GridPlan {
  const cap = cities.reduce((n, c) => n + capOf(s, c), 0);
  const litCities = cities.filter((c) => isLit(s, c.tile, turn));
  const gap = Math.max(0, cap - pool);
  const plans = cities.map((c): CityPlan => {
    const lit = isLit(s, c.tile, turn);
    const upkeep = upkeepOf(s, c, turn);
    let job = assign(s, c, turn, lit ? 0.2 : 1);
    if (lit) {
      // 日落前能充满就去干活，充不满才多派人晒太阳
      const left = Math.min(12, turnsToFlip(s, c.tile, turn));
      const net = output(s, c, turn, job, true).light - upkeep;
      if (net * left < gap / Math.max(1, litCities.length) || net < 0) job = assign(s, c, turn, 1);
    }
    return { city: c, lit, awake: true, ...job, out: output(s, c, turn, job, true), upkeep };
  });

  // 受光的城市永远醒着；黑暗中的城市按首都优先、人口次之排队，余量不够的从队尾开始睡。奔蓝舟在途时举国熄灯
  const out = cities.length > 0 && s.civs[cities[0]!.civ]!.arkArrives >= turn;
  for (const p of plans) if (out || (!p.lit && !p.city.vigil)) p.awake = false;
  // 原来的首都丢了，新首都一样排在最前
  const head = cities.length ? capitalOf(s, cities[0]!.civ)?.id : -1;
  const sleepers = plans.filter((p) => !p.lit && p.awake)
    .sort((a, b) => Number(a.city.id === head) - Number(b.city.id === head) || a.city.pop - b.city.pop);
  const gen = plans.reduce((n, p) => n + p.out.light, 0);
  let need = plans.reduce((n, p) => n + (p.awake ? p.upkeep : 0), 0);
  for (const p of sleepers) {
    if (pool + gen + extra - need >= -1e-9) break;
    p.awake = false;
    need -= p.upkeep;
  }
  for (const p of plans) if (!p.awake) p.out = output(s, p.city, turn, p, false);

  const raw = pool + gen + extra - need;
  const overflow = Math.max(0, raw - cap);
  // 溢光折成料，分给醒着的城市
  const up = plans.filter((p) => p.awake);
  if (overflow > 0 && up.length) for (const p of up) p.out.prod += (overflow * RULES.overflowToProd) / up.length;
  // 两个持续项目当场兑现：测天的料换成智，聚能的料存进整张光网
  let fed = 0;
  for (const p of plans) {
    if (working(p.city, 'stargaze')) p.out.sci += p.out.prod / RULES.stargazeRate;
    if (working(p.city, 'storelight')) fed += p.out.prod;
  }
  const kept = Math.max(0, raw - overflow);
  const after = Math.min(cap, kept + fed);
  return { cities: plans, cap, pool, gen, need, extra, fed: after - kept, after, overflow };
}

export interface CivPlan {
  grids: GridPlan[];
  sci: number;
  unitUpkeep: number;
  covenantLight: number;
}

export function unitUpkeep(s: GameState, civ: number): number {
  const free = citiesOf(s, civ).length + RULES.freeUnits;
  return RULES.unitUpkeep * Math.max(0, unitsOf(s, civ).filter(isMilitary).length - free);
}

/** 这位部族的首都此刻是否亮着 */
export function capitalLit(s: GameState, civ: number, turn: number): boolean {
  const cap = s.civs[civ]!.alive && capitalOf(s, civ);
  return !!cap && isLit(s, cap.tile, turn);
}

/** 城外站着好几支交战方的队伍，就算被围 */
export const besieged = (s: GameState, c: City): boolean =>
  s.units.filter((u) => u.civ !== WILD && u.type !== 'scout' && isMilitary(u) && hostile(s, c.civ, u.civ) && dist(u.tile, c.tile) <= RULES.siege.range).length >= RULES.siege.units;

/** 昼夜盟约：只要有一位盟友的首都亮着，自己天黑的首都这一回合的夜耗和多出来的军费就都免了，盟友也不多花，除非首都正被围着；信奉昼夜商盟的，其余天黑的城每座再得几光 */
export function covenantLight(s: GameState, civ: number, cities: City[], turn: number): number {
  if (s.civs[civ]!.arkArrives >= turn || !s.civs.some((o) => covenant(s, civ, o.id) && capitalLit(s, o.id, turn))) return 0;
  const cap = capitalOf(s, civ);
  const cut = !!cap && besieged(s, cap);
  const more = hasDoctrine(s.civs[civ]!, 'daynightleague') ? RULES.leagueLight : 0;
  let n = 0;
  for (const c of cities) {
    if (isLit(s, c.tile, turn)) continue;
    // 首都关掉守夜，省下的只是夜耗，军费照免
    n += c.id !== cap?.id ? more : cut ? 0 : (c.vigil ? upkeepOf(s, c, turn) : 0) + unitUpkeep(s, civ);
  }
  return n;
}

/** 某文明在 turn 回合的完整结算预案（不改状态） */
export function plan(s: GameState, civ: number, turn: number): CivPlan {
  const up = unitUpkeep(s, civ);
  let cov = 0;
  const grids = gridsOf(s, civ).map((cs, i) => {
    const gift = covenantLight(s, civ, cs, turn);
    cov += gift;
    return planGrid(s, cs, turn, cs.reduce((n, c) => n + c.energy, 0), gift - (i === 0 ? up : 0));
  });
  const sci = grids.reduce((n, g) => n + g.cities.reduce((m, p) => m + p.out.sci, 0), 0);
  return { grids, sci, unitUpkeep: up, covenantLight: cov };
}

export interface HourForecast {
  lit: boolean;
  awake: boolean;
  /** 光网存量占容量的比例 0..1 */
  fill: number;
  /** 该时的产出（含全部加成） */
  out: Yields;
}

/** 照现在的侧重与建筑，逐时推演一张光网。途中添了人，夜耗跟着涨，添到三人地界也跟着扩 */
function foresee(s: GameState, civ: number, at: number, hours: number, each: (g: GridPlan) => void): void {
  // 在替身上推演，不动真的城和地界
  const sim: GameState = { ...s, owner: s.owner.slice() };
  const grid = gridsOf(s, civ)[at]!.map((c) => ({ ...c }));
  let pool = grid.reduce((n, c) => n + c.energy, 0);
  const up = at === 0 ? unitUpkeep(s, civ) : 0;
  for (let k = 1; k <= hours; k++) {
    const g = planGrid(sim, grid, s.turn + k, pool, covenantLight(s, civ, grid, s.turn + k) - up);
    pool = g.after;
    each(g);
    for (const q of g.cities) {
      // 聚能与测天后面若排着别的，只做这一回合就轮到下一项
      if (q.city.item && isEndless(q.city.item) && q.city.queue.length) {
        q.city.item = q.city.queue[0]!;
        q.city.queue = q.city.queue.slice(1);
      }
      if (grow(s, q.city, q.out.water)) claimLand(sim, q.city);
    }
  }
}

/** 下回合会不会添人 */
export const growsNext = (s: GameState, c: City): boolean => grow(s, { ...c }, forecastDay(s, c, 1)[0]!.out.water);

/** 这座城未来一整个月日的昼夜、醒睡、电量与产出 */
export function forecastDay(s: GameState, city: City, hours = TURNS_PER_DAY): HourForecast[] {
  const out: HourForecast[] = [];
  foresee(s, city.civ, gridsOf(s, city.civ).findIndex((g) => g.some((c) => c.id === city.id)), hours, (g) => {
    const p = g.cities.find((x) => x.city.id === city.id)!;
    out.push({ lit: p.lit, awake: p.awake, fill: g.cap ? g.after / g.cap : 0, out: p.out });
  });
  return out;
}

/** 每座城这一夜逐回合醒不醒得着：正黑着的从眼下数到天亮，亮着的数下一个完整的黑夜。没有黑夜的城不在其中 */
export function vigils(s: GameState, civ: number): Map<number, boolean[]> {
  const out = new Map<number, boolean[]>();
  gridsOf(s, civ).forEach((cities, at) => {
    const hours = new Map(cities.map((c) => [c.id, [] as { lit: boolean; awake: boolean }[]]));
    foresee(s, civ, at, 2 * TURNS_PER_DAY, (g) => {
      for (const p of g.cities) hours.get(p.city.id)!.push(p);
    });
    for (const c of cities) {
      const f = hours.get(c.id)!;
      const day = (k: number): boolean => f[k]!.lit || (isEclipse(s.turn + 1 + k) && isNearSide(c.tile));
      let a = 0;
      while (a < f.length && day(a)) a++;
      let b = a;
      while (b < f.length && !day(b)) b++;
      if (b > a) out.set(c.id, f.slice(a, b).map((h) => h.awake));
    }
  });
  return out;
}

/** 从第 from 到第 to 回合（0 是下回合，不含 to），和 city 共用一张光网的别的城里有几座会睡着。自己关了守夜的不算 */
export function dozers(s: GameState, city: City, from: number, to: number): number {
  const out = new Set<number>();
  let k = 0;
  foresee(s, city.civ, gridsOf(s, city.civ).findIndex((g) => g.some((c) => c.id === city.id)), to, (g) => {
    if (k++ >= from) for (const p of g.cities) if (!p.awake && p.city.vigil && p.city.id !== city.id) out.add(p.city.id);
  });
  return out.size;
}

/** 逐回合进账 gains，第几回合能攒够 need；预报的这段时间里没有进账则为 Infinity */
export function turnsToSum(gains: number[], need: number): number {
  if (need <= 0) return 1;
  let sum = 0;
  for (let k = 0; k < gains.length; k++) {
    sum += gains[k]!;
    if (sum >= need - 1e-9) return k + 1;
  }
  return sum <= 0 ? Infinity : Math.ceil((need / sum) * gains.length);
}
export const turnsUntil = (f: HourForecast[], need: number, get: (y: Yields) => number): number => turnsToSum(f.map((h) => get(h.out)), need);

/** 全国未来一个月日逐回合的智：夜里翻倍、冬眠停工、添人都算在内 */
export function sciAhead(s: GameState, civ: number, hours = TURNS_PER_DAY): number[] {
  const out = new Array<number>(hours).fill(0);
  gridsOf(s, civ).forEach((_, at) => {
    let k = 0;
    foresee(s, civ, at, hours, (g) => void (out[k++]! += g.cities.reduce((n, p) => n + p.out.sci, 0)));
  });
  return out;
}

export interface NightAhead {
  /** 还有几回合天黑 */
  dusk: number;
  length: number;
  /** 照现在的存法能醒几回合 */
  awake: number;
}
/** 下一个完整的黑夜（正在过的这一夜和赤环都不算）；没有黑夜则为 null。add 是假设城里多出来的一座建筑 */
export function nightAhead(s: GameState, city: City, add?: BuildingId): NightAhead | null {
  // 换一个浅拷贝的局面来假设，缓存按局面对象存放，不会弄脏真的那份
  const at = add ? { ...s, cities: s.cities.map((c) => (c.id === city.id ? { ...c, buildings: [...c.buildings, add] } : c)) } : s;
  const f = forecastDay(at, cityById(at, city.id)!, 2 * TURNS_PER_DAY);
  const eclipsed = (k: number): boolean => isEclipse(s.turn + 1 + k) && isNearSide(city.tile);
  let a = 0;
  if (!isLit(s, city.tile) && !isEclipse(s.turn)) while (a < f.length && !f[a]!.lit) a++;
  while (a < f.length && (f[a]!.lit || eclipsed(a))) a++;
  if (a >= f.length) return null;
  let b = a;
  while (b < f.length && !f[b]!.lit) b++;
  return { dusk: a + 1, length: b - a, awake: f.slice(a, b).filter((h) => h.awake).length };
}

export interface NightForecast {
  /** 还有几回合会睡着；Infinity 表示一整个月日内都不会 */
  sleepIn: number;
  /** 未来一个月日里总共会睡几回合 */
  asleep: number;
}
export function forecastNight(s: GameState, city: City): NightForecast {
  const f = forecastDay(s, city);
  const i = f.findIndex((h) => !h.awake);
  return { sleepIn: i < 0 ? Infinity : i + 1, asleep: f.filter((h) => !h.awake).length };
}

// ───────── 科技 ─────────

export const techCost = (t: TechId): number => TECH[t].cost;
export function whyNotTech(civ: Civ, t: TechId): string | null {
  if (civ.techs.includes(t)) return '已经掌握';
  const d = TECH[t];
  if (d.era > 0) {
    const n = civ.techs.filter((x) => TECH[x].era === d.era - 1).length;
    const gate = ERA_GATE[d.era]!;
    if (n < gate) return `进入${ERAS[d.era]}需要先掌握 ${gate} 项${ERAS[d.era - 1]}科技（现有 ${n}）`;
  }
  const miss = d.pre.filter((p) => !civ.techs.includes(p));
  return miss.length ? `需要先掌握${miss.map((p) => `「${TECH[p].name}」`).join('')}` : null;
}
export const openTechs = (civ: Civ): TechId[] => TECH_IDS.filter((t) => whyNotTech(civ, t) === null);

/** 通往某科技的研究顺序（含纪元门槛的补课） */
export function techPath(civ: Civ, goal: TechId): TechId[] {
  const have = new Set(civ.techs);
  const out: TechId[] = [];
  const need = (t: TechId): void => {
    if (have.has(t)) return;
    for (const p of TECH[t].pre) need(p);
    const e = TECH[t].era;
    if (e > 0) {
      const prev = TECH_IDS.filter((x) => TECH[x].era === e - 1);
      while (prev.filter((x) => have.has(x)).length < ERA_GATE[e]!) {
        // 补课优先选前置最少的，其次便宜的
        const cand = prev.filter((x) => !have.has(x))
          .sort((a, b) => TECH[a].pre.filter((p) => !have.has(p)).length - TECH[b].pre.filter((p) => !have.has(p)).length || TECH[a].cost - TECH[b].cost)[0]!;
        need(cand);
      }
    }
    if (!have.has(t)) {
      have.add(t);
      out.push(t);
    }
  };
  need(goal);
  return out;
}

// ───────── 建造 ─────────

export function itemName(s: GameState, it: BuildItem): string {
  switch (it.k) {
    case 'unit': return UNIT[it.id].name;
    case 'building': return BUILDING[it.id].name;
    case 'project': return PROJECT[it.id].name;
    case 'link': return `光路 → ${cityById(s, it.to)?.name ?? '（已失去的城市）'}`;
  }
}

/** 架一条这么长的光路要多少料：越长越得用好材料 */
export function linkPrice(n: number): number {
  const { linkSpan: span, linkCost: cost } = RULES;
  return n * (n <= span.relay ? cost.relay : n <= span.alcable ? cost.alcable : cost.supercable);
}

export function itemCost(s: GameState, c: City, it: BuildItem): number {
  const civ = s.civs[c.civ]!;
  let n = 0;
  switch (it.k) {
    case 'unit': {
      const d = UNIT[it.id];
      n = d.cost;
      if (it.id === 'settler') {
        n += RULES.settlerStep * civ.settlersBuilt;
        if (civ.tribe === 'tranq') n *= 0.75;
        if (hasDoctrine(civ, 'sunchasers')) n *= 0.7;
      }
      n *= 1 - sumFx(c).unitDiscount;
      break;
    }
    case 'building': {
      const d = BUILDING[it.id];
      n = d.cost;
      if (hasDoctrine(civ, 'guilds')) n *= 0.8;
      if ((d.wonder || it.id === 'massdriver') && hasDoctrine(civ, 'greatworks')) n *= 0.8;
      if (it.id === 'massdriver' && hasDoctrine(civ, 'bluegazers')) n *= 0.7;
      break;
    }
    case 'link': {
      const to = cityById(s, it.to);
      const p = to && planLink(s, civ, c, to);
      n = linkPrice(p ? p.length - 1 : 99);
      if (hasDoctrine(civ, 'greatworks')) n *= 0.6;
      break;
    }
    case 'project':
      n = PROJECT[it.id].cost;
      if (it.id === 'ark' && hasDoctrine(civ, 'bluegazers')) n *= 0.7;
      if (it.id === 'conceal') {
        if (hasTech(civ, 'conceal')) n *= 0.5;
        if (hasDoctrine(civ, 'lampdimmers')) n *= 0.5;
      }
  }
  return Math.max(0, Math.round(n));
}

export const isEndless = (it: BuildItem): boolean => it.k === 'project' && (it.id === 'storelight' || it.id === 'stargaze');

export const sameItem = (a: BuildItem, b: BuildItem): boolean =>
  a.k === b.k && (a.k === 'link' ? a.to === (b as typeof a).to : (a as { id: string }).id === (b as { id: string }).id);

/** 城市范围内（含市中心）有没有某种地形 */
const hasSite = (s: GameState, c: City, site: 'peak' | 'tube'): boolean =>
  site === 'tube' ? isTubeCity(s, c) : within(c.tile, 2).some((t) => s.owner[t] === c.id && s.terrain[t] === 'e');

/** 缺矿缺在哪一步：自己有却不会用，盟友有却不会用，还是谁都没有 */
export function lack(s: GameState, civ: number, r: Resource): string {
  const ore = `「${RESOURCE[r].name}」`;
  const skill = `「${TECH[RESOURCE[r].tech!].name}」`;
  if (holdsResource(s, civ, r)) return `领土里有${ore}，还得学会${skill}才用得上`;
  const ally = s.civs.find((o) => o.id !== civ && o.alive && covenant(s, civ, o.id) && holdsResource(s, o.id, r));
  return ally ? `${TRIBE[ally.tribe].name}有${ore}，可他们还没学会${skill}，用不上` : `领土里得有${ore}。盟友有，而且会用，也算`;
}
/** 比这还绕的光路，不值得拿出来说 */
const DETOUR = 6;

/** 现在才发射奔蓝舟，来客就先到了 */
export const tooLate = (s: GameState): boolean => s.turn + RULES.arkFlight > RULES.lastTurn;
export const LATE = `船要飞 ${RULES.arkFlight} 回合，来客第 ${RULES.lastTurn} 回合就到，赶不上了`;

/** 为什么不能造；null 表示可以。未解锁科技的返回 'hidden'，界面不展示。 */
export function whyNotBuild(s: GameState, c: City, it: BuildItem): string | null {
  const civ = s.civs[c.civ]!;
  switch (it.k) {
    case 'unit': {
      const d = UNIT[it.id];
      if (it.id === 'nightwalker' || !hasTech(civ, d.tech)) return 'hidden';
      if (it.id === 'settler' && c.pop < 2) return '人口至少为 2 才能派出拓荒队';
      if (d.needs && !hasResource(s, c.civ, d.needs)) return lack(s, c.civ, d.needs);
      return null;
    }
    case 'building': {
      const d = BUILDING[it.id];
      if (!hasTech(civ, d.tech)) return 'hidden';
      if (c.buildings.includes(it.id)) return 'hidden';
      if (d.wonder) {
        const w = s.wonders.find((x) => x.id === it.id);
        if (w) return 'hidden';
        // 自己手上正造着的不受影响：别处排队排到了同一座，谁先完工算谁的
        if (!(c.item && sameItem(c.item, it)) && s.cities.some((x) => x.civ === c.civ && x.id !== c.id && x.item?.k === 'building' && x.item.id === it.id)) return '另一座城市正在建造';
      }
      if (it.id === 'massdriver' && s.cities.some((x) => x.civ === c.civ && x.buildings.includes('massdriver'))) return 'hidden';
      if (d.needs && !hasResource(s, c.civ, d.needs)) return lack(s, c.civ, d.needs);
      if (d.site && !hasSite(s, c, d.site)) return d.site === 'peak' ? '城市范围内没有永昼峰' : '须建在熔岩管城市';
      return null;
    }
    case 'link': {
      const to = cityById(s, it.to);
      if (!to || to.id === c.id || (to.civ !== c.civ && !covenant(s, c.civ, to.civ))) return 'hidden';
      if (linkSpan(s, civ) === 0) return 'hidden';
      if (linked(s, c.id, to.id)) return 'hidden';
      if (!(c.item && sameItem(c.item, it)) && to.civ === c.civ && to.item?.k === 'link' && to.item.to === c.id) return '对面已经在往这边架了';
      if (planLink(s, civ, c, to)) return null;
      // 看着够得着却架不成的，说清楚为什么
      const span = linkSpan(s, civ);
      if (dist(c.tile, to.tile) > span) return 'hidden';
      const round = planLink(s, civ, c, to, span + DETOUR);
      return round ? `要绕路，得走 ${round.length - 1} 格，眼下最多架 ${span} 格` : '中间隔着没去过的地方、别的城或别人的领土，绕不过去';
    }
    case 'project': {
      const d = PROJECT[it.id];
      if (!hasTech(civ, d.tech)) return 'hidden';
      if (it.id === 'ark') {
        if (civ.arkBuilt || civ.arkArrives >= 0) return 'hidden';
        if (tooLate(s)) return LATE;
        if (!c.buildings.includes('massdriver')) return '须在有质量投射器的城市建造';
      }
      if (it.id === 'conceal' && (s.turn < RULES.signalTurn || c.concealed)) return 'hidden';
      return null;
    }
  }
}

export interface Option { item: BuildItem; cost: number; why: string | null }
export function buildOptions(s: GameState, c: City): Option[] {
  const all: BuildItem[] = [
    ...UNIT_IDS.map((id): BuildItem => ({ k: 'unit', id })),
    ...BUILDING_IDS.map((id): BuildItem => ({ k: 'building', id })),
    ...s.cities.filter((x) => x.civ === c.civ || covenant(s, c.civ, x.civ)).map((x): BuildItem => ({ k: 'link', to: x.id })),
    { k: 'project', id: 'ark' }, { k: 'project', id: 'conceal' }, { k: 'project', id: 'storelight' }, { k: 'project', id: 'stargaze' },
  ];
  const out: Option[] = [];
  for (const item of all) {
    const why = whyNotBuild(s, c, item);
    if (why !== 'hidden') out.push({ item, cost: itemCost(s, c, item), why });
  }
  return out;
}

// ───────── 领土 ─────────

/** 城市领土：建城时半径 1，人口达到 3 后半径 2；先到先得 */
export function claimLand(s: GameState, c: City): void {
  for (const t of c.pop >= 3 ? within(c.tile, 2) : [c.tile, ...NEIGHBORS[c.tile]!]) if (s.owner[t]! < 0) s.owner[t] = c.id;
}

export const wonderOwner = (s: GameState, id: BuildingId): number => s.wonders.find((w) => w.id === id)?.civ ?? -1;
