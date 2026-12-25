/**
 * 电脑文明的决策。与玩家共用 act() 入口、只用自己探索过的地图。
 * 思路是"按价值排序的启发式"，不搜索：每回合依次处理信条、科研、外交、城市、单位。
 */
import { N, NEIGHBORS, W, colOf, dcol, dist, rowOf, within } from '../geo.ts';
import { BUILDING, DIFFICULTY, DOCTRINE, RULES, TECH, TERRAIN, TRIBE, UNIT, type Effects, type Goal } from '../content.ts';
import { LANDMARK_AT } from '../data/places.ts';
import type { Action, BuildItem, City, Civ, DoctrineId, Fx, GameState, TechId, Unit, UnitType } from '../types.ts';
import { WILD } from '../types.ts';
import { isLit, turnsToFlip } from '../engine/sun.ts';
import { hash01, rand } from '../engine/rng.ts';
import {
  attackable, capitalOf, citiesOf, cityAt, covenant, eraOf, explorePaths, frozen, hasTech, hostile, isExplored, isMilitary, maxCharge, ownerCiv,
  resourceAt, terrainAt, unitById, unitsAt, unitsOf, visibleTo, whyNotFound, canRest,
} from '../engine/world.ts';
import { attackPower, cityPower, odds } from '../engine/combat.ts';
import {
  buildOptions, capOf, forecastDay, forecastNight, housingOf, itemCost, openTechs, techPath, tileYield, tooLate, turnsUntil, type Option,
} from '../engine/economy.ts';
import { gridsOf, linkSpan, linkStands, planLink, ringStatus, ringWith } from '../engine/links.ts';
import { act, doctrineChoices, gridPool, pendingDoctrine, rushCost } from '../engine/actions.ts';
import { complement, militaryPower, refusesCovenant, refusesPeace } from '../engine/diplomacy.ts';

/**
 * 指定一种打法。写了的照着办，没写的照平常那样想。
 * 游戏里的电脑从不指定，各按性格来；这是给 test/players.ts 里代打的脚本留的。
 */
export interface Style {
  goal?: Goal;
  /** 按这个次序选，都不在可选之列才照平常的来 */
  doctrines?: readonly DoctrineId[];
  /** 按这个次序学，学完了再照平常的来 */
  techs?: readonly TechId[];
  /** 眼下要铺到几座城 */
  cities?: (s: GameState) => number;
  /** 整段外交都由它来办 */
  diplomacy?: (s: GameState, me: Civ, run: Run) => void;
  /** 造什么先问它；答不上来，返回空，就照平常的来 */
  build?: (s: GameState, me: Civ, c: City) => BuildItem | null;
}
const FREE: Style = {};
const styles = new WeakMap<Civ, Style>();
const styleOf = (me: Civ): Style => styles.get(me) ?? FREE;

export function think(s: GameState, civ: number, fx: Fx[], style = FREE): void {
  const me = s.civs[civ]!;
  styles.set(me, style);
  const run = (a: Action): boolean => {
    const r = act(s, civ, a);
    if (r.ok) fx.push(...r.fx);
    return r.ok;
  };
  chooseDoctrine(s, me, run);
  chooseResearch(s, me, run);
  (style.diplomacy ?? diplomacy)(s, me, run);
  for (const c of citiesOf(s, civ)) manageCity(s, me, c, run);
  moveUnits(s, me, run);
}

/** 办一件事，返回办成了没有 */
export type Run = (a: Action) => boolean;

/** 这一局想走哪条路：按部族性格加权，由种子决定，整局不变 */
export function goalOf(s: GameState, me: Civ): Goal {
  const list = Object.entries(TRIBE[me.tribe].ai.goals) as [Goal, number][];
  let r = hash01(s.seed, me.id) * list.reduce((n, [, w]) => n + w, 0);
  for (const [g, w] of list) if ((r -= w) < 0) return g;
  return list[0]![0];
}
/** 当下实际在走的路：打不下首都的改去合环，后半局环还差得远的改去攒奔蓝舟 */
function aim(s: GameState, me: Civ): Goal {
  const { goal } = styleOf(me);
  if (goal) return goal;
  let g = goalOf(s, me);
  if (g === 'conquest' && s.turn > RULES.lastTurn * 0.5 && s.cities.filter((c) => c.capitalOf >= 0 && c.civ === me.id).length < 2) g = 'ring';
  if (g === 'ring' && s.turn > RULES.lastTurn * 0.65 && ringStatus(s, me.id).coverage < 0.6) return 'ark';
  return g;
}

// ───────── 信条与科研 ─────────

const DOCTRINE_TASTE: Record<Goal, DoctrineId[]> = {
  ring: ['sunchasers', 'guilds', 'greatworks', 'lampbearers'],
  ark: ['mirrorpriests', 'vigilants', 'silentschool', 'bluegazers'],
  conquest: ['sunchasers', 'nightraiders', 'greatworks', 'lampbearers'],
};
function chooseDoctrine(s: GameState, me: Civ, run: Run): void {
  for (let e = pendingDoctrine(me); e >= 0; e = pendingDoctrine(me)) {
    const taste = DOCTRINE_TASTE[aim(s, me)];
    const choices = doctrineChoices(e);
    const id = styleOf(me).doctrines?.find((d) => choices.includes(d)) ?? choices.find((d) => taste.includes(d)) ?? choices[0]!;
    if (DOCTRINE[id].era !== e || !run({ t: 'doctrine', id })) return;
  }
}

const OPENING: TechId[] = ['moss', 'coldweld', 'relay', 'icecut', 'listen', 'mirror', 'sinter', 'gnomon'];
const GOAL_TECH: Record<Goal, TechId[]> = {
  ring: ['airlock', 'valve', 'alcable', 'flywheel', 'thorium', 'supercable', 'massdriver', 'hull', 'helium3'],
  ark: ['valve', 'deposit', 'airlock', 'radio', 'thorium', 'titanium', 'massdriver', 'hull', 'supercable'],
  conquest: ['fiber', 'flywheel', 'pyrolysis', 'valve', 'titanium', 'rail', 'thorium', 'massdriver', 'hull', 'supercable'],
};
function chooseResearch(s: GameState, me: Civ, run: Run): void {
  if (me.research) return;
  let open = OPENING.filter((t) => !me.techs.includes(t));
  // 南极的冰、别处的苔：先学脚下用得上的
  if (me.tribe === 'south') open = ['icecut' as TechId, ...open.filter((t) => t !== 'icecut')].filter((t) => !me.techs.includes(t));
  const goal = styleOf(me).techs?.find((t) => !me.techs.includes(t)) ?? open[0] ?? GOAL_TECH[aim(s, me)].find((t) => !me.techs.includes(t)) ?? openTechs(me)[0];
  if (goal) run({ t: 'research', tech: techPath(me, goal)[0]! });
}

// ───────── 外交 ─────────

function diplomacy(s: GameState, me: Civ, run: Run): void {
  const ai = TRIBE[me.tribe].ai;
  // 先前的提议还没人答，自己又不情愿了，就收回来
  s.offers = s.offers.filter((o) => o.from !== me.id || (o.kind === 'peace' ? refusesPeace : refusesCovenant)(s, me.id, o.to) === null);
  for (const o of s.civs) {
    if (o.id === me.id || !o.alive) continue;
    const r = s.relations[me.id]![o.id]!;
    if (!r.met) continue;
    const mood = me.attitude[o.id]!;
    if (r.war) {
      // 对方眼看要赢，这仗不能停
      if (o.alarm >= 0) continue;
      const tired = s.turn - r.since > 14 && militaryPower(s, me.id) < militaryPower(s, o.id) * 1.3;
      if ((tired || s.turn - r.since > 26) && rand(s) < 0.2) {
        if (o.human) offer(s, me.id, o.id, 'peace');
        else run({ t: 'peace', civ: o.id });
      }
      continue;
    }
    if (!r.covenant && refusesCovenant(s, me.id, o.id) === null && complement(s, me.id, o.id) > 0.3 && rand(s) < 0.12) {
      if (o.human) offer(s, me.id, o.id, 'covenant');
      else run({ t: 'covenant', civ: o.id });
      continue;
    }
    // 开战：够强、够近、够讨厌
    const d = DIFFICULTY[s.difficulty]!;
    if (r.covenant || s.turn < d.peace) continue;
    const near = citiesOf(s, me.id).some((a) => citiesOf(s, o.id).some((b) => dist(a.tile, b.tile) <= 11));
    const ratio = militaryPower(s, me.id) / Math.max(12, militaryPower(s, o.id));
    if (near && ratio > 1.7 - ai.war * 0.7 && mood < -8 + ai.war * 18 && rand(s) < (0.05 + ai.war * 0.1) * d.war) run({ t: 'war', civ: o.id });
  }
}

export function offer(s: GameState, from: number, to: number, kind: 'peace' | 'covenant'): void {
  if (s.offers.some((x) => x.from === from && x.to === to) || (s.offerCooldown[from] ?? 0) > s.turn) return;
  s.offers.push({ from, to, kind });
  s.offerCooldown[from] = s.turn + 12;
}

// ───────── 城市 ─────────

const threats = (s: GameState, me: Civ, tile: number, r: number): Unit[] => {
  const v = visibleTo(s, me.id);
  return s.units.filter((u) => v[u.tile] && hostile(s, me.id, u.civ) && isMilitary(u) && dist(u.tile, tile) <= r);
};

function manageCity(s: GameState, me: Civ, c: City, run: Run): void {
  if (c.pop >= housingOf(s, c)) {
    if (c.focus !== 'prod') run({ t: 'focus', city: c.id, focus: 'prod' });
  } else if (c.pop < 4 && c.focus !== 'water') run({ t: 'focus', city: c.id, focus: 'water' });
  else if (c.pop >= 4 && c.focus !== 'balanced') run({ t: 'focus', city: c.id, focus: 'balanced' });

  const danger = threats(s, me, c.tile, 4);
  const guarded = unitsAt(s, c.tile).some((u) => u.civ === me.id && isMilitary(u));
  const settling = c.item?.k === 'unit' && c.item.id === 'settler';
  if (danger.length && !guarded && !(c.item?.k === 'unit' && !settling)) {
    const u = bestUnit(s, me, c);
    if (u) run({ t: 'build', city: c.id, item: { k: 'unit', id: u } });
  }
  if (!c.item || (c.item.k === 'project' && (c.item.id === 'stargaze' || c.item.id === 'storelight'))) {
    const it = choose(s, me, c);
    if (it) run({ t: 'build', city: c.id, item: it });
  }
  // 光多得用不完、或者大敌当前时急造
  const pool = gridPool(s, c);
  const cost = c.item ? rushCost(s, c) : 0;
  const saving = !tooLate(s) && (me.arkBuilt || (c.item?.k === 'project' && c.item.id === 'ark'));
  if (c.item && c.awake && !saving && isLit(s, c.tile) && turnsToFlip(s, c.tile) > 5 && cost > 6 && cost < pool * (danger.length ? 0.9 : 0.4)) run({ t: 'rush', city: c.id });
  if (me.arkBuilt && me.arkArrives < 0 && c.buildings.includes('massdriver')) run({ t: 'launch', city: c.id });
}

function bestUnit(s: GameState, me: Civ, c: City): UnitType | null {
  const want: UnitType[] = ['titanguard', 'railgun', 'flywheelcar', 'mirrorarray', 'leaper', 'ironguard', 'slinger'];
  const opts = buildOptions(s, c).filter((o) => o.item.k === 'unit' && !o.why).map((o) => (o.item as { id: UnitType }).id);
  const own = unitsOf(s, me.id);
  const siege = own.filter((u) => UNIT[u.type].ranged).length;
  const melee = own.filter((u) => isMilitary(u) && !UNIT[u.type].ranged).length;
  for (const u of want) {
    if (!opts.includes(u)) continue;
    const ranged = !!UNIT[u].ranged;
    if (ranged && siege > melee + 1 && opts.some((x) => !UNIT[x].ranged && x !== 'scout' && x !== 'settler')) continue;
    return u;
  }
  return null;
}

function choose(s: GameState, me: Civ, c: City): BuildItem | null {
  const style = styleOf(me);
  const asked = style.build?.(s, me, c);
  if (asked) return asked;
  const ai = TRIBE[me.tribe].ai;
  const goal = aim(s, me);
  const opts = buildOptions(s, c).filter((o) => !o.why);
  const mine = citiesOf(s, me.id);
  const army = unitsOf(s, me.id).filter(isMilitary);
  const scouts = army.filter((u) => u.type === 'scout').length;
  const atWar = s.civs.some((o) => o.id !== me.id && o.alive && s.relations[me.id]![o.id]!.war);
  const has = (k: BuildItem['k'], id?: string): Option | undefined => opts.find((o) => o.item.k === k && (!id || ('id' in o.item && o.item.id === id)));

  // 胜利工程优先。算上路上的回合，赶不到来客前头的就不造了
  const ark = has('project', 'ark');
  const driver = has('building', 'massdriver');
  if (ark || driver) {
    const f = forecastDay(s, c);
    const inTime = (cost: number): boolean => s.turn + turnsUntil(f, cost - c.stock, (y) => y.prod) + RULES.arkFlight <= RULES.lastTurn;
    if (ark && inTime(ark.cost)) return ark.item;
    if (driver && (goal === 'ark' || hasTech(me, 'hull')) && inTime(driver.cost + itemCost(s, c, { k: 'project', id: 'ark' }))) return driver.item;
  }

  const guards = army.length - scouts;
  if (guards < Math.min(2, mine.length)) {
    const u = bestUnit(s, me, c);
    if (u) return { k: 'unit', id: u };
  }
  if (s.turn < 12 && scouts < 1) return { k: 'unit', id: 'scout' };

  // 接通光网：分裂的光网是最浪费的事
  const links = opts.filter((o) => o.item.k === 'link').sort((a, b) => a.cost - b.cost);
  if (links.length) {
    const end = (o: Option): City => s.cities.find((x) => x.id === (o.item as { to: number }).to)!;
    const grid = gridsOf(s, me.id).find((g) => g.some((x) => x.id === c.id))!;
    const cross = links.find((o) => end(o).civ === me.id && !grid.some((x) => x.id === end(o).id));
    if (cross) return cross.item;
    // 同一光网内的第二条边、通往盟友的边，只有能把光环推远或合拢时才值得
    if (goal === 'ring' || me.techs.includes('supercable')) {
      let bestLink: BuildItem | null = null;
      let bg = 0;
      for (const o of links) {
        const g = ringGain(s, me, c, end(o)) / Math.sqrt(o.cost);
        if (g > bg) {
          bg = g;
          bestLink = o.item;
        }
      }
      if (bestLink) return bestLink;
    }
  }

  const settlers = unitsOf(s, me.id).filter((u) => u.type === 'settler').length + mine.filter((x) => x.item?.k === 'unit' && x.item.id === 'settler').length;
  const usual = goal === 'ring' ? Math.min(14, 2 + Math.floor(s.turn / DIFFICULTY[s.difficulty]!.pace)) : Math.min(9, 2 + Math.floor((s.turn + 4) / (19 - ai.expand * 9)));
  const wantCities = style.cities?.(s) ?? usual;
  if (has('unit', 'settler') && settlers < (goal === 'ring' ? 2 : 1) && mine.length < wantCities && c.pop >= 2 && s.turn < RULES.lastTurn * 0.8 && bestSite(s, me, c.tile) >= 0) return { k: 'unit', id: 'settler' };

  const wantArmy = mine.length + 1 + (atWar ? 3 : 0) + Math.floor(ai.war * (1 + s.turn / 24));
  const night = forecastNight(s, c).asleep;
  const full = c.pop >= housingOf(s, c) - 1;
  // 要发射奔蓝舟，先得有装得下那么多光的电池
  const pad = goal === 'ark' && eraOf(me) >= 3 && gridsOf(s, me.id)[0]!.reduce((n, x) => n + capOf(s, x), 0) < RULES.arkEnergy + 40;
  const value = (f: Effects): number => {
    const day = Math.max(4, c.last.prod);
    return (
      (f.cap ?? 0) * (pad ? 0.12 : 0) +
      (f.cap ?? 0) * (night > 0 ? 0.11 * Math.min(1, night / 6) : 0.01) +
      ((f.prod ?? 0) + (f.mirrorProd ?? 0) * 0.65 + (f.prodPct ?? 0) * day) * 1.4 +
      ((f.sci ?? 0) * 1.3 + (f.sciPct ?? 0) * (c.pop + 4)) * (0.8 + ai.sci * 0.6) +
      (f.water ?? 0) * (full ? 0.3 : 1.7) +
      (f.housing ?? 0) * (full ? 2 : 0.3) +
      (f.nightSave ?? 0) * c.pop * (night > 0 ? 0.6 : 0.1) +
      ((f.steadyLight ?? 0) * 0.45 + (f.dayLight ?? 0) * 0.2) * (night > 0 ? 1.4 : 0.35) +
      (f.defense ?? 0) * (atWar ? 7 : 2.5)
    );
  };
  let best: BuildItem | null = null;
  let bv = 0;
  for (const o of opts) {
    let v = 0;
    if (o.item.k === 'building' && o.item.id !== 'massdriver') {
      v = value(BUILDING[o.item.id].fx) / Math.max(14, o.cost) ** 0.85;
      if (o.item.id === 'radioear') v *= 1.2;
      if (BUILDING[o.item.id].wonder) v *= c.last.prod > 9 ? 0.9 : 0.35;
    }
    if (v > bv) {
      bv = v;
      best = o.item;
    }
  }
  if (guards < wantArmy) {
    const u = bestUnit(s, me, c);
    const uv = (0.07 + (atWar ? 0.12 : 0) + ai.war * 0.05) * (1 + (wantArmy - guards) * 0.15);
    if (u && uv > bv) return { k: 'unit', id: u };
  }
  return best ?? { k: 'project', id: 'stargaze' };
}

/** 架上这条光路后，光环能多覆盖几列；能合拢则给一个大数 */
function ringGain(s: GameState, me: Civ, a: City, b: City): number {
  const path = planLink(s, me, a, b);
  if (!path) return 0;
  const old = ringStatus(s, me.id);
  if (old.closed) return 0;
  const now = ringWith(s, me.id, a, b, path);
  return now.closed ? 99 : Math.max(0, Math.round((now.coverage - old.coverage) * W) - 1);
}

// ───────── 选址 ─────────

function siteValue(s: GameState, me: Civ, t: number, from: number, cover: Uint8Array | null = null): number {
  let v = 0;
  const ys: number[] = [];
  for (const x of within(t, 2)) {
    if (!isExplored(me, x) || (s.owner[x]! >= 0 && ownerCiv(s, x) !== me.id)) continue;
    const y = TERRAIN[terrainAt(s, x)].yields;
    const r = resourceAt(s, x);
    let q = y.light * 0.35 + y.prod + y.water * 1.4;
    if (r === 'i' || r === 'l') q += 3.4;
    else if (r === 'v') q += 4;
    else if (r === 'K' || r === 'T') q += 3.2;
    else if (r === 'f' || r === 'g') q += 2.4;
    else if (r === 'a') q += 1.2;
    ys.push(q);
  }
  ys.sort((a, b) => b - a);
  for (let i = 0; i < Math.min(8, ys.length); i++) v += ys[i]! * (1 - i * 0.08);
  if (resourceAt(s, t) === 't') v += 9;
  // 峰顶的城没有黑夜，还能整天观星
  if (terrainAt(s, t) === 'e') v += 9;
  const mine = citiesOf(s, me.id);
  let near = Infinity;
  let col = Infinity;
  for (const c of mine) {
    near = Math.min(near, dist(c.tile, t));
    col = Math.min(col, Math.abs(dcol(c.tile, t)));
  }
  if (mine.length) {
    const span = Math.max(RULES.linkSpan.relay, linkSpan(s, me));
    // 能接上光网的地方才是好地方；东西向拉开比南北向值钱
    if (near <= span) v += 5 + Math.min(col, span) * 0.8;
    else v -= (near - span) * 1.6;
    // 想合拢光环的，愿意为多盖几列经度多走路，而且尽量守在同一条纬线上
    if (cover) {
      const row = Math.max(6, Math.min(23, rowOf(capitalOf(s, me.id)?.tile ?? t)));
      v += 1.4 * Math.min(col, span) - 2 * Math.max(0, Math.abs(rowOf(t) - row) - 1);
      if (near <= span && !cover[colOf(t)]) v += 1.6 * Math.min(col, span);
    }
  }
  for (const c of s.cities) if (c.civ !== me.id && isExplored(me, c.tile) && dist(c.tile, t) <= 5) v -= 5;
  return v - dist(from, t) * 0.75;
}

export function bestSite(s: GameState, me: Civ, from: number): number {
  let best = -1;
  let bv = 9;
  const cover = aim(s, me) === 'ring' ? ringStatus(s, me.id).cols : null;
  for (let t = 0; t < N; t++) {
    if (!isExplored(me, t) || dist(from, t) > 14 || whyNotFound(s, me.id, t)) continue;
    if (s.units.some((u) => u.civ === me.id && u.type === 'settler' && u.goto >= 0 && dist(u.goto, t) < 3 && u.tile !== from)) continue;
    const v = siteValue(s, me, t, from, cover);
    if (v > bv) {
      bv = v;
      best = t;
    }
  }
  return best;
}

/** 给玩家的拓荒队推荐附近的建城点，由好到差 */
export function suggestSites(s: GameState, civ: number, from: number, reach = 7): number[] {
  const me = s.civs[civ]!;
  const all: { t: number; v: number }[] = [];
  // 首领劝人往东西走六七格，推荐的地方得和他说的一致：贴着老城的往后排
  const cols = citiesOf(s, civ).map((c) => c.tile);
  const near = (t: number): number => 1.4 * Math.max(0, 6 - Math.min(6, ...cols.map((c) => Math.abs(dcol(c, t)))));
  for (const t of within(from, reach)) if (isExplored(me, t) && !whyNotFound(s, civ, t)) all.push({ t, v: siteValue(s, me, t, from) - near(t) });
  all.sort((a, b) => b.v - a.v);
  const out: number[] = [];
  for (const { t } of all) {
    if (out.every((o) => dist(o, t) >= 2)) out.push(t);
    if (out.length >= 4) break;
  }
  return out;
}

// ───────── 单位 ─────────

function moveUnits(s: GameState, me: Civ, run: Run): void {
  const ids = unitsOf(s, me.id).map((u) => u.id);
  const posts = assignGuards(s, me);
  const spare = unitsOf(s, me.id).filter((u) => isMilitary(u) && u.type !== 'scout' && !posts.has(u.id));
  const snip = assignCutter(s, me, spare);
  const front = campaign(s, me, spare.filter((u) => u.id !== snip.unit));
  for (const id of ids) {
    const u = unitById(s, id);
    if (!u) continue;
    if (u.type === 'settler') settle(s, me, u, run);
    else if (u.type === 'scout') scout(s, me, u, run);
    else if (u.order === 'cut') continue;
    else if (id === snip.unit) snipe(s, me, u, snip.tile, run);
    else fight(s, me, u, posts.get(id) ?? -1, front, run);
  }
}

/** 剪线手：每族同时只派一支，挑最快能到、又不在城市眼皮底下的一格光路 */
function assignCutter(s: GameState, me: Civ, spare: Unit[]): { unit: number; tile: number } {
  const none = { unit: -1, tile: -1 };
  const foes = s.links.filter((l) => hostile(s, me.id, l.civ) && linkStands(s, l));
  if (!foes.length || !spare.length) return none;
  // 已经占住断口的，守着别走
  const holding = spare.find((u) => foes.some((l) => l.cutTile === u.tile));
  if (holding) return { unit: holding.id, tile: holding.tile };
  const spots = new Map<number, number>();
  for (const l of foes) {
    if (l.cutTile >= 0) continue;
    const c = s.civs[l.civ]!;
    const want = c.ringOn ? -12 : c.alarm >= 0 ? -6 : 0;
    const eyes = citiesOf(s, l.civ);
    for (const t of l.path) {
      if (!isExplored(me, t) || eyes.some((x) => dist(x.tile, t) <= (x.awake ? 2 : 0))) continue;
      spots.set(t, Math.min(spots.get(t) ?? Infinity, want));
    }
  }
  let best = none;
  let bv = 16;
  const vis = visibleTo(s, me.id);
  for (const u of spare.filter((x) => x.hp > 50 && !frozen(x)).slice(0, 4))
    for (const [t, p] of explorePaths(s, u, { maxTurns: 6, fog: true })) {
      const want = spots.get(t);
      if (want === undefined || !canRest(s, u, t, vis)) continue;
      const v = p.turns * 4 + want;
      if (v < bv) {
        bv = v;
        best = { unit: u.id, tile: t };
      }
    }
  return best;
}

function snipe(s: GameState, me: Civ, u: Unit, tile: number, run: Run): void {
  if (u.tile !== tile) run({ t: 'move', unit: u.id, to: tile });
  const v = unitById(s, u.id);
  if (!v || v.mp <= 0) return;
  if (!run({ t: 'cut', unit: v.id })) strike2(s, v, run);
}

/** 眼下的战役：打哪座城、在哪集结、现在能不能动身 */
interface Front { city: City; rally: number; go: boolean }
function campaign(s: GameState, me: Civ, force: Unit[]): Front | null {
  const city = pickTarget(s, me);
  if (!city) return null;
  const rally = citiesOf(s, me.id).sort((a, b) => dist(a.tile, city.tile) - dist(b.tile, city.tile))[0]!.tile;
  const far = dist(rally, city.tile);
  // 已经压到城下的不回头；否则等人到齐、一轮下来能打掉半条命再走
  if (force.some((u) => dist(u.tile, city.tile) <= 3 && far > 4)) return { city, rally, go: true };
  const ready = force.filter((u) => u.hp > 45 && !frozen(u) && (dist(u.tile, rally) <= 3 || dist(u.tile, city.tile) < far));
  const hit = ready.reduce((n, u) => n + (odds(s, u, city.tile)?.deal ?? 0), 0);
  return { city, rally, go: ready.length >= 3 && ready.some((u) => !UNIT[u.type].ranged) && hit >= city.hp * 0.5 };
}

function settle(s: GameState, me: Civ, u: Unit, run: Run): void {
  if (!citiesOf(s, me.id).length) {
    // 首都尽快落地：只在脚边一格内挑，旁边有熔岩管就挪过去
    const spot = within(u.tile, 1).filter((t) => !whyNotFound(s, me.id, t)).sort((a, b) => siteValue(s, me, b, u.tile) - siteValue(s, me, a, u.tile))[0];
    if (spot !== undefined && spot !== u.tile) run({ t: 'move', unit: u.id, to: spot });
    if (run({ t: 'found', unit: u.id })) return;
  }
  if (u.goto === u.tile || u.goto < 0 || whyNotFound(s, me.id, u.goto)) {
    if (u.goto === u.tile && run({ t: 'found', unit: u.id })) return;
    const t = bestSite(s, me, u.tile);
    if (t === u.tile || (t < 0 && s.turn > 60)) {
      run({ t: 'found', unit: u.id });
      return;
    }
    u.goto = t;
  }
  if (u.goto < 0) return;
  const goal = u.goto;
  if (!run({ t: 'move', unit: u.id, to: goal })) {
    u.goto = -1;
    return;
  }
  const v = unitById(s, u.id);
  if (v && v.tile === goal && v.mp > 0) run({ t: 'found', unit: v.id });
  else if (v) v.goto = goal;
}

export function scout(s: GameState, me: Civ, u: Unit, run: Run): void {
  const paths = explorePaths(s, u, { maxTurns: 6, fog: true });
  const vis = visibleTo(s, me.id);
  let best = -1;
  let bv = -Infinity;
  // 体光见底先找太阳
  const thirsty = u.charge <= 3 && !isLit(s, u.tile);
  for (const [t, p] of paths) {
    if (t === u.tile || !canRest(s, u, t, vis)) continue;
    // 体光在太阳西移之后才结算，要看到站之后的下一回合还亮不亮
    const lit = isLit(s, t, s.turn + p.turns + 1);
    let fresh = 0;
    if (!thirsty) {
      for (const x of within(t, 2)) if (!isExplored(me, x)) fresh++;
      // 认得出、还没走到跟前的地标，顺路去看看
      for (const x of within(t, 1)) if (LANDMARK_AT.has(x) && isExplored(me, x) && !me.landmarks.includes(LANDMARK_AT.get(x)!.id)) fresh += 5;
    }
    const v = thirsty ? (lit ? 10 : 0) - p.turns * 3 : Math.min(9, fresh) - p.turns * 1.6 + (lit ? 2 : -1.5);
    if ((thirsty || fresh > 0) && v > bv) {
      bv = v;
      best = t;
    }
  }
  if (best >= 0) run({ t: 'move', unit: u.id, to: best });
}

/** 每座城指派一名最近的守军 */
function assignGuards(s: GameState, me: Civ): Map<number, number> {
  const out = new Map<number, number>();
  const pool = unitsOf(s, me.id).filter((u) => isMilitary(u) && u.type !== 'scout');
  const cities = citiesOf(s, me.id).sort((a, b) => threats(s, me, b.tile, 5).length - threats(s, me, a.tile, 5).length || b.pop - a.pop);
  for (const c of cities) {
    let bi = -1;
    let bd = 9;
    pool.forEach((u, i) => {
      const d = dist(u.tile, c.tile) + (UNIT[u.type].ranged ? 0 : 0.5);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    if (bi >= 0) out.set(pool.splice(bi, 1)[0]!.id, c.tile);
  }
  return out;
}

/** 选一座敌城作为全军目标：近、弱、最好正在冬眠 */
function pickTarget(s: GameState, me: Civ): City | null {
  const cap = capitalOf(s, me.id);
  if (!cap) return null;
  let best: City | null = null;
  let bv = Infinity;
  for (const c of s.cities) {
    if (!hostile(s, me.id, c.civ) || !isExplored(me, c.tile)) continue;
    const near = Math.min(...citiesOf(s, me.id).map((x) => dist(x.tile, c.tile)));
    // 奔蓝舟全靠投射器引路，打掉它就能把人拦下来
    const ark = s.civs[c.civ]!.arkBuilt && c.buildings.includes('massdriver');
    const v = near * 2 + cityPower(s, c) * 0.25 - (isLit(s, c.tile) ? 0 : 3) - (c.capitalOf >= 0 ? 4 : 0) - (ark ? 14 : 0);
    if (near <= (ark ? 24 : 14) && v < bv) {
      bv = v;
      best = c;
    }
  }
  return best;
}

function fight(s: GameState, me: Civ, u: Unit, post: number, front: Front | null, run: Run): void {
  // 1. 有划算的仗就打
  const strike = (): boolean => {
    let bt = -1;
    let bv = 0;
    for (const t of attackable(s, u)) {
      const o = odds(s, u, t);
      if (!o) continue;
      const c = cityAt(s, t);
      let v = o.deal - o.take * 0.9 + (o.kills ? 40 : 0);
      if (o.take >= u.hp && !o.kills) v -= 60;
      if (c && !UNIT[u.type].ranged && o.kills) v += 80;
      if (v > bv) {
        bv = v;
        bt = t;
      }
    }
    return bt >= 0 && run({ t: 'attack', unit: u.id, to: bt });
  };
  if (strike()) return;

  // 2. 快没电了先回家或去晒太阳
  const lit = isLit(s, u.tile);
  if (!lit && u.charge <= 2 && !UNIT[u.type].nightborn && cityAt(s, u.tile)?.civ !== me.id) {
    const paths = explorePaths(s, u, { maxTurns: 3, fog: true });
    const vis = visibleTo(s, me.id);
    let best = -1;
    let bv = Infinity;
    for (const [t, p] of paths) {
      if (!canRest(s, u, t, vis)) continue;
      const ok = isLit(s, t, s.turn + p.turns + 1) || cityAt(s, t)?.civ === me.id;
      if (ok && p.turns * 10 + dist(u.tile, t) < bv) {
        bv = p.turns * 10 + dist(u.tile, t);
        best = t;
      }
    }
    if (best >= 0 && best !== u.tile) {
      run({ t: 'move', unit: u.id, to: best });
      return;
    }
  }

  // 3. 守军回岗，顺手清理城下之敌
  if (post >= 0) {
    if (u.tile !== post) run({ t: 'move', unit: u.id, to: post });
    const v = unitById(s, u.id);
    if (v && v.mp > 0) strike2(s, v, run);
    return;
  }

  // 4. 机动部队：先救火，再远征，否则到边境待命
  const home = capitalOf(s, me.id);
  const foes = home ? [...citiesOf(s, me.id).flatMap((c) => threats(s, me, c.tile, 5)), ...intruders(s, me)] : [];
  let goal = -1;
  if (foes.length) goal = foes.sort((a, b) => dist(a.tile, u.tile) - dist(b.tile, u.tile))[0]!.tile;
  else if (front && u.hp > 45) {
    if (front.go) goal = front.city.tile;
    else {
      if (dist(u.tile, front.rally) > 2) run({ t: 'move', unit: u.id, to: front.rally });
      return;
    }
  }
  if (goal >= 0) {
    const r = UNIT[u.type].range ?? 1;
    const spot = approach(s, u, goal, r);
    if (spot >= 0 && spot !== u.tile) run({ t: 'move', unit: u.id, to: spot });
    const v = unitById(s, u.id);
    if (v && v.mp > 0) strike2(s, v, run);
    return;
  }
  if (home && dist(u.tile, home.tile) > 5) run({ t: 'move', unit: u.id, to: home.tile });
}

/** 踩在自家光路上的敌人 */
function intruders(s: GameState, me: Civ): Unit[] {
  const mine = s.links.filter((l) => l.civ === me.id && linkStands(s, l));
  if (!mine.length) return [];
  const v = visibleTo(s, me.id);
  return s.units.filter((u) => v[u.tile] && hostile(s, me.id, u.civ) && isMilitary(u) && mine.some((l) => l.path.includes(u.tile)));
}

function strike2(s: GameState, u: Unit, run: Run): void {
  for (const t of attackable(s, u)) {
    const o = odds(s, u, t);
    if (o && (o.kills || o.deal > o.take * 0.9)) {
      run({ t: 'attack', unit: u.id, to: t });
      return;
    }
  }
}

/** 找一个离目标 r 格以内、最快能到的落脚点 */
function approach(s: GameState, u: Unit, goal: number, r: number): number {
  const paths = explorePaths(s, u, { maxTurns: 10, fog: true });
  const vis = visibleTo(s, u.civ);
  let best = -1;
  let bv = Infinity;
  for (const [t, p] of paths) {
    const d = dist(t, goal);
    if (d === 0 || !canRest(s, u, t, vis)) continue;
    const v = Math.max(0, d - r) * 12 + p.turns * 3 - TERRAIN[terrainAt(s, t)].def * 6;
    if (v < bv) {
      bv = v;
      best = t;
    }
  }
  return best;
}

export { maxCharge, frozen, WILD, NEIGHBORS, TECH, covenant, attackPower, itemCost };
