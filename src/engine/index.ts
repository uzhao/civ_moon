/** 规则引擎对外接口。界面、AI、测试都只从这里取用。 */
import { dist } from '../geo.ts';
import type { Action, Fx, GameState } from '../types.ts';
import { scout, think } from '../ai/brain.ts';
import { UNIT } from '../content.ts';
import { act } from './actions.ts';
import { log } from './log.ts';
import { hostile, isMilitary, unitById, unitsOf, visibleTo } from './world.ts';
import { endTurn as advance } from './turn.ts';

export { wrap180 as wrapDeg } from '../geo.ts';
export * from './sun.ts';
export * from './world.ts';
export * from './economy.ts';
export * from './links.ts';
export * from './combat.ts';
export * from './diplomacy.ts';
export * from './actions.ts';
export { newGame, SAVE_VERSION, type NewGame } from './setup.ts';
export { scoreOf, best, silent, holdOf, capitalsOf } from './turn.ts';
export { suggestSites } from '../ai/brain.ts';

/** 执行玩家先前下达的长途、自动探索指令；敌人逼近时唤醒待命的队伍。给出 only 则只处理那一支 */
export function runOrders(s: GameState, civ: number, only = -1): Fx[] {
  const fx: Fx[] = [];
  const me = s.civs[civ]!;
  const run = (a: Action): boolean => {
    const r = act(s, civ, a);
    if (r.ok) fx.push(...r.fx);
    return r.ok;
  };
  for (const id of unitsOf(s, civ).map((u) => u.id)) {
    const u = unitById(s, id);
    if (!u || u.order === 'none' || (only >= 0 && id !== only)) continue;
    const v = visibleTo(s, civ);
    const danger = s.units.some((x) => v[x.tile] && hostile(s, civ, x.civ) && isMilitary(x) && dist(x.tile, u.tile) <= 2);
    if (danger) {
      u.order = 'none';
      u.goto = -1;
    } else if (u.order === 'goto') {
      if (u.goto < 0 || !run({ t: 'move', unit: id, to: u.goto })) {
        u.order = 'none';
        u.goto = -1;
      }
    } else if (u.order === 'explore') {
      const at = u.tile;
      scout(s, me, u, run);
      const w = unitById(s, id);
      if (!w) continue;
      w.goto = -1;
      // 没有可探索的地方了。玩家刚下的令，由界面当场答复；走着走着停下来的，才记一笔
      const stuck = w.tile === at && w.mp > 0 && w.charge > 3;
      w.order = stuck ? 'none' : 'explore';
      if (stuck && only < 0) log(s, civ, 'info', `${UNIT[w.type].name}把附近能去的地方都走遍了，等你指路`, w.tile);
    }
  }
  return fx;
}

/** 结束回合：电脑文明依次行动，然后世界推进一回合 */
export const endTurn = (s: GameState): Fx[] => advance(s, think);
