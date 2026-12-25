/** 规则单测。数值一律取自 content.ts，这里检验的是关系而不是具体数字。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { H, N, W, colOf, dist, idx, tileAtLatLon, within } from '../src/geo.ts';
import { BUILDING, ERA_GATE, RESOURCE, RULES, TECH, TECH_IDS, UNIT } from '../src/content.ts';
import type { Fx, GameState, Link } from '../src/types.ts';
import {
  act, attackPower, blocker, cityPower, check, defendPower, forecastDay, gridsOf, growthNeed, isEclipse, isLit, linkSpan, newGame, odds, plan, planLink, reachable,
  ringStatus, ringWith, silent, subLon, techPath, touch, turnsToFlip, unitsAt, whyNotTech, capOf, endTurn, explorePaths, maxCharge,
  buildOptions, chargeAfter, complement, dozers, foundCity, frostIn, hasResource, holdOf, isNearSide, lack, runOrders, showing, unitsOf, upkeepOf, vigils,
} from '../src/engine/index.ts';
import { lab } from './lab.ts';

const EQ = 15; // 赤道附近的一行
/** 找一个从现在起至少还亮（或还黑）若干回合的格子 */
function tileWhere(s: GameState, f: (t: number) => boolean, row = EQ): number {
  for (let c = 0; c < W; c++) if (f(idx(c, row))) return idx(c, row);
  throw new Error('No tile matches');
}
const bright = (s: GameState, n = 6): number => tileWhere(s, (t) => isLit(s, t) && turnsToFlip(s, t) === n);
const dark = (s: GameState, n = 6): number => tileWhere(s, (t) => !isLit(s, t) && turnsToFlip(s, t) === n);

/** 谁以什么方式赢了；还没分出胜负则为空 */
const over = (s: GameState): string => (s.winner ? `${s.winner.civ}/${s.winner.kind}` : '');

test('科技：任何目标的研究路线都合法且不重复', () => {
  const { s } = lab({ techs: 'none' });
  const me = s.civs[0]!;
  for (const goal of TECH_IDS) {
    me.techs = ['knap'];
    const path = techPath(me, goal);
    assert.equal(new Set(path).size, path.length);
    for (const t of path) {
      assert.equal(whyNotTech(me, t), null, `${goal}: ${t}`);
      me.techs.push(t);
    }
    if (goal !== 'knap') assert.ok(me.techs.includes(goal));
  }
});

test('科技：跨纪需要上一纪的若干项', () => {
  const { s } = lab({ techs: 'none' });
  const me = s.civs[0]!;
  for (const t of TECH_IDS.filter((x) => TECH[x].era === 1)) assert.notEqual(whyNotTech(me, t), null);
  me.techs = TECH_IDS.filter((x) => TECH[x].era === 0).slice(0, ERA_GATE[1]);
  assert.equal(whyNotTech(me, 'gnomon'), null);
});

test('经济：预告与结算完全一致', () => {
  const g = lab();
  const a = g.city(0, bright(g.s, 3), { pop: 5, energy: 12 });
  g.city(0, a.tile + 5, { pop: 3, energy: 4 });
  g.city(0, dark(g.s, 4), { pop: 4, energy: 9 });
  for (let k = 0; k < 30; k++) {
    const p = plan(g.s, 0, g.s.turn + 1);
    const want = p.grids.flatMap((x) => x.cities.map((c) => ({ id: c.city.id, awake: c.awake, prod: c.out.prod, sci: c.out.sci })));
    const pool = p.grids.reduce((n, x) => n + x.after, 0);
    const insight = g.s.civs[0]!.insight;
    g.tick();
    for (const w of want) {
      const c = g.s.cities.find((x) => x.id === w.id)!;
      assert.equal(c.awake, w.awake);
      assert.ok(Math.abs(c.last.prod - w.prod) < 1e-6);
    }
    assert.ok(Math.abs(g.s.cities.filter((c) => c.civ === 0).reduce((n, c) => n + c.energy, 0) - pool) < 1e-6);
    // 赤环当回合另有见证之智
    if (!isEclipse(g.s.turn)) assert.ok(Math.abs(g.s.civs[0]!.insight - insight - p.sci) < 1e-6);
  }
});

test('冬眠：没有存光的城在夜里睡着，不耗光、几乎不产出，天亮自己醒', () => {
  const g = lab({ techs: 'none' });
  const c = g.city(0, dark(g.s, 5), { pop: 4, energy: 0 });
  g.tick();
  assert.equal(c.awake, false);
  assert.equal(c.last.sci, 0);
  assert.equal(c.energy, 0);
  const pop = c.pop;
  g.tick(3);
  assert.equal(c.pop, pop);
  g.tick(1);
  assert.equal(c.awake, true);
  assert.ok(c.last.light > 0);
});

test('守夜关闭时直接冬眠，把光留着', () => {
  const g = lab({ techs: 'none' });
  const c = g.city(0, dark(g.s, 5), { pop: 2, energy: 18, vigil: false });
  g.tick();
  assert.equal(c.awake, false);
  assert.equal(c.energy, 18);
});

test('换班：白天下地，夜里回城观星，智识翻倍', () => {
  // 用玩家一方来量：电脑的产出另有难度与微调两层系数
  const g = lab({ techs: 'none', terrain: () => 'h', human: true });
  const c = g.city(0, bright(g.s, 6), { pop: 3, energy: 19 });
  const at = (): ReturnType<typeof plan>['grids'][0]['cities'][0] => plan(g.s, 0, g.s.turn + 1).grids[0]!.cities[0]!;
  assert.deepEqual([at().worked.length, at().stars], [3, 0]);
  const day = at().out;
  g.tick(6);
  const p = at();
  assert.equal(p.lit, false);
  assert.equal(p.awake, true);
  assert.deepEqual([p.worked.length, p.stars], [0, c.pop]);
  assert.equal(p.out.sci, 2 * c.pop * RULES.nightSci);
  assert.ok(p.out.prod < day.prod && p.out.sci > day.sci);
});

test('侧重总有用：周围没水也能汲霜，睡下去的城不观星', () => {
  const g = lab({ techs: 'none' });
  const c = g.city(2, bright(g.s, 6), { pop: 4, focus: 'water', energy: 20 });
  assert.ok(plan(g.s, 2, g.s.turn + 1).grids[0]!.cities[0]!.frost > 0);
  c.focus = 'sci';
  assert.ok(plan(g.s, 2, g.s.turn + 1).grids[0]!.cities[0]!.stars > 0);
  const d = g.city(3, dark(g.s, 8), { pop: 4, energy: 0 });
  g.tick();
  assert.equal(d.awake, false);
  assert.equal(d.last.sci, 0);
});

test('夜耗：整座城一份，每个人再一份，熔岩管里减半', () => {
  const g = lab({ techs: 'none' });
  const t = dark(g.s, 8);
  const c = g.city(2, t, { pop: 3 });
  assert.equal(upkeepOf(g.s, c, g.s.turn), RULES.nightBase + 3 * RULES.nightUpkeep);
  g.s.resource = g.s.resource.slice(0, t) + 't' + g.s.resource.slice(t + 1);
  assert.equal(upkeepOf(g.s, c, g.s.turn), (RULES.nightBase + 3 * RULES.nightUpkeep) / 2);
});

test('耀斑：预警当回合不加光，之后两回合受光格加五成', () => {
  const g = lab();
  g.city(0, bright(g.s, 8), { pop: 3 });
  const gen = (k: number): number => plan(g.s, 0, g.s.turn + k).grids[0]!.gen;
  const calm = gen(1);
  g.s.flare = 3;
  assert.ok(gen(1) > calm && gen(2) > calm);
  assert.equal(gen(3), calm);
});

test('盟约：盟友首都亮着时，自己首都的夜耗全免；商盟再照看其余天黑的城', () => {
  const g = lab();
  g.s.turn = 30;
  const a = dark(g.s, 8);
  const cap = g.city(0, a, { pop: 2, energy: 0, capitalOf: 0 });
  g.city(0, idx(colOf(a), 20), { pop: 2, energy: 0 });
  g.city(1, bright(g.s, 6), { capitalOf: 1 });
  const at = g.s.turn + 1;
  const awake = (): boolean => plan(g.s, 0, at).grids.flatMap((x) => x.cities).find((x) => x.city.id === cap.id)!.awake;
  assert.equal(plan(g.s, 0, at).covenantLight, 0);
  assert.equal(awake(), false);
  g.s.relations[0]![1]!.covenant = g.s.relations[1]![0]!.covenant = true;
  touch(g.s);
  assert.equal(plan(g.s, 0, at).covenantLight, upkeepOf(g.s, cap, at));
  assert.equal(awake(), true);
  // 对方首都在亮处，用不着我们
  assert.equal(plan(g.s, 1, at).covenantLight, 0);
  g.s.civs[0]!.doctrines = ['daynightleague'];
  assert.equal(plan(g.s, 0, at).covenantLight, upkeepOf(g.s, cap, at) + RULES.leagueLight);
  // 关掉守夜就没有夜耗可免
  cap.vigil = false;
  g.s.civs[0]!.doctrines = [];
  touch(g.s);
  assert.equal(plan(g.s, 0, at).covenantLight, 0);
});

test('头一回天黑：月球另一面的部族敲石头来问候，并向玩家提议结盟；只此一次', () => {
  const s = newGame({ tribe: 'tranq', difficulty: 0, seed: 7 });
  const cap = foundCity(s, 0, unitsOf(s, 0).find((u) => u.type === 'settler')!.tile, []);
  const dusk = turnsToFlip(s, cap.tile);
  assert.ok(isLit(s, cap.tile));
  for (let k = 1; k < dusk; k++) endTurn(s);
  assert.equal(s.civs[0]!.knocked, false);
  endTurn(s);
  assert.equal(isLit(s, cap.tile), false);
  assert.equal(s.civs[0]!.knocked, true);
  // 敲石头的是昼夜最互补的那一族；别家也可能凑巧同一回合来提议，不去管
  const far = s.civs.filter((c) => c.id > 0).sort((a, b) => complement(s, 0, b.id) - complement(s, 0, a.id))[0]!;
  const o = s.offers.find((x) => x.to === 0 && x.from === far.id && x.kind === 'covenant');
  assert.ok(o);
  assert.ok(act(s, 0, { t: 'answer', from: o.from, yes: true }).ok);
  assert.ok(s.relations[0]![o.from]!.covenant);
});

test('冬眠的城水照收，睡着也长个子；料和智停下', () => {
  const g = lab();
  g.s.turn = 30;
  const c = g.city(0, dark(g.s, 8), { pop: 3, energy: 0 });
  const p = plan(g.s, 0, g.s.turn + 1).grids[0]!.cities[0]!;
  assert.equal(p.awake, false);
  assert.ok(p.out.water > 0);
  assert.equal(p.out.prod, 0);
  assert.equal(p.out.sci, 0);
  assert.equal(p.city.id, c.id);
});

test('军队：养得起的不要钱，多出来的每支耗光', () => {
  const g = lab();
  g.city(0, bright(g.s, 6));
  for (let i = 0; i < 1 + RULES.freeUnits; i++) g.unit(0, idx(i, 3), 'slinger');
  assert.equal(plan(g.s, 0, g.s.turn + 1).unitUpkeep, 0);
  g.unit(0, idx(20, 3), 'slinger');
  assert.equal(plan(g.s, 0, g.s.turn + 1).unitUpkeep, RULES.unitUpkeep);
});

test('预报：逐时推演与真正一回合回合走下来一致', () => {
  const g = lab({ techs: 'none' });
  const c = g.city(2, bright(g.s, 4), { pop: 5, energy: 10, buildings: ['stones'] });
  c.water = -1e6; // 锁住人口，预报本来就按现有人口推
  const f = forecastDay(g.s, c);
  for (const h of f) {
    g.tick();
    assert.equal(c.awake, h.awake);
    assert.equal(isLit(g.s, c.tile), h.lit);
    assert.ok(Math.abs(c.energy / capOf(g.s, c) - h.fill) < 1e-6);
  }
});

test('预报：聚能后面排着别的，只算这一回合', () => {
  for (const queue of [[], [{ k: 'unit', id: 'scout' } as const]]) {
    const g = lab({ techs: 'none' });
    const c = g.city(2, dark(g.s, 9), { pop: 5, energy: 14, buildings: ['stones'], item: { k: 'project', id: 'storelight' }, queue: [...queue] });
    c.water = -1e6;
    for (const h of forecastDay(g.s, c, 12)) {
      g.tick();
      assert.equal(c.awake, h.awake);
      assert.ok(Math.abs(c.energy / capOf(g.s, c) - h.fill) < 1e-6);
    }
  }
});

test('同一张光网里，首都最后一个睡：别的城先睡下的，数得出是几座', () => {
  const g = lab({ techs: 'none' });
  const { s } = g;
  s.civs[0]!.techs.push('relay');
  const at = dark(s, 8);
  const cs = [0, 3, 6].map((d) => g.city(0, at + d, { pop: 5, energy: 0 }));
  for (const b of cs.slice(1)) s.links.push({ id: s.nextId++, civ: 0, a: cs[0]!.id, b: b.id, path: planLink(s, s.civs[0]!, cs[0]!, b, 99)!, cutTile: -1, cutUntil: 0 });
  touch(s);
  // 光多得用不完，谁也不睡；只够一座城的，另两座先睡
  cs[0]!.energy = 999;
  assert.equal(dozers(s, cs[0]!, 0, 1), 0);
  cs[0]!.energy = 14;
  const f = forecastDay(s, cs[0]!);
  assert.ok(f[0]!.awake, 'capital stays up');
  assert.equal(dozers(s, cs[0]!, 0, 1), 2);
});

test('守夜格：下一个黑夜哪几回合醒着，与真正走下来一致', () => {
  const g = lab({ techs: 'none' });
  const c = g.city(2, bright(g.s, 4), { pop: 4, energy: 10, buildings: ['stones'] });
  c.water = -1e6;
  const row = vigils(g.s, 2).get(c.id)!;
  const seen: boolean[] = [];
  for (let k = 0; k < 40; k++) {
    g.tick();
    if (!isLit(g.s, c.tile) && !(isEclipse(g.s.turn) && isNearSide(c.tile))) {
      // 天黑以后，剩下的几格也得对得上
      if (seen.length === 1) assert.deepEqual(vigils(g.s, 2).get(c.id), row.slice(2));
      seen.push(c.awake);
    } else if (seen.length) break;
  }
  assert.deepEqual(row, seen);
  assert.ok(row.includes(true) && row.includes(false));
});

test('行军：预告的到达回合与体光，与真正走到时相符；逐日的人走进黑夜会慢下来', () => {
  for (const [from, step] of [[dark, 6], [dark, -6], [bright, 14], [bright, 9]] as const) {
    const g = lab({ techs: 'none', human: true });
    const u = g.unit(0, from(g.s, 5), 'slinger');
    const to = idx((colOf(u.tile) + step + W) % W, EQ);
    const m = explorePaths(g.s, u, { target: to });
    const path: number[] = [];
    for (let t = to; t >= 0; t = m.get(t)!.prev) path.unshift(t);
    const q = chargeAfter(g.s, u, path, path.map((t) => m.get(t)!.turns));
    assert.ok(act(g.s, 0, { t: 'move', unit: u.id, to }).ok);
    let k = 0;
    for (; k < 12 && u.tile !== to; k++) {
      g.tick();
      runOrders(g.s, 0);
    }
    assert.equal(u.tile, to);
    assert.deepEqual([k, u.charge], [m.get(to)!.turns, q]);
  }
});

test('急报：城挨了打，守方一回合只听见一声；冬眠一夜只报一回', () => {
  const g = lab();
  const t = dark(g.s, 9);
  const c = g.city(0, t, { pop: 3, energy: 0 });
  g.s.relations[0]![1]!.war = g.s.relations[1]![0]!.war = true;
  // 贴着打：背面的夜里没有地照，隔着两格就看不见城了
  const at = within(t, 1).filter((x) => x !== t);
  const us = [g.unit(1, at[0]!, 'slinger'), g.unit(1, at[3]!, 'slinger')];
  const heard = (re: RegExp): number => g.s.log.filter((l) => l.civ === 0 && re.test(l.text)).length;
  for (const u of us) assert.ok(act(g.s, 1, { t: 'attack', unit: u.id, to: t }).ok);
  assert.equal(heard(/在攻打/), 1);
  g.tick();
  assert.ok(act(g.s, 1, { t: 'attack', unit: us[0]!.id, to: t }).ok);
  assert.equal(heard(/在攻打/), 2);
  c.energy = 12;
  g.tick(6);
  assert.equal(heard(/全城冬眠/), 1);
});

test('急造：拓荒队只差一人、下回合人就到，照样放行', () => {
  const g = lab({ techs: 'none' });
  const c = g.city(0, bright(g.s), { pop: 1, energy: 400, item: { k: 'unit', id: 'settler' } });
  assert.match(check(g.s, 0, { t: 'rush', city: c.id }) ?? '', /人口/);
  c.water = growthNeed(1) - 0.01;
  assert.ok(act(g.s, 0, { t: 'rush', city: c.id }).ok);
  g.tick();
  assert.equal(unitsOf(g.s, 0).filter((u) => u.type === 'settler').length, 1);
});

test('光网：接通后共用电池，白天的城养着黑夜里的城', () => {
  const g = lab();
  const day = g.city(0, bright(g.s, 5), { pop: 6, energy: 20 });
  // 往东找一座已经入夜的城
  let east = day.tile;
  while (isLit(g.s, east)) east = idx(colOf(east) + 1, EQ);
  const night = g.city(0, idx(colOf(east) + 1, EQ), { pop: 3, energy: 0 });
  assert.equal(gridsOf(g.s, 0).length, 2);
  const path = planLink(g.s, g.s.civs[0]!, day, night, 99)!;
  g.s.links.push({ id: g.s.nextId++, civ: 0, a: day.id, b: night.id, path, cutTile: -1, cutUntil: 0 });
  touch(g.s);
  assert.equal(gridsOf(g.s, 0).length, 1);
  g.tick();
  assert.equal(night.awake, true);
  g.s.links[0]!.cutTile = path[2]!;
  g.s.links[0]!.cutUntil = 999;
  night.energy = 0;
  touch(g.s);
  assert.equal(gridsOf(g.s, 0).length, 2);
  g.tick();
  assert.equal(night.awake, false);
});

test('光路：跨度随科技增长，超出跨度不可架', () => {
  const g = lab({ techs: 'none' });
  const me = g.s.civs[0]!;
  const gap = RULES.linkSpan.relay + 1;
  const a = g.city(0, idx(10, EQ));
  const b = g.city(0, idx(10 + gap, EQ));
  assert.equal(linkSpan(g.s, me), 0);
  me.techs.push('relay');
  assert.equal(planLink(g.s, me, a, b), null);
  me.techs.push('alcable');
  assert.equal(planLink(g.s, me, a, b)!.length - 1, gap);
});

/** 沿一行每隔 gap 列建一座城并首尾相连 */
function belt(row: number, gap: number, close: boolean): { s: GameState; links: Link[] } {
  const g = lab();
  const cs = Array.from({ length: Math.floor(W / gap) }, (_, i) => g.city(0, idx(i * gap, row), { pop: 1 }));
  cs.forEach((c, i) => {
    const n = cs[(i + 1) % cs.length]!;
    if (i === cs.length - 1 && !close) return;
    g.s.links.push({ id: g.s.nextId++, civ: 0, a: c.id, b: n.id, path: planLink(g.s, g.s.civs[0]!, c, n, 99)!, cutTile: -1, cutUntil: 0 });
  });
  touch(g.s);
  return { s: g.s, links: g.s.links };
}

test('光路：直线够得着、绕路才走得通的，说清楚差几格；中间被堵死的也说一声', () => {
  // 两城之间立一道永夜坑似的界墙：别人的领土架不过去
  const g = lab();
  const { s } = g;
  s.civs[0]!.techs = ['knap', 'relay'];
  const gap = RULES.linkSpan.relay;
  const a = g.city(0, idx(10, EQ));
  const b = g.city(0, idx(10 + gap, EQ));
  const why = (): string | null | undefined => buildOptions(s, a).find((o) => o.item.k === 'link' && o.item.to === b.id)?.why;
  assert.equal(why(), null);
  const wall = g.city(1, idx(10 + (gap >> 1), EQ - 1));
  for (let r = EQ - 2; r <= EQ + 1; r++) s.owner[idx(10 + (gap >> 1), r)] = wall.id;
  touch(s);
  assert.match(why()!, /^要绕路，得走 \d+ 格，眼下最多架 \d+ 格$/);
  for (let r = 0; r < 30; r++) s.owner[idx(10 + (gap >> 1), r)] = wall.id;
  touch(s);
  assert.match(why()!, /绕不过去/);
});

test('缺矿：领土里没有、有了还不会用、盟友有却不会用，各有各的说法', () => {
  const g = lab({ techs: 'none' });
  const { s } = g;
  const a = g.city(0, idx(10, EQ));
  const b = g.city(1, idx(16, EQ));
  const put = (t: number, r: string): void => {
    s.resource = s.resource.slice(0, t) + r + s.resource.slice(t + 1);
    touch(s);
  };
  assert.match(lack(s, 0, 'T'), /^领土里得有「钛铁矿」/);
  s.relations[0]![1]!.covenant = s.relations[1]![0]!.covenant = true;
  put(b.tile + 1, 'T');
  assert.match(lack(s, 0, 'T'), /穴居部有「钛铁矿」，可他们还没学会/);
  put(a.tile + 1, 'T');
  assert.match(lack(s, 0, 'T'), /^领土里有「钛铁矿」，还得学会/);
  s.civs[0]!.techs.push(RESOURCE.T.tech!);
  touch(s);
  assert.equal(hasResource(s, 0, 'T'), true);
});

test('光环：只有真正绕月一圈才算闭合', () => {
  const open = ringStatus(belt(EQ, 6, false).s, 0);
  assert.equal(open.closed, false);
  assert.ok(open.coverage > 0.8 && open.coverage < 1);
  const ring = belt(EQ, 6, true);
  assert.deepEqual([ringStatus(ring.s, 0).closed, ringStatus(ring.s, 0).coverage], [true, 1]);
  ring.links[3]!.cutTile = ring.links[3]!.path[2]!;
  touch(ring.s);
  assert.equal(ringStatus(ring.s, 0).closed, false);
});

test('光环：架线之前就能算准架完是什么样，而且不动局面', () => {
  const { s, links } = belt(EQ, 6, false);
  const [a, b] = [s.cities.at(-1)!, s.cities[0]!];
  const path = planLink(s, s.civs[0]!, a, b, 99)!;
  const before = JSON.stringify(s);
  const guess = ringWith(s, 0, a, b, path);
  assert.equal(JSON.stringify(s), before);
  links.push({ id: s.nextId++, civ: 0, a: a.id, b: b.id, path, cutTile: -1, cutUntil: 0 });
  touch(s);
  assert.deepEqual(guess, ringStatus(s, 0));
  assert.deepEqual([guess.closed, guess.coverage], [true, 1]);
});

test('光环：原地打转的小圈不算', () => {
  const g = lab();
  const cs = [idx(10, 10), idx(15, 10), idx(15, 15), idx(10, 15)].map((t) => g.city(0, t));
  cs.forEach((c, i) => {
    const n = cs[(i + 1) % 4]!;
    g.s.links.push({ id: g.s.nextId++, civ: 0, a: c.id, b: n.id, path: planLink(g.s, g.s.civs[0]!, c, n, 99)!, cutTile: -1, cutUntil: 0 });
  });
  touch(g.s);
  assert.equal(ringStatus(g.s, 0).closed, false);
});

/** 一圈八座城：前 mine 座是 0 号文明的，其余是 1 号的，相邻两城都有光路 */
function shared(mine: number): GameState {
  const g = lab();
  const cs = Array.from({ length: 8 }, (_, i) => g.city(i < mine ? 0 : 1, idx(i * 6, EQ), { pop: 1 }));
  g.s.relations[0]![1]!.covenant = g.s.relations[1]![0]!.covenant = true;
  touch(g.s);
  cs.forEach((c, i) => {
    const n = cs[(i + 1) % 8]!;
    g.s.links.push({ id: g.s.nextId++, civ: c.civ, a: c.id, b: n.id, path: planLink(g.s, g.s.civs[c.civ]!, c, n, 99)!, cutTile: -1, cutUntil: 0 });
  });
  touch(g.s);
  return g.s;
}
test('光环：盟友的光路也算，但自己架的要占到半圈；毁约就散', () => {
  const s = shared(5);
  assert.deepEqual([ringStatus(s, 0).closed, ringStatus(s, 1).closed], [true, false]);
  assert.equal(ringStatus(s, 0).coverage, 1);
  assert.ok(ringStatus(s, 0).own < 1);
  // 通往盟友的光路不共用电池
  assert.ok(gridsOf(s, 0).every((g) => g.every((c) => c.civ === 0)));
  s.relations[0]![1]!.covenant = s.relations[1]![0]!.covenant = false;
  touch(s);
  assert.equal(ringStatus(s, 0).closed, false);
  assert.equal(ringStatus(shared(2), 0).closed, false);
});

test('光路：可以架到盟友城里，不能架到别人城里', () => {
  const g = lab();
  const a = g.city(0, idx(10, EQ));
  const b = g.city(1, idx(15, EQ));
  const has = (): boolean => buildOptions(g.s, a).some((o) => o.item.k === 'link' && o.item.to === b.id && !o.why);
  assert.equal(has(), false);
  g.s.relations[0]![1]!.covenant = g.s.relations[1]![0]!.covenant = true;
  touch(g.s);
  assert.equal(has(), true);
});

test('奔蓝：发射清空全国的光，按时抵达即胜', () => {
  const g = lab();
  g.s.turn = RULES.signalTurn - 1;
  const c = g.city(0, bright(g.s, 6), { pop: 3, buildings: ['massdriver', 'stones'], energy: RULES.arkEnergy - 1 });
  const d = g.city(0, idx(colOf(c.tile), 22), { energy: 15 });
  g.city(1, idx(3, 3));
  assert.equal(act(g.s, 0, { t: 'launch', city: c.id }).ok, false);
  g.s.civs[0]!.arkBuilt = true;
  assert.equal(act(g.s, 0, { t: 'launch', city: c.id }).ok, false);
  c.energy = RULES.arkEnergy;
  // 收到蓝星的信号之前，没有人肯上船
  assert.equal(act(g.s, 0, { t: 'launch', city: c.id }).ok, false);
  g.s.turn = RULES.signalTurn;
  touch(g.s);
  assert.ok(act(g.s, 0, { t: 'launch', city: c.id }).ok);
  assert.deepEqual([c.energy, d.energy], [0, 0]);
  g.tick(RULES.arkFlight);
  assert.deepEqual([g.s.winner?.civ, g.s.winner?.kind], [0, 'ark']);
});

test('胜利：光环守满回合即日不落；断开不清零，一回合退一步', () => {
  const { s, links } = belt(EQ, 6, true);
  const run = (n: number): void => {
    for (let i = 0; i < n; i++) {
      for (const c of s.cities) c.energy = 200;
      endTurnIdle(s);
    }
  };
  const me = s.civs[0]!;
  run(4);
  assert.deepEqual([me.ringOn, me.ringHeld], [true, 3]);
  links[0]!.cutTile = links[0]!.path[2]!;
  links[0]!.cutUntil = s.turn + 2;
  touch(s);
  run(1);
  assert.deepEqual([me.ringOn, me.ringHeld], [false, 2]);
  // 接好的那一回合重新闭合，之后接着原来的数往上走
  run(holdOf(me) - 2);
  assert.equal(over(s), '');
  run(1);
  assert.equal(over(s), '0/ring');
});
function endTurnIdle(s: GameState): void {
  // 清掉邻居，免得宣战的电脑来搅局
  for (const c of s.civs) if (c.id) c.alive = false;
  s.civs[1]!.alive = true;
  if (!s.cities.some((c) => c.civ === 1)) {
    const g = s.cities[0]!;
    s.cities.push({ ...structuredClone(g), id: s.nextId++, civ: 1, capitalOf: 1, tile: idx(3, 1), name: 'x', worked: [] });
    s.owner[idx(3, 1)] = s.cities[s.cities.length - 1]!.id;
    touch(s);
  }
  s.units = s.units.filter((u) => u.civ === 0);
  touch(s);
  idle(s);
}
import { endTurn as advance } from '../src/engine/turn.ts';
const idle = (s: GameState): void => void advance(s, () => {});

test('战斗：黑暗削弱进攻，夜战单位除外；冬眠的城更好打', () => {
  const g = lab();
  const a = g.unit(0, bright(g.s, 6), 'ironguard');
  const b = g.unit(0, dark(g.s, 6), 'ironguard');
  assert.ok(Math.abs(attackPower(g.s, b, false) / attackPower(g.s, a, false) - RULES.darkPenalty) < 1e-9);
  const w = g.unit(0, dark(g.s, 8), 'flywheelcar');
  assert.equal(attackPower(g.s, w, false), UNIT.flywheelcar.str);
  const c = g.city(1, dark(g.s, 10), { pop: 5 });
  const awake = cityPower(g.s, c);
  c.awake = false;
  assert.ok(cityPower(g.s, c) < awake * 0.6);
});

test('战斗：预估战果与实际结果相符，防守工事有用', () => {
  const g = lab();
  const t = bright(g.s, 6);
  g.s.relations[0]![1]!.war = g.s.relations[1]![0]!.war = true;
  const a = g.unit(0, t, 'ironguard');
  const d = g.unit(1, t + 1, 'slinger');
  const base = defendPower(g.s, d);
  d.dug = 3;
  assert.ok(defendPower(g.s, d) > base);
  const o = odds(g.s, a, t + 1)!;
  const r = act(g.s, 0, { t: 'attack', unit: a.id, to: t + 1 });
  assert.ok(r.ok);
  assert.ok(Math.abs(100 - d.hp - o.deal) <= Math.ceil(o.deal * 0.21) || d.hp <= 0);
  assert.ok(a.hp <= 100 && a.mp === 0);
});

test('单位：体光在黑暗里递减，归零冻僵；冻不死人，回到阳光下充满', () => {
  const g = lab({ techs: 'none' });
  const u = g.unit(1, tileWhere(g.s, (t) => !isLit(g.s, t) && turnsToFlip(g.s, t) >= 9 && !isNearSide(t)), 'slinger');
  g.city(1, idx(2, 3));
  const max = maxCharge(g.s, u);
  assert.equal(frostIn(g.s, u), max);
  g.tick(max);
  assert.equal(u.charge, 0);
  const hp = u.hp;
  g.tick();
  assert.ok(u.hp < hp);
  assert.equal(act(g.s, 1, { t: 'attack', unit: u.id, to: u.tile + 1 }).ok, false);
  u.hp = RULES.frostFloor + 1;
  while (!isLit(g.s, u.tile, g.s.turn + 1)) g.tick();
  assert.equal(u.hp, RULES.frostFloor);
  g.tick();
  assert.equal(u.charge, max);
});

test('移动：只走到能停下的格子，不叠放同类，不穿别人领土', () => {
  const g = lab();
  const t = bright(g.s, 6);
  const a = g.unit(0, t, 'scout');
  g.unit(0, t + 1, 'slinger');
  const r = reachable(g.s, a);
  assert.ok(!r.has(t + 1) && r.has(t + 2));
  // 说得出是谁占着；拓荒队和军队能站在一起
  assert.equal(blocker(g.s, a, t + 1)?.type, 'slinger');
  assert.equal(blocker(g.s, a, t + 2), undefined);
  assert.equal(blocker(g.s, g.unit(0, t + 3, 'settler'), t + 1), undefined);
  // 迷雾里藏着的人不说出来
  const foe = g.unit(1, t + 4, 'slinger');
  const dark = new Uint8Array(N);
  assert.equal(blocker(g.s, a, t + 4)?.id, foe.id);
  assert.equal(blocker(g.s, a, t + 4, dark), undefined);
  g.s.units.splice(-2);
  touch(g.s);
  g.city(1, t + 5, { pop: 3 });
  for (const x of within(t + 5, 1)) assert.ok(!reachable(g.s, a).has(x));
  assert.equal(check(g.s, 0, { t: 'move', unit: a.id, to: t }), '已经在这里');
  const m = explorePaths(g.s, a);
  assert.ok([...m.values()].every((x) => x.turns >= 0 && x.left >= 0));
  assert.ok(act(g.s, 0, { t: 'move', unit: a.id, to: t + 2 }).ok);
  assert.equal(unitsAt(g.s, t + 2).length, 1);
});

test('建城：间距、永夜坑与他人领土', () => {
  const g = lab({ terrain: (i) => (i === idx(30, EQ) ? 'p' : 'm') });
  g.city(0, idx(20, EQ));
  const u = g.unit(0, idx(20 + RULES.cityGap - 1, EQ), 'settler');
  assert.equal(act(g.s, 0, { t: 'found', unit: u.id }).ok, false);
  u.tile = idx(30, EQ);
  touch(g.s);
  assert.equal(act(g.s, 0, { t: 'found', unit: u.id }).ok, false);
  u.tile = idx(20 + RULES.cityGap, EQ);
  touch(g.s);
  assert.equal(act(g.s, 0, { t: 'found', unit: u.id }).ok, true);
  assert.equal(g.s.cities.length, 2);
  assert.ok(dist(g.s.cities[0]!.tile, g.s.cities[1]!.tile) >= RULES.cityGap);
});

test('增长：水攒够才添丁，门槛逐级提高', () => {
  for (let p = 1; p < 15; p++) assert.ok(growthNeed(p + 1) > growthNeed(p));
});

test('外交：停战后有冷却，不能立刻再开战', () => {
  const g = lab({ human: true });
  g.city(0, idx(10, EQ));
  g.city(1, idx(34, EQ));
  g.s.turn = 40;
  assert.ok(act(g.s, 0, { t: 'war', civ: 1 }).ok);
  g.s.turn = 60;
  g.s.civs[1]!.attitude[0] = 0;
  assert.ok(act(g.s, 0, { t: 'peace', civ: 1 }).ok, String(check(g.s, 0, { t: 'peace', civ: 1 })));
  assert.equal(act(g.s, 0, { t: 'war', civ: 1 }).ok, false);
  g.s.turn += RULES.peaceCooldown;
  assert.ok(act(g.s, 0, { t: 'war', civ: 1 }).ok);
});

test('大静默：正面没有一座亮着的城，不论是谁家的，且与还在的每一家都有盟约', () => {
  const g = lab();
  const near = tileWhere(g.s, (t) => isNearSide(t));
  const far = tileWhere(g.s, (t) => !isNearSide(t) && dist(t, near) > 6);
  const c = g.city(0, near, { concealed: true });
  const d = g.city(1, near + 5);
  g.city(2, far);
  g.city(3, far + 5);
  for (const i of [1, 2, 3]) g.s.relations[0]![i]!.covenant = g.s.relations[i]![0]!.covenant = true;
  assert.deepEqual(showing(g.s, 1), [d]);
  assert.equal(silent(g.s, 0), false);
  // 睡着的、伪装过的、背面的，来客都看不见
  d.awake = false;
  assert.equal(silent(g.s, 0), true);
  c.concealed = false;
  assert.equal(silent(g.s, 0), false);
  c.concealed = true;
  g.s.relations[0]![3]!.covenant = g.s.relations[3]![0]!.covenant = false;
  assert.equal(silent(g.s, 0), false);
});

test('着陆：最后一回合登月舱落在静海，此前从不出现', () => {
  const g = lab();
  g.s.turn = RULES.lastTurn - 2;
  touch(g.s);
  g.city(0, idx(3, 12), { pop: 4 });
  g.city(1, idx(20, 12), { pop: 2 });
  const guests = (fx: Fx[]): number[] => fx.flatMap((f) => (f.k === 'lander' ? [f.tile] : []));
  assert.deepEqual(guests(g.tick()), []);
  assert.equal(g.s.winner, null);
  assert.deepEqual(guests(g.tick()), [tileAtLatLon(RULES.landing.lat, RULES.landing.lon)]);
  assert.deepEqual(g.s.winner, { civ: 0, kind: 'score', turn: RULES.lastTurn });
});

test('存档：序列化往返后继续下，结果逐字节相同', () => {
  const s = newGame({ tribe: 'proc', difficulty: 1, seed: 77 });
  for (let i = 0; i < 25; i++) endTurn(s);
  const copy = JSON.parse(JSON.stringify(s)) as GameState;
  for (let i = 0; i < 20; i++) {
    endTurn(s);
    endTurn(copy);
  }
  assert.equal(JSON.stringify(copy), JSON.stringify(s));
});

test('同一颗种子，同一局棋', () => {
  const run = (): string => {
    const s = newGame({ tribe: null, difficulty: 1, seed: 31 });
    for (let i = 0; i < 40; i++) endTurn(s);
    return JSON.stringify(s);
  };
  assert.equal(run(), run());
});

test('内容表自洽：建筑与单位的科技、资源都存在，数值为正', () => {
  for (const b of Object.values(BUILDING)) assert.ok(TECH[b.tech] && b.cost > 0);
  for (const u of Object.values(UNIT)) assert.ok(!u.tech || TECH[u.tech]);
  assert.ok(H === 30 && Number.isFinite(subLon(1)));
});
