/** 战斗。伤害取决于攻防之比，昼夜是最大的修正项。 */
import { dist } from '../geo.ts';
import { TERRAIN, TRIBE, UNIT } from '../content.ts';
import type { City, Fx, GameState, Unit } from '../types.ts';
import { WILD } from '../types.ts';
import { rand } from './rng.ts';
import { RULES } from '../content.ts';
import { isLit } from './sun.ts';
import {
  capitalOf, citiesOf, cityAt, eraOf, hasDoctrine, hostile, isExplored, isMilitary, mayEnter, staysDark, terrainAt, touch, unitStr, unitsAt, unitsOf, visibleTo,
} from './world.ts';
import { capOf, claimLand, isTubeCity, sumFx } from './economy.ts';
import { linkStands, repairTime, wiresName } from './links.ts';
import { log } from './log.ts';

const BASE = 30;
const EXP = 1.25;
const wound = (hp: number): number => 0.5 + hp / 200;

function darkFactor(s: GameState, u: Unit): number {
  if (isLit(s, u.tile)) return 1;
  const c = s.civs[u.civ];
  if (c && hasDoctrine(c, 'nightraiders')) return 1.3;
  return UNIT[u.type].nightborn ? 1 : RULES.darkPenalty;
}

/** 站在眼下这一格，出手有多重：昼夜算在内，伤势不算。远程的说的是射出去那一下 */
export function might(s: GameState, u: Unit): number {
  const d = UNIT[u.type];
  const raw = d.ranged ? (isLit(s, u.tile) ? d.ranged : (d.darkRanged ?? d.ranged)) : unitStr(s, u);
  return raw * darkFactor(s, u);
}
/** 挨打时顶得住多少：昼夜算在内，地形、驻守和伤势不算 */
export const guard = (s: GameState, u: Unit): number => unitStr(s, u) * darkFactor(s, u);

export function attackPower(s: GameState, u: Unit, city: boolean): number {
  return might(s, u) * wound(u.hp) * (city ? (UNIT[u.type].siege ?? 1) : 1);
}

export function defendPower(s: GameState, u: Unit): number {
  const terrain = 1 + TERRAIN[terrainAt(s, u.tile)].def + 0.1 * Math.min(3, u.dug);
  return Math.max(1, guard(s, u) * terrain * wound(u.hp));
}

export const cityMaxHp = (c: City): number => RULES.city.hp + sumFx(c).hp;

export function cityPower(s: GameState, c: City): number {
  const civ = s.civs[c.civ]!;
  const K = RULES.city;
  const p = K.base + K.pop * c.pop + K.era * eraOf(civ);
  let k = 1 + sumFx(c).defense + (isTubeCity(s, c) ? 0.3 : 0) + (hasDoctrine(civ, 'lampdimmers') ? 0.5 : 0);
  if (!c.awake && !hasDoctrine(civ, 'airlocklords')) k *= RULES.asleepDefense;
  const garrison = Math.max(0, ...unitsAt(s, c.tile).filter((u) => u.civ === c.civ).map((u) => unitStr(s, u)));
  return p * k + garrison * K.garrison;
}

/** 醒着的城能射多远；进了真空纪再远一格，免得被轨炮白打 */
export const cityRange = (s: GameState, c: City): number => (eraOf(s.civs[c.civ]!) >= 2 ? 3 : 2);
/** 照 path 走，哪座敌城会打着我们：城只在回合结束时开火，所以只看每回合歇脚的那一格，歇在自家城里的不算。只算我们知道的城，看不见的当它醒着 */
export function underFire(s: GameState, u: Unit, path: readonly number[], turns: readonly number[]): City | undefined {
  const vis = visibleTo(s, u.civ);
  const foes = s.cities.filter((c) => hostile(s, u.civ, c.civ) && isExplored(s.civs[u.civ]!, c.tile) && (c.awake || !vis[c.tile]));
  for (let i = 1; foes.length && i < path.length; i++) {
    if ((i + 1 < path.length && turns[i + 1] === turns[i]) || cityAt(s, path[i]!)?.civ === u.civ) continue;
    const c = foes.find((x) => dist(x.tile, path[i]!) <= cityRange(s, x));
    if (c) return c;
  }
  return undefined;
}

export const expectedDamage = (atk: number, def: number): number => BASE * (atk / Math.max(1, def)) ** EXP;
const roll = (s: GameState, atk: number, def: number): number =>
  Math.max(1, Math.round(expectedDamage(atk, def) * (0.8 + 0.4 * rand(s))));

export interface Odds { deal: number; take: number; kills: boolean }
/** 界面用的战果预估（取期望值） */
export function odds(s: GameState, u: Unit, tile: number): Odds | null {
  const c = cityAt(s, tile);
  const ranged = !!UNIT[u.type].ranged;
  if (c && hostile(s, u.civ, c.civ)) {
    const def = cityPower(s, c);
    const atk = attackPower(s, u, true);
    const deal = Math.round(expectedDamage(atk, def));
    const take = ranged ? 0 : Math.round(expectedDamage(def, atk) * 0.7);
    // 远程最多把城打到只剩一口气，占城得有人走进去；走进去的人先倒下了，也占不成
    return { deal, take, kills: !ranged && deal >= c.hp && take < u.hp };
  }
  const t = defenderAt(s, tile, u.civ);
  if (!t) return null;
  const atk = attackPower(s, u, false);
  const def = defendPower(s, t);
  const deal = isMilitary(t) ? Math.round(expectedDamage(atk, def)) : 100;
  return { deal, take: ranged || !isMilitary(t) ? 0 : Math.round(expectedDamage(def, atk)), kills: deal >= t.hp };
}

function defenderAt(s: GameState, tile: number, foe: number): Unit | undefined {
  return unitsAt(s, tile)
    .filter((x) => hostile(s, foe, x.civ))
    .sort((a, b) => Number(isMilitary(b)) - Number(isMilitary(a)) || defendPower(s, b) - defendPower(s, a))[0];
}

export function kill(s: GameState, u: Unit, fx: Fx[]): void {
  // 亡国时整支队伍会一并撤走，循环里拿着旧名单的可能再来一次
  const i = s.units.indexOf(u);
  if (i < 0) return;
  fx.push({ k: 'die', tile: u.tile, type: u.type, civ: u.civ });
  s.units.splice(i, 1);
  touch(s);
  if (u.type === 'settler') checkAlive(s, u.civ);
}

/** 单位攻击一格。调用方负责校验合法性。 */
export function resolveAttack(s: GameState, u: Unit, tile: number, fx: Fx[]): void {
  const d = UNIT[u.type];
  const ranged = !!d.ranged;
  const c = cityAt(s, tile);
  u.dug = 0;
  u.order = 'none';
  if (c && hostile(s, u.civ, c.civ)) {
    const def = cityPower(s, c);
    const atk = attackPower(s, u, true);
    const deal = roll(s, atk, def);
    const back = ranged ? 0 : Math.round(roll(s, def, atk) * 0.7);
    fx.push(ranged ? { k: 'shot', from: u.tile, to: tile, dmg: deal, type: u.type } : { k: 'melee', from: u.tile, to: tile, dmg: deal, back });
    c.hp = Math.max(ranged ? 1 : 0, c.hp - deal);
    u.hp -= back;
    u.mp = 0;
    if (c.hp > 0) cryOut(s, c, u.civ);
    if (u.hp <= 0) {
      // 同归于尽时算守方惨胜
      c.hp = Math.max(1, c.hp);
      if (u.civ !== WILD) log(s, u.civ, 'bad', `我们的${UNIT[u.type].name}冲向「${c.name}」，没能回来`, tile);
      kill(s, u, fx);
    } else if (c.hp <= 0) {
      if (u.civ === WILD) pillage(s, u, c, fx);
      else {
        captureCity(s, c, u.civ, fx);
        u.tile = tile;
      }
    }
    touch(s);
    return;
  }
  const t = defenderAt(s, tile, u.civ);
  if (!t) return;
  const atk = attackPower(s, u, false);
  const def = defendPower(s, t);
  const civilian = !isMilitary(t);
  const deal = civilian ? 100 : roll(s, atk, def);
  const back = ranged || civilian ? 0 : roll(s, def, atk);
  fx.push(ranged ? { k: 'shot', from: u.tile, to: tile, dmg: deal, type: u.type } : { k: 'melee', from: u.tile, to: tile, dmg: deal, back });
  t.hp -= deal;
  t.dug = 0;
  u.hp -= back;
  u.mp = 0;
  const from = u.tile;
  // 双方都倒下时，攻方剩一口气
  if (t.hp <= 0 && u.hp <= 0) u.hp = 1;
  if (t.hp <= 0) {
    if (t.civ !== WILD) log(s, t.civ, 'bad', `我们的${UNIT[t.type].name}被${u.civ === WILD ? '无帆者' : `${TRIBE[s.civs[u.civ]!.tribe].name}的${UNIT[u.type].name}`}打倒了`, tile);
    if (u.civ !== WILD) log(s, u.civ, 'good', `${UNIT[u.type].name}击败了${t.civ === WILD ? '' : TRIBE[s.civs[t.civ]!.tribe].name + '的'}${UNIT[t.type].name}`, tile);
    kill(s, t, fx);
    if (t.civ === WILD && u.civ !== WILD) spoils(s, u);
    // 顶上去占住那一格；不许进的别人家领土，打完就退回来
    if (!ranged && dist(from, tile) === 1 && mayEnter(s, u.civ, tile) && !unitsAt(s, tile).some((x) => x.civ !== u.civ || isMilitary(x) === isMilitary(u))) {
      u.tile = tile;
      fx.push({ k: 'move', unit: u.id, type: u.type, civ: u.civ, path: [from, tile] });
    }
  }
  if (u.hp <= 0) {
    if (u.civ !== WILD) log(s, u.civ, 'bad', `我们的${UNIT[u.type].name}冲了上去，没能回来`, tile);
    kill(s, u, fx);
  }
  touch(s);
}

/** 城挨了打，每回合喊一声：不然一路「快进」，城快没了都不知道 */
function cryOut(s: GameState, c: City, by: number): void {
  const text = `${by === WILD ? '无帆者' : TRIBE[s.civs[by]!.tribe].name}在攻打「${c.name}」`;
  if (!s.log.some((l) => l.turn === s.turn && l.civ === c.civ && l.text === text)) log(s, c.civ, 'bad', text, c.tile);
}

/** 从无帆者手里夺回的光，送到最近的城 */
function spoils(s: GameState, u: Unit): void {
  const c = citiesOf(s, u.civ).sort((a, b) => dist(a.tile, u.tile) - dist(b.tile, u.tile))[0];
  if (!c) return;
  const got = Math.round(Math.max(0, Math.min(RULES.spoils, capOf(s, c) - c.energy)));
  c.energy = Math.max(c.energy, Math.min(capOf(s, c), c.energy + RULES.spoils));
  log(s, u.civ, 'good', got ? `从他身上抖落 ${got} 光，送回了「${c.name}」` : `从他身上抖落 ${RULES.spoils} 光，可「${c.name}」已经存满了`, u.tile);
}

export function captureCity(s: GameState, c: City, civ: number, fx: Fx[]): void {
  const old = c.civ;
  // 原来的首都丢过一次，顶替它的那座再丢，也算丢了首都
  const seat = capitalOf(s, old)?.id === c.id;
  for (const x of unitsAt(s, c.tile).filter((x) => x.civ !== civ)) kill(s, x, fx);
  c.civ = civ;
  c.pop = Math.max(1, c.pop - 1);
  c.worked = [];
  c.hp = Math.round(cityMaxHp(c) / 2);
  c.energy = Math.floor(c.energy / 2);
  c.item = null;
  c.queue = [];
  c.stock = 0;
  c.concealed = staysDark(s, civ, c.tile);
  c.vigil = true;
  c.buildings = c.buildings.filter((b) => b !== 'walls');
  for (const w of s.wonders) if (c.buildings.includes(w.id)) w.civ = civ;
  touch(s);
  // 两端都易手的光路随城市归新主；只丢一端的光路暂时沉默，夺回后自动恢复
  for (const l of s.links) if (s.cities.find((x) => x.id === l.a)?.civ === civ && s.cities.find((x) => x.id === l.b)?.civ === civ) l.civ = civ;
  claimLand(s, c);
  touch(s);
  fx.push({ k: 'capture', tile: c.tile, civ });
  const who = s.civs[civ]!.human ? '我们' : TRIBE[s.civs[civ]!.tribe].name;
  const loser = s.civs[old]!;
  // 丢的正是发射的那座城。旧存档没记是哪座，就看还剩不剩投射器
  if (loser.arkArrives >= 0 && (loser.arkFrom === undefined ? !citiesOf(s, old).some((x) => x.buildings.includes('massdriver')) : loser.arkFrom === c.id)) {
    loser.arkArrives = -1;
    loser.arkBuilt = false;
    log(s, -1, 'big', `${TRIBE[loser.tribe].name}的奔蓝舟没了引路的光，消失在两颗星之间`);
  }
  const home = c.capitalOf === old;
  if (loser.human) {
    const next = capitalOf(s, old);
    const back = s.links.some((l) => l.civ === old && (l.a === c.id || l.b === c.id)) ? '。夺回来，光路会自己接上' : '';
    log(s, old, 'bad', seat ? `首都「${c.name}」陷落，归了${who}${next ? `。首都挪到「${next.name}」` : ''}` : `「${c.name}」丢了，被${who}占去${back}`, c.tile);
  } else log(s, -1, 'big', home ? `${who}攻陷了${TRIBE[loser.tribe].name}的首都「${c.name}」` : `${who}攻占了${TRIBE[loser.tribe].name}的「${c.name}」`, c.tile);
  checkAlive(s, old);
}

/** 无帆者只偷光，不占地 */
function pillage(s: GameState, u: Unit, c: City, fx: Fx[]): void {
  const stolen = Math.ceil(c.energy / 2);
  c.energy -= stolen;
  const took = c.pop > 1;
  if (took) c.pop--;
  c.worked = c.worked.slice(0, c.pop);
  c.hp = Math.round(cityMaxHp(c) * 0.4);
  const l = s.links.find((x) => x.cutTile < 0 && (x.a === c.id || x.b === c.id) && linkStands(s, x));
  if (l) {
    l.cutTile = l.path[Math.floor(l.path.length / 2)]!;
    l.cutUntil = s.turn + repairTime(s, l.civ);
    fx.push({ k: 'cut', tile: l.cutTile });
    // 断的是盟友架进来的，也得让他知道
    if (l.civ !== c.civ) log(s, l.civ, 'bad', `无帆者洗劫了「${c.name}」，剪断了${wiresName(s, [l])}。派队伍走到断口上立刻接好`, l.cutTile);
  }
  log(s, c.civ, 'bad', `无帆者洗劫了「${c.name}」，${stolen ? `偷走 ${stolen} 光` : '没翻到光'}${took ? '，拐走 1 人' : ''}${l ? '，临走还剪断了一条光路' : ''}`, c.tile);
  kill(s, u, fx);
}

export function checkAlive(s: GameState, civ: number): void {
  const c = s.civs[civ]!;
  if (!c.alive || citiesOf(s, civ).length > 0 || unitsOf(s, civ).some((u) => u.type === 'settler')) return;
  c.alive = false;
  s.units = s.units.filter((u) => u.civ !== civ);
  s.offers = s.offers.filter((o) => o.from !== civ && o.to !== civ);
  for (const o of s.civs) {
    if (o.id === civ) continue;
    for (const [a, b] of [[civ, o.id], [o.id, civ]] as const) Object.assign(s.relations[a]![b]!, { war: false, covenant: false });
  }
  touch(s);
  log(s, -1, 'big', `${TRIBE[c.tribe].name}的灯全部熄灭了`);
}
