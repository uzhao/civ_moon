/** 外交：态度、盟约与战争。天然盟友在月球另一面，天然对手在同一个时区。 */
import { dist, lonOf, wrap180 } from '../geo.ts';
import { RULES, TRIBE, UNIT } from '../content.ts';
import type { Civ, GameState, Relation } from '../types.ts';
import { isLit } from './sun.ts';
import { capitalOf, citiesOf, covenant, hasDoctrine, isMilitary, touch, unitStr, unitsOf } from './world.ts';
import { linkStands, ringStatus } from './links.ts';
import { tooLate } from './economy.ts';

export function setRel(s: GameState, a: number, b: number, patch: Partial<Relation>): void {
  Object.assign(s.relations[a]![b]!, patch);
  Object.assign(s.relations[b]![a]!, patch);
  // 和战一变，两家先前没答复的提议就不作数了
  if ('war' in patch || 'covenant' in patch) s.offers = s.offers.filter((o) => ![a, b].includes(o.from) || ![a, b].includes(o.to));
  touch(s);
}

/** 昼夜互补度 0..1：两座首都的经度差除以半圈 */
export function complement(s: GameState, a: number, b: number): number {
  const x = capitalOf(s, a);
  const y = capitalOf(s, b);
  return x && y ? Math.abs(wrap180(lonOf(x.tile) - lonOf(y.tile))) / 180 : 0;
}

export function militaryPower(s: GameState, civ: number): number {
  return unitsOf(s, civ).filter(isMilitary).reduce((n, u) => n + Math.max(unitStr(s, u), UNIT[u.type].ranged ?? 0) * (u.hp / 100), 0);
}

const nearestCities = (s: GameState, a: number, b: number): number => {
  let d = Infinity;
  for (const x of citiesOf(s, a)) for (const y of citiesOf(s, b)) d = Math.min(d, dist(x.tile, y.tile));
  return d;
};

/** 旁人眼里，这一家的光网绕了多远。盟友的光路也算，但自己架的不到三成，只是沾了盟友的光，没人当真 */
export function ringLoom(s: GameState, civ: number): number {
  const r = ringStatus(s, civ);
  return r.own >= RULES.ringShare * RULES.alarm.coverage ? r.coverage : 0;
}
/** 眼下凭什么让各家坐不住：光网绕过大半圈，或者造好了还赶得上的奔蓝舟 */
export const menace = (s: GameState, c: Civ): 'ring' | 'ark' | null =>
  ringLoom(s, c.id) >= RULES.alarm.coverage ? 'ring' : c.arkBuilt && (c.arkArrives >= 0 || !tooLate(s)) ? 'ark' : null;

/** 态度为什么往这边漂：n 是分量，war 是拿它当由头宣战时说的话 */
export interface Cause { text: string; n: number; war: string }
export function causes(s: GameState, me: number, other: number): Cause[] {
  const pact = covenant(s, me, other);
  const out: Cause[] = [{ text: '天性', n: 12 - 22 * TRIBE[s.civs[me]!.tribe].ai.war, war: '他们本就好斗，眼下又觉得打得赢' }];
  const d = nearestCities(s, me, other);
  if (d <= 7) out.push({ text: `两家的城只隔 ${d} 格`, n: d <= 4 ? -18 : -8, war: `两家的城只隔 ${d} 格，他们嫌挤` });
  const k = complement(s, me, other);
  out.push({ text: k >= 0.4 ? '昼夜互补' : '昼夜差不多同步', n: 26 * (k - 0.4), war: '两家昼夜差不多同步，争的是同一片白天' });
  if (pact) out.push({ text: '有盟约', n: 30, war: '' });
  // 架在两家之间的光路是最好的保证书
  if (s.links.some((l) => linkStands(s, l) && [me, other].includes(l.civ) && s.cities.find((c) => c.id === l.b)?.civ === (l.civ === me ? other : me))) out.push({ text: '两家之间架着光路', n: 12, war: '' });
  if (hasDoctrine(s.civs[other]!, 'daynightleague')) out.push({ text: '信奉「昼夜商盟」', n: 12, war: '' });
  const cov = ringLoom(s, other);
  if (cov > 0.5) out.push({ text: '光网绕得太远', n: -60 * (cov - 0.5) * (pact ? 0.5 : 1), war: '光网绕得太远，他们坐不住' });
  return out;
}
/** 态度会缓慢漂向的基线 */
export const baseline = (s: GameState, me: number, other: number): number => causes(s, me, other).reduce((n, c) => n + c.n, 0);
/** 宣战的由头：对方眼看要赢，或者最叫他们不痛快的那一条；一条不痛快的都没有，那就是旧账，或者单纯想占便宜 */
export function grudge(s: GameState, me: number, other: number): string {
  const c = s.civs[other]!;
  const by = c.alarm >= 0 ? menace(s, c) : null;
  if (by) return by === 'ring' ? '不能眼看着谁独占太阳' : '不能眼看着谁先到了蓝星';
  const worst = causes(s, me, other).filter((x) => x.n < 0).sort((a, b) => a.n - b.n)[0];
  return worst?.war ?? (s.civs[me]!.attitude[other]! < 0 ? '他们还记着旧账' : '他们觉得这一仗打得赢');
}

export function driftAttitudes(s: GameState): void {
  for (const me of s.civs)
    for (const o of s.civs) {
      if (me.id === o.id || !me.alive || !o.alive) continue;
      const a = me.attitude[o.id]!;
      const t = baseline(s, me.id, o.id);
      me.attitude[o.id] = Math.max(-100, Math.min(100, a + Math.max(-2, Math.min(2, t - a))));
    }
}

export function shiftAttitude(s: GameState, me: number, other: number, n: number): void {
  const c = s.civs[me]!;
  c.attitude[other] = Math.max(-100, Math.min(100, c.attitude[other]! + n));
}

/** 谁会在众人翻脸时留下来：有盟约、两家之间架着光路（暂时断了也算）、交情又最深的那一家。没有则为 -1 */
export function loyalTo(s: GameState, civ: number): number {
  let best = -1;
  for (const o of s.civs) {
    if (o.id === civ || !o.alive || !covenant(s, civ, o.id)) continue;
    const tied = s.links.some((l) => linkStands(s, l) && [civ, o.id].includes(l.civ) && s.cities.find((c) => c.id === l.b)?.civ === (l.civ === civ ? o.id : civ));
    if (tied && (best < 0 || o.attitude[civ]! > s.civs[best]!.attitude[civ]!)) best = o.id;
  }
  return best;
}

/** 威胁过去以后，各家还要几回合才消气 */
export const coolIn = (c: Civ): number => Math.min(RULES.alarm.grace, c.alarm) + 1;
/** 各家还提防着这一家：眼看要赢，或者刚刚还眼看要赢 */
const wary = (s: GameState, c: Civ, then: string): string =>
  menace(s, c) ? `我们离赢只差一步，${then}` : `风头刚过，他们还没消气，再过 ${coolIn(c)} 回合再谈`;

/** 电脑是否愿意缔结盟约；null 表示愿意，否则给出理由 */
export function refusesCovenant(s: GameState, me: number, from: number): string | null {
  if (s.relations[me]![from]!.war) return '战火未熄';
  if (s.civs[from]!.alarm >= 0) return wary(s, s.civs[from]!, '他们不敢靠近');
  const want = s.civs[me]!.attitude[from]! + 40 * complement(s, me, from) - 22;
  if (want >= 0) return null;
  return complement(s, me, from) < 0.35 ? '两家同昼同夜，结盟分不到光' : '他们还不够信任我们。送点光试试，趁他们天黑时送，人情加倍';
}

/** 电脑是否愿意停战 */
export function refusesPeace(s: GameState, me: number, from: number): string | null {
  const turns = s.turn - s.relations[me]![from]!.since;
  if (turns < 6) return `仗才刚打起来，至少再过 ${6 - turns} 回合他们才肯谈`;
  if (s.civs[from]!.alarm >= 0) return wary(s, s.civs[from]!, '他们不会罢手');
  const mine = militaryPower(s, me);
  const his = militaryPower(s, from);
  if (mine > his * 1.6 && turns < 16) return '他们觉得自己能赢，先把队伍攒起来再谈';
  return null;
}

export function giftValue(s: GameState, to: number): number {
  const cap = capitalOf(s, to);
  return cap && !isLit(s, cap.tile) ? 24 : 12;
}

export const moodOf = (n: number): string => (n < -40 ? '敌视' : n < -12 ? '冷淡' : n < 15 ? '平淡' : n < 45 ? '友善' : '亲密');
