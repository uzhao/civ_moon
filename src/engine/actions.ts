/**
 * 动作：玩家与电脑改变世界的唯一入口。
 * check() 只判断合法性并返回给玩家看的中文理由；act() 先 check 再执行。
 */
import { N, dist, within } from '../geo.ts';
import { BUILDING, DOCTRINE, DOCTRINE_IDS, ERAS, RULES, TECH, TRIBE, UNIT } from '../content.ts';
import type { Action, City, Civ, Fx, GameState, Link, LogEntry, Unit } from '../types.ts';
import { MOON } from '../data/moon.ts';
import { LANDMARK_AT } from '../data/places.ts';
import { isEclipse, isLit, isNearSide } from './sun.ts';
import {
  attackable, canRest, capitalOf, citiesOf, cityAt, cityById, covenant, eraOf, frozen, hasTech, hostile, isExplored, isMilitary, markExplored, maxCharge, maxMove,
  mayEnter, moveCost, ownerCiv, pathTo, staysDark, touch, unitById, unitsAt, visibleTo, whyNotFound,
} from './world.ts';
import { checkAlive, resolveAttack } from './combat.ts';
import { LATE, claimLand, growsNext, isEndless, itemCost, techCost, techPath, tooLate, whyNotBuild, whyNotTech } from './economy.ts';
import { gridsOf, linkStands, repairTime, wiresName } from './links.ts';
import { giftValue, grudge, refusesCovenant, refusesPeace, setRel, shiftAttitude } from './diplomacy.ts';
import { log } from './log.ts';

export type Result = { ok: true; fx: Fx[] } | { ok: false; why: string };
export const GIFT = 30;

/** 尚未做出的信条抉择所属的纪元；没有则返回 -1 */
export function pendingDoctrine(c: Civ): number {
  for (let e = 1; e <= eraOf(c); e++) if (!c.doctrines.some((d) => DOCTRINE[d].era === e)) return e;
  return -1;
}

export function check(s: GameState, civ: number, a: Action): string | null {
  if (s.winner) return '这一局已经结束';
  const me = s.civs[civ];
  if (!me?.alive) return '文明已经消亡';
  switch (a.t) {
    case 'move': case 'attack': case 'found': case 'order': case 'disband': case 'cut': {
      const u = unitById(s, a.unit);
      if (!u || u.civ !== civ) return '找不到这支队伍';
      return checkUnit(s, u, a);
    }
    case 'build': case 'enqueue': case 'dequeue': case 'rush': case 'focus': case 'vigil': case 'rename': case 'launch': {
      const c = cityById(s, a.city);
      if (!c || c.civ !== civ) return '这不是我们的城市';
      return checkCity(s, me, c, a);
    }
    case 'research':
      return me.techs.includes(a.tech) ? '已经掌握' : null;
    case 'doctrine': {
      const e = pendingDoctrine(me);
      if (e < 0) return '现在没有需要抉择的信条';
      return DOCTRINE[a.id].era === e ? null : '这条信条不属于当前纪元';
    }
    case 'answer':
      return s.offers.some((x) => x.from === a.from && x.to === civ) ? null : '没有待答复的提议';
    default: {
      const o = s.civs[a.civ];
      if (!o?.alive || a.civ === civ) return '对方已不存在';
      const r = s.relations[civ]![a.civ]!;
      if (!r.met) return '我们还没遇见过他们';
      if (a.t === 'war') return r.war ? '已经在交战' : r.covenant ? '须先废除盟约'
        : s.turn <= RULES.truce ? `头一个月日里谁也不动手，第 ${RULES.truce + 1} 回合起才能宣战`
        : s.turn - r.since < RULES.peaceCooldown && r.since > 0 && o.alarm < 0 ? `停战或毁约后 ${RULES.peaceCooldown} 回合内不能开战` : null;
      if (a.t === 'break') return r.covenant ? null : '没有盟约可废';
      if (a.t === 'gift') {
        if (r.war) return '交战中无法赠光';
        const wait = me.gifted[a.civ]! + RULES.giftCooldown - s.turn;
        if (wait > 0) return `刚送过，再过 ${wait} 回合他们才好意思收`;
        return poolOf(s, civ) >= GIFT ? null : `首都光网需有 ${GIFT} 光`;
      }
      if (a.t === 'hush') {
        if (!r.covenant) return '有了盟约，他们才肯跟着熄灯';
        if (s.turn < RULES.signalTurn) return `第 ${RULES.signalTurn} 回合收到信号，他们才会当真`;
        const n = bare(s, a.civ).length;
        if (!n) return '他们在正面没有要伪装的城';
        return poolOf(s, civ) >= n * RULES.hushCost ? null : `要送去 ${n * RULES.hushCost} 光，首都光网不够`;
      }
      if (a.t === 'peace') return r.war ? (o.human ? null : refusesPeace(s, a.civ, civ)) : '并未交战';
      // covenant
      if (r.covenant) return '盟约已在生效';
      if (r.war) return '交战中无法结盟';
      return o.human ? null : refusesCovenant(s, a.civ, civ);
    }
  }
}

function checkUnit(s: GameState, u: Unit, a: Action): string | null {
  switch (a.t) {
    case 'move':
      if (u.mp <= 0) return '本回合已经走不动了';
      return a.to === u.tile ? '已经在这里' : null;
    case 'attack':
      if (UNIT[u.type].civilian) return '他们不会打仗';
      if (frozen(u)) return '冻僵了，无法攻击';
      if (u.mp <= 0) return '本回合已经行动过';
      return attackable(s, u).has(a.to) ? null : '够不着目标';
    case 'found':
      if (u.type !== 'settler') return '只有拓荒队能建城';
      if (u.mp <= 0) return '本回合已经走不动了';
      return whyNotFound(s, u.civ, u.tile);
    case 'cut':
      if (!isMilitary(u) || u.type === 'scout') return '他们不会剪光路';
      if (u.mp <= 0) return '本回合已经行动过';
      if (u.order === 'cut') return '正在剪，要占满一回合';
      return whyNotCut(s, u);
    case 'order':
      if (a.order !== 'goto') return null;
      if (a.to === undefined || a.to === u.tile) return '已经在这里';
      return pathTo(s, u, a.to, { fog: true }) ? null : noWay(s, u, a.to);
    default:
      return null;
  }
}

function checkCity(s: GameState, me: Civ, c: City, a: Action): string | null {
  switch (a.t) {
    case 'build': case 'enqueue': {
      if (a.t === 'build' && !a.item) return null;
      const why = whyNotBuild(s, c, a.item!);
      return why === 'hidden' ? '现在还造不了' : why;
    }
    case 'rush': {
      if (!c.item || isEndless(c.item)) return '没有可急造的项目';
      if (!c.awake) return '城市正在冬眠';
      const why = whyNotBuild(s, c, c.item);
      // 拓荒队只差 1 人、下回合人就到，也放行
      if (why && !(c.item.k === 'unit' && c.item.id === 'settler' && growsNext(s, c))) return why === 'hidden' ? '这个项目已经造不成了' : why;
      const n = rushCost(s, c);
      if (n <= 0) return '料已经够了，下回合就能交付';
      return gridPool(s, c) >= n ? null : `光网里需有 ${n} 光`;
    }
    case 'launch':
      if (!me.arkBuilt) return '奔蓝舟还没造好';
      if (me.arkArrives >= 0) return '奔蓝舟已在途中';
      if (tooLate(s)) return LATE;
      if (!c.buildings.includes('massdriver')) return '这座城没有质量投射器';
      if (s.turn < RULES.signalTurn) return `还没有人相信蓝星上有谁，凑不出船员。第 ${RULES.signalTurn} 回合会有动静`;
      return gridPool(s, c) >= RULES.arkEnergy ? null : `光网里至少要有 ${RULES.arkEnergy} 光，现有 ${Math.floor(gridPool(s, c))}`;
    default:
      return null;
  }
}

/** 某文明在正面没伪装的城。睡着的也算：天一亮就会醒 */
export const bare = (s: GameState, civ: number): City[] => citiesOf(s, civ).filter((c) => !c.concealed && isNearSide(c.tile));
/** 其中此刻亮着的：来客一抬头就看得见 */
export const showing = (s: GameState, civ: number): City[] => bare(s, civ).filter((c) => c.awake);

export const gridPool = (s: GameState, c: City): number =>
  gridsOf(s, c.civ).find((g) => g.some((x) => x.id === c.id))!.reduce((n, x) => n + x.energy, 0);
const poolOf = (s: GameState, civ: number): number => {
  const cap = capitalOf(s, civ);
  return cap ? gridPool(s, cap) : 0;
};
export const rushCost = (s: GameState, c: City): number =>
  c.item ? Math.ceil(Math.max(0, itemCost(s, c, c.item) - c.stock) * RULES.rushCost) : 0;

/** 从城市所在光网扣光，按存量比例分摊 */
export function drain(s: GameState, c: City, amount: number): void {
  const g = gridsOf(s, c.civ).find((x) => x.some((y) => y.id === c.id))!;
  const pool = g.reduce((n, x) => n + x.energy, 0);
  if (pool <= 0) return;
  const k = Math.max(0, 1 - amount / pool);
  for (const x of g) x.energy *= k;
}

export function act(s: GameState, civ: number, a: Action): Result {
  const why = check(s, civ, a);
  if (why) return { ok: false, why };
  const me = s.civs[civ]!;
  const fx: Fx[] = [];
  switch (a.t) {
    case 'move': {
      const u = unitById(s, a.unit)!;
      const r = walk(s, u, a.to, fx);
      if (r) return { ok: false, why: r };
      break;
    }
    case 'attack': {
      const u = unitById(s, a.unit)!;
      resolveAttack(s, u, a.to, fx);
      // 打倒断口上的敌人、自己顶了上去，和走上去一样，当场接好
      if (s.units.includes(u)) mend(s, u);
      refreshVision(s, civ, fx);
      break;
    }
    case 'found': {
      const u = unitById(s, a.unit)!;
      s.units.splice(s.units.indexOf(u), 1);
      touch(s);
      foundCity(s, civ, u.tile, fx);
      break;
    }
    case 'order': {
      const u = unitById(s, a.unit)!;
      u.order = a.order === 'cut' ? 'none' : a.order;
      u.goto = a.order === 'goto' ? a.to! : -1;
      break;
    }
    case 'disband': {
      const u = unitById(s, a.unit)!;
      s.units.splice(s.units.indexOf(u), 1);
      touch(s);
      checkAlive(s, civ);
      break;
    }
    case 'cut': {
      startCut(s, unitById(s, a.unit)!);
      break;
    }
    case 'build': {
      const c = cityById(s, a.city)!;
      // 换项目不清零：已投入的料转给新项目
      c.item = a.item;
      break;
    }
    case 'enqueue': {
      const c = cityById(s, a.city)!;
      if (!c.item || isEndless(c.item)) c.item = a.item;
      else if (c.queue.length < 6) c.queue.push(a.item);
      break;
    }
    case 'dequeue':
      cityById(s, a.city)!.queue.splice(a.at, 1);
      break;
    case 'rush': {
      const c = cityById(s, a.city)!;
      const n = rushCost(s, c);
      drain(s, c, n);
      c.stock = Math.max(c.stock, itemCost(s, c, c.item!));
      break;
    }
    case 'focus':
      cityById(s, a.city)!.focus = a.focus;
      break;
    case 'vigil':
      cityById(s, a.city)!.vigil = a.on;
      break;
    case 'rename':
      cityById(s, a.city)!.name = a.name.trim().slice(0, 8) || cityById(s, a.city)!.name;
      break;
    case 'research': {
      const path = techPath(me, a.tech);
      me.research = path.shift() ?? null;
      me.plan = path;
      learnIfReady(s, me);
      break;
    }
    case 'doctrine':
      me.doctrines.push(a.id);
      touch(s);
      log(s, civ, 'big', `我们奉行「${DOCTRINE[a.id].name}」`);
      break;
    case 'war':
      declareWar(s, civ, a.civ);
      break;
    case 'peace':
      setRel(s, civ, a.civ, { war: false, since: s.turn });
      log(s, -1, 'info', `${TRIBE[me.tribe].name}与${TRIBE[s.civs[a.civ]!.tribe].name}停战`);
      break;
    case 'covenant':
      setRel(s, civ, a.civ, { covenant: true, since: s.turn });
      log(s, -1, 'big', `${TRIBE[me.tribe].name}与${TRIBE[s.civs[a.civ]!.tribe].name}缔结昼夜盟约`);
      break;
    case 'break':
      setRel(s, civ, a.civ, { covenant: false, since: s.turn });
      shiftAttitude(s, a.civ, civ, -40);
      log(s, -1, toneOf(s, civ, a.civ), `${TRIBE[me.tribe].name}废除了与${TRIBE[s.civs[a.civ]!.tribe].name}的盟约`);
      break;
    case 'gift': {
      drain(s, capitalOf(s, civ)!, GIFT);
      me.gifted[a.civ] = s.turn;
      const to = capitalOf(s, a.civ);
      shiftAttitude(s, a.civ, civ, giftValue(s, a.civ));
      if (to) to.energy += GIFT;
      log(s, a.civ, 'good', `${TRIBE[me.tribe].name}送来 ${GIFT} 光`);
      break;
    }
    case 'hush': {
      const list = bare(s, a.civ);
      drain(s, capitalOf(s, civ)!, list.length * RULES.hushCost);
      for (const c of list) c.concealed = true;
      log(s, -1, 'good', `${TRIBE[s.civs[a.civ]!.tribe].name}依约把正面的 ${list.length} 座城蒙上了灰`);
      break;
    }
    case 'answer': {
      const i = s.offers.findIndex((x) => x.from === a.from && x.to === civ);
      const { kind } = s.offers.splice(i, 1)[0]!;
      const r = s.relations[civ]![a.from]!;
      if (!a.yes) {
        shiftAttitude(s, a.from, civ, -4);
        break;
      }
      if (kind === 'peace' && r.war) {
        setRel(s, civ, a.from, { war: false, since: s.turn });
        log(s, -1, 'info', `${TRIBE[me.tribe].name}与${TRIBE[s.civs[a.from]!.tribe].name}停战`);
      } else if (kind === 'covenant' && !r.war && !r.covenant) {
        setRel(s, civ, a.from, { covenant: true, since: s.turn });
        log(s, -1, 'big', `${TRIBE[me.tribe].name}与${TRIBE[s.civs[a.from]!.tribe].name}缔结昼夜盟约`);
      }
      break;
    }
    case 'launch': {
      for (const c of citiesOf(s, civ)) c.energy = 0;
      me.arkFrom = a.city;
      me.arkNo = s.civs.filter((c) => c.arkArrives === s.turn + RULES.arkFlight).length;
      me.arkArrives = s.turn + RULES.arkFlight;
      log(s, -1, 'big', `${TRIBE[me.tribe].name}举国熄灯，只为送出一艘船。奔蓝舟升空，${RULES.arkFlight} 回合后抵达蓝星。那座投射器若在这之前失守，船就到不了了`, cityById(s, a.city)!.tile);
    }
  }
  return { ok: true, fx };
}

// ───────── 移动 ─────────

/** 走不到那里的缘由。没去过的地方归谁，不能从这里漏出去 */
function noWay(s: GameState, u: Unit, to: number): string {
  const me = s.civs[u.civ]!;
  return (!me.human || isExplored(me, to)) && !mayEnter(s, u.civ, to) ? '那是别人的领土。结了盟，或者宣了战，才进得去' : '过不去，路被别人的领土或队伍挡着';
}

/** 朝目标走到走不动为止；返回错误理由或 null */
function walk(s: GameState, u: Unit, to: number, fx: Fx[]): string | null {
  const human = s.civs[u.civ]?.human ?? false;
  // 电脑也看不穿迷雾，一样会走着走着撞见人
  const path = pathTo(s, u, to, { fog: true });
  if (!path) return noWay(s, u, to);
  // 先沿路径推算本回合能走到第几格，再退到能停留的最后一格
  let mp = u.mp;
  let k = 0;
  while (k + 1 < path.length && mp > 0) {
    mp = Math.max(0, mp - moveCost(s, u, path[k]!, path[k + 1]!));
    k++;
  }
  while (k > 0 && !canRest(s, u, path[k]!)) k--;
  if (k === 0) return '前路被占住了';
  const done = [u.tile];
  const foes = (): number => {
    const v = visibleTo(s, u.civ);
    return s.units.reduce((n, x) => n + (v[x.tile] && hostile(s, u.civ, x.civ) ? 1 : 0), 0);
  };
  const before = human ? foes() : 0;
  for (let i = 1; i <= k; i++) {
    const t = path[i]!;
    // 迷雾里撞见了人：停在原地
    if (unitsAt(s, t).some((x) => x.civ !== u.civ) || (cityAt(s, t) && cityAt(s, t)!.civ !== u.civ)) break;
    u.mp = Math.max(0, u.mp - moveCost(s, u, u.tile, t));
    u.tile = t;
    u.dug = 0;
    touch(s);
    mend(s, u);
    done.push(t);
    refreshVision(s, u.civ, fx);
    if (human && i < k && foes() > before && canRest(s, u, t)) break;
  }
  if (done.length > 1) fx.unshift({ k: 'move', unit: u.id, type: u.type, civ: u.civ, path: done });
  // 新命令盖掉旧命令；自动探索的由 runOrders 走完再续上
  u.order = u.tile === to ? 'none' : 'goto';
  u.goto = u.tile === to ? -1 : to;
  return null;
}

/** 脚下还通着的敌方光路。一头丢了的已经作废，剪它没有意义 */
export const linksUnder = (s: GameState, u: Unit): Link[] => s.links.filter((l) => l.cutTile < 0 && l.path.includes(u.tile) && hostile(s, u.civ, l.civ) && linkStands(s, l));
/** 同一处的几条光路按主人分开：一家只听一句话 */
const byOwner = (list: readonly Link[]): [number, Link[]][] => [...new Set(list.map((l) => l.civ))].map((c) => [c, list.filter((l) => l.civ === c)]);

/** 醒着的城看得见脚边的光路，两格之内没人敢剪；睡着了就不一样 */
const watched = (s: GameState, civ: number, tile: number): boolean => citiesOf(s, civ).some((c) => c.awake && dist(c.tile, tile) <= 2);
/** 脚下剪得动的光路 */
const cuttable = (s: GameState, u: Unit): Link[] => linksUnder(s, u).filter((l) => !watched(s, l.civ, u.tile));
export function whyNotCut(s: GameState, u: Unit): string | null {
  if (!linksUnder(s, u).length) return '脚下没有敌人的光路';
  return cuttable(s, u).length ? null : '这里在城市的眼皮底下。走远些，或等他们睡着';
}

/** 动手剪脚下的光路。要占满一回合，好让对方有一次机会来赶人；电脑和无帆者都在玩家之后行动，所以多等一回合 */
export function startCut(s: GameState, u: Unit): void {
  const who = s.civs[u.civ];
  u.order = 'cut';
  u.goto = -1;
  u.mp = 0;
  u.due = s.turn + (who?.human ? 1 : 2);
  // 光路的主人从此看得见他
  touch(s);
  for (const [civ, list] of byOwner(cuttable(s, u)))
    log(s, civ, 'bad', `${who ? `${TRIBE[who.tribe].name}的${UNIT[u.type].name}` : '无帆者'}在剪${wiresName(s, list)}，第 ${u.due - 1} 回合结束时就断，快派人去赶`, u.tile);
}

/** 自己人（或盟友）走到断口上，光路立刻接好 */
export function mend(s: GameState, u: Unit): void {
  for (const [civ, list] of byOwner(s.links.filter((l) => l.cutTile === u.tile && (l.civ === u.civ || covenant(s, l.civ, u.civ))))) {
    for (const l of list) l.cutTile = -1;
    touch(s);
    log(s, civ, 'good', `${UNIT[u.type].name}接好了${wiresName(s, list)}`, u.tile);
  }
}

/** 剪线满一回合、人还站在原处的，光路应声而断 */
export function finishCuts(s: GameState, fx: Fx[]): void {
  for (const u of s.units) {
    if (u.order !== 'cut' || s.turn < (u.due ?? 0)) continue;
    u.order = 'none';
    cutHere(s, u, fx);
  }
}

function cutHere(s: GameState, u: Unit, fx: Fx[]): void {
  const all = byOwner(cuttable(s, u));
  if (all.length) fx.push({ k: 'cut', tile: u.tile });
  for (const [civ, list] of all) {
    const wait = repairTime(s, civ);
    for (const l of list) Object.assign(l, { cutTile: u.tile, cutUntil: s.turn + wait });
    log(s, civ, 'bad', `${wiresName(s, list)}被剪断了。派队伍走到断口上立刻接好；没人管的话，等敌人走开，${wait > 1 ? '两三' : '一'}回合后也会自己接上`, u.tile);
    if (s.civs[u.civ]) log(s, u.civ, 'good', `${UNIT[u.type].name}剪断了${TRIBE[s.civs[civ]!.tribe].name}的${list.length > 1 ? ` ${list.length} 条` : ''}光路`, u.tile);
  }
  touch(s);
}

// ───────── 视野与发现 ─────────

/** 走到某处地标旁边能得多少智；纪元越高，看得越深 */
export const landmarkGain = (s: GameState, me: Civ, id: string, first = !s.claimedLandmarks.includes(id)): number =>
  Math.round((first ? RULES.landmark.first : RULES.landmark.later) * (1 + 0.6 * eraOf(me)));

export function refreshVision(s: GameState, civ: number, fx: Fx[]): void {
  const me = s.civs[civ];
  if (!me?.alive) return;
  const v = visibleTo(s, civ);
  for (let i = 0; i < N; i++) if (v[i]) markExplored(me, i);
  // 地标要走到跟前才算见识过，远远望见不算
  const here = [...s.units, ...s.cities].filter((x) => x.civ === civ).map((x) => x.tile);
  for (const at of here)
    for (const i of within(at, 1)) {
      const m = LANDMARK_AT.get(i);
      if (!m || me.landmarks.includes(m.id)) continue;
      me.landmarks.push(m.id);
      const first = !s.claimedLandmarks.includes(m.id);
      if (first) s.claimedLandmarks.push(m.id);
      const gain = landmarkGain(s, me, m.id, first);
      me.insight += gain;
      fx.push({ k: 'landmark', tile: i, id: m.id });
      log(s, civ, 'good', `${first ? '率先走到' : '走到了'}「${m.zh}」，得 ${gain} 智`, i);
    }
  for (const o of s.civs) {
    if (o.id === civ || !o.alive || s.relations[civ]![o.id]!.met) continue;
    const seen = s.units.some((u) => u.civ === o.id && v[u.tile]) || s.cities.some((c) => c.civ === o.id && v[c.tile]);
    if (!seen) continue;
    setRel(s, civ, o.id, { met: true });
    log(s, civ, 'info', `遇见了${TRIBE[o.tribe].name}：“${TRIBE[o.tribe].greet}”`);
    log(s, o.id, 'info', `遇见了${TRIBE[me.tribe].name}：“${TRIBE[me.tribe].greet}”`);
  }
  if (!me.seenBlue && (s.units.some((u) => u.civ === civ && isNearSide(u.tile)) || s.cities.some((c) => c.civ === civ && isNearSide(c.tile)))) {
    me.seenBlue = true;
    if (me.tribe === 'far') {
      me.insight += RULES.blueInsight;
      log(s, civ, 'big', `翻过地平线，天上悬着一颗蓝色的星。它不升，也不落，只是看着我们。顿悟：得 ${RULES.blueInsight} 智`);
    }
  }
  learnIfReady(s, me);
}

// ───────── 建城 ─────────

function cityName(s: GameState, civ: number, tile: number): string {
  const used = new Set(s.cities.map((c) => c.name));
  const first = !s.cities.some((c) => c.capitalOf === civ);
  const near = MOON.landmarks.find((l) => dist(l.tile, tile) <= 1);
  const byMark = near ? near.zh.replace(/(坑|天窗|山脉|漩涡|盆地)$/, '') : '';
  if (!first && byMark && byMark.length <= 5 && !used.has(byMark)) return byMark;
  const list = TRIBE[s.civs[civ]!.tribe].cities;
  for (const n of list) if (!used.has(n)) return n;
  for (let k = 2; ; k++) for (const n of list) if (!used.has(n + k)) return n + k;
}

export function foundCity(s: GameState, civ: number, tile: number, fx: Fx[]): City {
  const capital = !s.cities.some((c) => c.capitalOf === civ);
  const c: City = {
    id: s.nextId++, name: cityName(s, civ, tile), civ, capitalOf: capital ? civ : -1, tile,
    pop: capital ? 2 : 1, water: 0, energy: capital ? RULES.startEnergy[isLit(s, tile) ? 'lit' : 'dark'] : 8, hp: 100,
    buildings: [], item: null, queue: [], stock: 0, focus: 'balanced', vigil: true, awake: true,
    worked: [], stars: 0, frost: 0, concealed: staysDark(s, civ, tile), founded: s.turn, last: { light: 0, prod: 0, water: 0, sci: 0 },
  };
  s.cities.push(c);
  touch(s);
  claimLand(s, c);
  touch(s);
  fx.push({ k: 'found', tile, civ });
  log(s, civ, 'good', `「${c.name}」建立`, tile);
  refreshVision(s, civ, fx);
  return c;
}

// ───────── 科技 ─────────

export function learnIfReady(s: GameState, c: Civ): void {
  while (c.research && whyNotTech(c, c.research) === null && c.insight >= techCost(c.research)) {
    const t = c.research;
    c.insight -= techCost(t);
    const era = eraOf(c);
    c.techs.push(t);
    c.research = c.plan.shift() ?? null;
    touch(s);
    log(s, c.id, 'good', `掌握了「${TECH[t].name}」`);
    if (eraOf(c) > era) log(s, c.id, 'big', `我们进入了${ERAS[eraOf(c)]}`);
  }
}

// ───────── 战争 ─────────

/** 两家翻脸：牵涉玩家的才是坏消息，别家的事听听就好 */
export const toneOf = (s: GameState, a: number, b: number): LogEntry['tone'] => (a === s.human || b === s.human ? 'bad' : 'info');

export function declareWar(s: GameState, a: number, b: number): void {
  const name = (c: number): string => (c === s.human ? '我们' : TRIBE[s.civs[c]!.tribe].name);
  log(s, -1, toneOf(s, a, b), `${name(a)}向${name(b)}宣战${b === s.human ? `：${grudge(s, a, b)}` : ''}`);
  setRel(s, a, b, { war: true, covenant: false, since: s.turn });
  shiftAttitude(s, b, a, -50);
  // 被攻击者的盟友会记仇
  for (const o of s.civs) if (o.id !== a && o.id !== b && o.alive && s.relations[b]![o.id]!.covenant) shiftAttitude(s, o.id, a, -25);
}

export const doctrineChoices = (era: number): typeof DOCTRINE_IDS => DOCTRINE_IDS.filter((d) => DOCTRINE[d].era === era);
export const buildingName = (id: keyof typeof BUILDING): string => BUILDING[id].name;
export { maxCharge, maxMove, isEclipse, ownerCiv };
