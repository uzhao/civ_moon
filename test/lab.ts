/** 实验台：在空白月面上摆出想要的局面，便于单独检验一条规则。 */
import { N } from '../src/geo.ts';
import { TECH_IDS } from '../src/content.ts';
import type { City, Fx, GameState, Unit, UnitType } from '../src/types.ts';
import { WILD } from '../src/types.ts';
import { act, foundCity, linkLive, maxCharge, maxMove, newGame, touch } from '../src/engine/index.ts';
import { endTurn } from '../src/engine/turn.ts';

export interface Lab {
  s: GameState;
  city: (civ: number, tile: number, patch?: Partial<City>) => City;
  unit: (civ: number, tile: number, type: UnitType) => Unit;
  /** 推进若干回合，电脑什么都不做，无帆者也不来搅局；返回最后一回合的特效 */
  tick: (n?: number) => Fx[];
}

/** 空白月面：全是月海、没有资源、没有单位；四个文明都在，彼此已相识，科技随意 */
export function lab(o: { techs?: 'all' | 'none'; terrain?: (i: number) => string; human?: boolean } = {}): Lab {
  const s = newGame({ tribe: o.human ? 'tranq' : null, seed: 5 });
  s.units = [];
  s.log = [];
  s.terrain = Array.from({ length: N }, (_, i) => o.terrain?.(i) ?? 'm').join('');
  s.resource = '.'.repeat(N);
  for (const c of s.civs) {
    c.explored = c.explored.map(() => 0xffffffff);
    c.techs = o.techs === 'none' ? ['knap'] : [...TECH_IDS];
    c.landmarks = [];
    c.insight = 0;
    c.doctrines = [];
  }
  for (const row of s.relations) for (const r of row) r.met = true;
  touch(s);
  return {
    s,
    city(civ, tile, patch = {}) {
      const c = foundCity(s, civ, tile, []);
      Object.assign(c, patch);
      touch(s);
      return c;
    },
    unit(civ, tile, type) {
      const u: Unit = { id: s.nextId++, type, civ, tile, hp: 100, mp: 0, charge: 0, gourd: false, dug: 0, order: 'none', goto: -1 };
      s.units.push(u);
      touch(s);
      u.charge = maxCharge(s, u);
      u.mp = maxMove(s, u);
      return u;
    },
    tick(n = 1) {
      let fx: Fx[] = [];
      for (let i = 0; i < n; i++) {
        fx = endTurn(s, () => {});
        s.units = s.units.filter((u) => u.civ !== WILD);
        touch(s);
      }
      return fx;
    },
  };
}
export { act, linkLive };
