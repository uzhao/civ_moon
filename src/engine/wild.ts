/** 无帆者：没有背帆、只能活在黑暗里的同类。每个夜晚从无主的暗处出来偷光，路过光路就停下来剪，天亮前不退就会被晒伤。 */
import { N, NEIGHBORS, dist, within } from '../geo.ts';
import { DIFFICULTY } from '../content.ts';
import type { Fx, GameState, Unit } from '../types.ts';
import { WILD } from '../types.ts';
import { dayOf, isLit, turnsToFlip } from './sun.ts';
import { pick, rand } from './rng.ts';
import { citiesOf, cityAt, isMilitary, ownerCiv, touch, unitsAt, visibleTo } from './world.ts';
import { resolveAttack } from './combat.ts';
import { startCut, whyNotCut } from './actions.ts';

export function wildTurn(s: GameState, fx: Fx[]): void {
  for (const id of s.units.filter((u) => u.civ === WILD).map((u) => u.id)) {
    const u = s.units.find((x) => x.id === id);
    if (u) roam(s, u, fx);
  }
  spawn(s);
}

function roam(s: GameState, u: Unit, fx: Fx[]): void {
  const lit = isLit(s, u.tile);
  // 和谁都一样，剪线要占满一回合：正剪着就守着不走，天亮了才撒手
  if (u.order === 'cut' && !lit) return;
  u.order = 'none';
  for (let step = 0; step < 2; step++) {
    if (!lit) {
      // 贴身有目标就动手：先挑冬眠的城，再挑落单的单位
      const prey = NEIGHBORS[u.tile]!.map((t) => {
        const c = cityAt(s, t);
        if (c) return { t, v: (c.awake ? 1 : 6) + (100 - c.hp) / 40 };
        const x = unitsAt(s, t).find((y) => y.civ !== WILD);
        return x ? { t, v: isMilitary(x) ? 2 + (100 - x.hp) / 40 : 5 } : null;
      }).filter((x) => x !== null).sort((a, b) => b.v - a.v)[0];
      if (prey && u.hp > 35 && prey.v >= 1.5) {
        resolveAttack(s, u, prey.t, fx);
        return;
      }
    }
    const goal = lit ? nearestDark(s, u.tile) : target(s, u);
    if (goal < 0) return;
    const next = NEIGHBORS[u.tile]!
      .filter((t) => !cityAt(s, t) && !unitsAt(s, t).length)
      .sort((a, b) => dist(a, goal) - dist(b, goal))[0];
    if (next === undefined || dist(next, goal) > dist(u.tile, goal)) return;
    const from = u.tile;
    u.tile = next;
    touch(s);
    fx.push({ k: 'move', unit: u.id, type: u.type, civ: WILD, path: [from, next] });
    if (!isLit(s, next) && whyNotCut(s, u) === null) return startCut(s, u);
  }
}

function target(s: GameState, u: Unit): number {
  let best = -1;
  let v = Infinity;
  for (const c of s.cities) {
    if (isLit(s, c.tile)) continue;
    const d = dist(c.tile, u.tile) - (c.awake ? 0 : 3);
    if (d < v && d <= 9) {
      v = d;
      best = c.tile;
    }
  }
  for (const x of s.units) {
    if (x.civ === WILD || isLit(s, x.tile)) continue;
    const d = dist(x.tile, u.tile) - (isMilitary(x) ? 0 : 2);
    if (d < v && d <= 5) {
      v = d;
      best = x.tile;
    }
  }
  return best;
}

function nearestDark(s: GameState, tile: number): number {
  return within(tile, 5).find((t) => !isLit(s, t)) ?? -1;
}

function spawn(s: GameState): void {
  const day = dayOf(s.turn);
  const k = DIFFICULTY[s.difficulty]!.wild;
  const seen = s.civs.filter((c) => c.alive).map((c) => visibleTo(s, c.id));
  for (const civ of s.civs) {
    if (!civ.alive) continue;
    const mine = s.units.filter((u) => u.civ === WILD && citiesOf(s, civ.id).some((c) => dist(c.tile, u.tile) <= 8)).length;
    if (mine >= Math.ceil((0.6 + day * 0.55) * k)) continue;
    if (rand(s) > (0.07 + 0.025 * day) * k) continue;
    const home = pick(s, citiesOf(s, civ.id).filter((c) => !isLit(s, c.tile)));
    if (!home) continue;
    const spot = pick(s, within(home.tile, 6).filter((t) =>
      dist(t, home.tile) >= 4 && !isLit(s, t) && turnsToFlip(s, t) > 3 && ownerCiv(s, t) < 0 && !unitsAt(s, t).length && !cityAt(s, t) && !seen.some((v) => v[t])));
    if (spot === undefined || spot >= N) continue;
    s.units.push({ id: s.nextId++, type: 'nightwalker', civ: WILD, tile: spot, hp: 100, mp: 0, charge: 99, gourd: false, dug: 0, order: 'none', goto: -1 });
    touch(s);
  }
}
