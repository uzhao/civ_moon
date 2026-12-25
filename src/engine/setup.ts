/** 开局 */
import { N, NEIGHBORS } from '../geo.ts';
import { SKY, TRIBE, TRIBES } from '../content.ts';
import type { Civ, GameState, TribeId, Unit, UnitType } from '../types.ts';
import { MOON } from '../data/moon.ts';
import { maxCharge, maxMove, touch } from './world.ts';
import { refreshVision } from './actions.ts';
import { log } from './log.ts';

export const SAVE_VERSION = 2;

export interface NewGame {
  /** 玩家选的部族；null 为全电脑对局 */
  tribe: TribeId | null;
  difficulty?: number;
  seed?: number;
}

export function newGame(o: NewGame): GameState {
  const seed = (o.seed ?? 1) | 0;
  const human = o.tribe ? TRIBES.indexOf(o.tribe) : -1;
  const civs = TRIBES.map((tribe, id): Civ => ({
    id, tribe, human: id === human, alive: true, techs: TRIBE[tribe].opens ? ['knap', TRIBE[tribe].opens] : ['knap'], research: null, plan: [], insight: 0, doctrines: [],
    explored: new Array<number>(Math.ceil(N / 32)).fill(0), landmarks: [], settlersBuilt: 0, attitude: TRIBES.map(() => 0),
    ringOn: false, ringHeld: 0, capsHeld: -1, alarm: -1, gifted: TRIBES.map(() => -99), arkArrives: -1, arkBuilt: false, seenBlue: false, knocked: false, night: { up: 0, down: 0, sci: 0 }, last: { light: 0, sci: 0 },
  }));
  const s: GameState = {
    v: SAVE_VERSION, seed, rng: seed ^ 0x5eed1e55, turn: 1, difficulty: o.difficulty ?? 1, human,
    terrain: MOON.terrain, resource: MOON.resource, owner: new Array<number>(N).fill(-1),
    civs, cities: [], units: [], links: [],
    relations: civs.map(() => civs.map(() => ({ met: false, war: false, covenant: false, since: 0 }))),
    claimedLandmarks: [], wonders: [], log: [], nextId: 1, flare: 0, offers: [], offerCooldown: civs.map(() => 0), winner: null,
  };
  for (const c of civs) {
    const at = MOON.starts[c.tribe];
    // 随行队伍站在起点旁好走的格子上
    const near = [...NEIGHBORS[at]!].filter((t) => s.terrain[t] !== 'p')
      .sort((a, b) => 'mbherp'.indexOf(s.terrain[a]!) - 'mbherp'.indexOf(s.terrain[b]!) || a - b);
    const put = (type: UnitType, tile: number): void => {
      const u: Unit = { id: s.nextId++, type, civ: c.id, tile, hp: 100, mp: 0, charge: 0, gourd: false, dug: 0, order: 'none', goto: -1 };
      s.units.push(u);
      touch(s);
      u.charge = maxCharge(s, u);
      u.mp = maxMove(s, u);
    };
    // 两支拓荒队：头一座城就地扎营，第二座城往哪儿放是开局第一个真正的选择
    put('settler', at);
    put('slinger', near[0] ?? at);
    put('settler', near[0] ?? at);
    put('scout', near[1] ?? at);
  }
  log(s, -1, 'info', SKY[0]!.text);
  for (const c of civs) refreshVision(s, c.id, []);
  return s;
}
