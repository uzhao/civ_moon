/**
 * 太阳。整个游戏的主角是昼夜线：日下点每回合西移 15°（两列）。
 * 这里只依赖格子编号、地形与回合数，是纯函数。
 */
import { N, TURNS_PER_DAY, lonOf, wrap180 } from '../geo.ts';
import { RULES } from '../content.ts';
import type { GameState } from '../types.ts';

const LON = Float64Array.from({ length: N }, (_, i) => lonOf(i));
const DEG_PER_TURN = 360 / TURNS_PER_DAY;

/** 日下点经度。turn 可以是小数，供动画平滑插值。 */
export const subLon = (turn: number): number =>
  wrap180(RULES.landingSubLon + DEG_PER_TURN * (RULES.lastTurn - turn));

/** 时角（度）：负为上午，0 为正午，正为下午，|h|>90 为夜。 */
export const hourAngle = (tile: number, turn: number): number => wrap180(LON[tile]! - subLon(turn));

/** 能看见地球的那一面。 */
export const isNearSide = (tile: number): boolean => Math.abs(LON[tile]!) < 90;

export const isEclipse = (turn: number): boolean => (RULES.eclipses as readonly number[]).includes(turn);

export function litTerrain(terrain: string, tile: number, turn: number): boolean {
  if (terrain === 'p') return false;
  if (isEclipse(turn) && isNearSide(tile)) return false;
  if (terrain === 'e') return true;
  // 山脊比平地早见太阳一回合、晚别太阳一回合
  return Math.abs(hourAngle(tile, turn)) < (terrain === 'r' ? 90 + DEG_PER_TURN : 90);
}

export const isLit = (s: GameState, tile: number, turn: number = s.turn): boolean =>
  litTerrain(s.terrain[tile]!, tile, turn);

export const isNoon = (s: GameState, tile: number, turn: number = s.turn): boolean =>
  isLit(s, tile, turn) && Math.abs(hourAngle(tile, turn)) <= RULES.noonHour;

/** 距离下一次昼夜转换还有几回合；永昼/永夜返回 Infinity。不计日食。 */
export function turnsToFlip(s: GameState, tile: number, turn: number = s.turn): number {
  const t = s.terrain[tile]!;
  if (t === 'p' || t === 'e') return Infinity;
  const half = t === 'r' ? 90 + DEG_PER_TURN : 90;
  const now = Math.abs(hourAngle(tile, turn)) < half;
  for (let k = 1; k <= TURNS_PER_DAY; k++) if (Math.abs(hourAngle(tile, turn + k)) < half !== now) return k;
  return Infinity;
}

export type Phase = '清晨' | '上午' | '正午' | '下午' | '黄昏' | '夜' | '永昼' | '永夜' | '赤环';
export function phaseOf(s: GameState, tile: number, turn: number = s.turn): Phase {
  const t = s.terrain[tile]!;
  if (t === 'p') return '永夜';
  if (isEclipse(turn) && isNearSide(tile)) return '赤环';
  if (t === 'e') return '永昼';
  if (!isLit(s, tile, turn)) return '夜';
  const h = hourAngle(tile, turn);
  if (h < -60) return '清晨';
  if (h > 60) return '黄昏';
  if (Math.abs(h) <= RULES.noonHour) return '正午';
  return h < 0 ? '上午' : '下午';
}

/**
 * 回合对应的真实时刻（UTC）。末回合是阿波罗 11 号着陆的 1969-07-20 20:17:40，
 * 往前每回合 1/24 个朔望月（29.5 小时），于是第 1 回合落在 1969-03-25，正是上弦月。
 */
const LANDING = Date.UTC(1969, 6, 20, 20, 17, 40);
const TURN_MS = (29.530589 / TURNS_PER_DAY) * 86400000;
export const dateOf = (turn: number): Date => new Date(LANDING - (RULES.lastTurn - turn) * TURN_MS);

/** 第几个月日（从 1 起）与月时（0..23） */
export const dayOf = (turn: number): number => Math.floor((turn - 1) / TURNS_PER_DAY) + 1;
export const hourOf = (turn: number): number => ((turn - 1) % TURNS_PER_DAY) + 1;

/** 该回合是否正在耀斑。s.flare 记的是"从现在起还剩几回合"（3 为预警），推演未来时要相应扣掉 */
export function flaring(s: GameState, turn = s.turn): boolean {
  const left = s.flare - (turn - s.turn);
  return left === 1 || left === 2;
}
