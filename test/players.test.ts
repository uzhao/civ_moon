/** 代打的脚本还走得动。各赢几成不在这里看，那要跑上几百局，见 players.ts。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES } from '../src/content.ts';
import { citiesOf, endTurn, hostile, isNearSide, newGame, touch } from '../src/engine/index.ts';
import { NEIGHBORS, dist, idx } from '../src/geo.ts';
import type { BuildItem } from '../src/types.ts';
import { lab } from './lab.ts';
import { PLAYERS, takeTurn, type Player, type PlayerName } from './players.ts';
import { invariants } from './sim.ts';

const EQ = 15;
const nameOf = (it: BuildItem | null): string => (it && 'id' in it ? it.id : 'nothing');

for (const name of Object.keys(PLAYERS) as PlayerName[])
  test(`代打「${name}」：走三十六回合不出错，添了城，照它的次序学`, () => {
    const s = newGame({ tribe: 'tranq', difficulty: 1, seed: 7 });
    const p: Player = PLAYERS[name]();
    while (s.turn < 36) {
      takeTurn(s, p);
      endTurn(s);
      assert.deepEqual(invariants(s), [], `turn ${s.turn}`);
    }
    assert.ok(citiesOf(s, s.human).length > 1, 'It never founded a second city');
    for (const t of p.techs?.slice(0, 3) ?? []) assert.ok(s.civs[s.human]!.techs.includes(t), `${t} should be among the first`);
  });

test('代打「rush」：四支队伍围到敌都跟前；头一个月日不动手，过了就宣战、扑上去', () => {
  const g = lab({ human: true });
  const { s } = g;
  g.city(0, idx(10, EQ));
  const goal = g.city(1, idx(20, EQ), { hp: 100 });
  for (const t of NEIGHBORS[idx(17, EQ)]!.slice(0, 4)) g.unit(0, t, 'slinger');
  const p = PLAYERS.rush();
  s.turn = RULES.truce;
  touch(s);
  takeTurn(s, p);
  assert.ok(!hostile(s, 0, 1), 'It went to war during the truce');
  g.tick();
  takeTurn(s, p);
  assert.ok(hostile(s, 0, 1), 'It never goes to war');
  assert.ok(goal.hp < 100, 'Nobody attacks');
  assert.ok(s.units.filter((u) => u.civ === 0 && dist(u.tile, goal.tile) <= 2).length > 1, 'They stay away');
});

test('代打「ark」：后半局投射器一造得了就开工；投射器有了，接着造奔蓝舟', () => {
  const g = lab({ human: true });
  // 投射器要用钛
  g.s.resource = [...g.s.resource].with(idx(11, EQ), 'T').join('');
  const c = g.city(0, idx(10, EQ), { pop: 6 });
  g.city(1, idx(30, EQ));
  g.s.turn = RULES.lastTurn / 2;
  touch(g.s);
  const p = PLAYERS.ark();
  takeTurn(g.s, p);
  assert.equal(nameOf(c.item), 'massdriver');
  c.buildings.push('massdriver');
  touch(g.s);
  takeTurn(g.s, p);
  assert.equal(nameOf(c.item), 'ark');
});

test('代打「hush」：临近着陆，蒙上自己正面的城；背面的不必', () => {
  const g = lab({ human: true });
  const near = [...Array(48).keys()].map((x) => idx(x, EQ));
  const [front, back] = [near.find(isNearSide)!, near.find((t) => !isNearSide(t))!];
  const cities = [front, back].map((t) => g.city(0, t, { pop: 3 }));
  g.s.turn = RULES.lastTurn - 18;
  touch(g.s);
  takeTurn(g.s, PLAYERS.hush());
  assert.deepEqual(cities.map((c) => nameOf(c.item) === 'conceal' || c.concealed), [true, false]);
});
