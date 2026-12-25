/** 争胜的规则：谁领先谁被盯上、光路怎么剪怎么接、围城、赠光、大静默前的打点，以及审查时逮到过的老毛病。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { W, colOf, dist, idx, latOf } from '../src/geo.ts';
import { RULES, UNIT } from '../src/content.ts';
import type { BuildItem, City, GameState, Link } from '../src/types.ts';
import { think } from '../src/ai/brain.ts';
import { WILD } from '../src/types.ts';
import {
  act, attackPower, bare, besieged, buildOptions, capOf, capitalOf, causes, check, complement, covenant, covenantLight, dozers, drains, explorePaths, forecastDay, foundCity, gridsOf, grudge, isLit, isNearSide,
  itemCost, linked, linksUnder, loyalTo, menace, odds, ownerCiv, pathTo, plan, planLink, reachable, refusesCovenant, refusesPeace, ringStatus, runOrders, rushCost, sciAhead, showing, techCost, touch, turnsToFlip, turnsToSum, underFire,
  upkeepOf, visibleTo, whyNotBuild,
} from '../src/engine/index.ts';
import { captureCity, kill, resolveAttack } from '../src/engine/combat.ts';
import { endTurn } from '../src/engine/turn.ts';
import { lab, type Lab } from './lab.ts';

const EQ = 15;
const where = (f: (t: number) => boolean, row = EQ): number => {
  for (let c = 0; c < W; c++) if (f(idx(c, row))) return idx(c, row);
  throw new Error('No tile matches');
};
const bright = (s: GameState, n = 6): number => where((t) => isLit(s, t) && turnsToFlip(s, t) === n);
const dark = (s: GameState, n = 6): number => where((t) => !isLit(s, t) && turnsToFlip(s, t) === n);
const pact = (s: GameState, a: number, b: number, on = true): void => {
  s.relations[a]![b]!.covenant = s.relations[b]![a]!.covenant = on;
  touch(s);
};
const fight = (s: GameState, a: number, b: number): void => {
  for (const r of [s.relations[a]![b]!, s.relations[b]![a]!]) Object.assign(r, { war: true, covenant: false });
  touch(s);
};
/** 在两座城之间架一条光路 */
const wire = (g: Lab, a: City, b: City): Link => {
  const l: Link = { id: g.s.nextId++, civ: a.civ, a: a.id, b: b.id, path: planLink(g.s, g.s.civs[a.civ]!, a, b, 99)!, cutTile: -1, cutUntil: 0 };
  g.s.links.push(l);
  touch(g.s);
  return l;
};
/** 沿一行架起一圈八座城；close 为假则留一个缺口 */
const belt = (g: Lab, row: number, close: boolean): City[] => {
  const cs = Array.from({ length: 8 }, (_, i) => g.city(0, idx(i * 6, row), { pop: 1, energy: 20 }));
  cs.forEach((c, i) => (close || i < 7) && wire(g, c, cs[(i + 1) % 8]!));
  return cs;
};
const make = (id: string, k: 'building' | 'project' | 'unit' = 'building'): BuildItem => ({ k, id }) as BuildItem;

// ───────── 领先者的代价 ─────────

test('警报：光网绕过大半圈，盟友毁约、旁人宣战，只有架着光路、交情最深的那家留下', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const ring = belt(g, EQ, false);
  const friend = g.city(1, idx(3, 8));
  g.city(2, idx(20, 6));
  g.city(3, idx(34, 6));
  pact(s, 0, 1);
  pact(s, 0, 2);
  wire(g, ring[0]!, friend);
  assert.ok(ringStatus(s, 0).coverage >= RULES.alarm.coverage && !ringStatus(s, 0).closed);
  assert.equal(loyalTo(s, 0), 1);
  g.tick(1);
  assert.equal(s.civs[0]!.alarm, 0);
  assert.ok(s.log.some((l) => l.text.includes('坐不住')));
  g.tick(RULES.alarm.grace - 1);
  assert.ok(covenant(s, 0, 2), 'The covenant broke before the grace period ended');
  g.tick(24);
  assert.deepEqual([covenant(s, 0, 1), covenant(s, 0, 2)], [true, false]);
  assert.equal(s.relations[0]![3]!.war, true);
  // 眼看要赢的人，停战期也保不住他
  assert.equal(s.relations[0]![2]!.war, true);
  // 光网散了，警报慢慢解除
  s.links = [];
  touch(s);
  const at = s.civs[0]!.alarm;
  g.tick(2);
  assert.equal(s.civs[0]!.alarm, at - 2);
});

test('警报：光网塌了，不管先前领先多久，过几回合就没人再提', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  belt(g, EQ, false);
  g.city(1, idx(20, 6));
  g.tick(30);
  assert.equal(s.civs[0]!.alarm, RULES.alarm.grace);
  s.links = [];
  touch(s);
  assert.equal(menace(s, s.civs[0]!), null);
  g.tick(RULES.alarm.grace + 1);
  assert.equal(s.civs[0]!.alarm, -1);
  // 从前的存档没有封顶，记到二十几的也一样
  s.civs[0]!.alarm = 24;
  g.tick(1);
  assert.equal(s.civs[0]!.alarm, RULES.alarm.grace - 1);
});

test('警报：威胁过去了，回绝的话不再说我们离赢只差一步，报的是几回合后消气', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(10, EQ));
  g.city(1, idx(34, EQ));
  g.city(2, idx(20, 6));
  s.relations[0]![2]!.war = s.relations[2]![0]!.war = true;
  s.civs[0]!.alarm = 2;
  const said = (): (string | null)[] => [refusesCovenant(s, 1, 0), refusesPeace(s, 2, 0)];
  assert.ok(said().every((x) => x?.includes('再过 3 回合')), said().join());
  g.tick(3);
  assert.equal(s.civs[0]!.alarm, -1);
  assert.ok(said().every((x) => !x?.includes('消气')), said().join());
  s.civs[0]!.arkBuilt = true;
  s.civs[0]!.alarm = 2;
  assert.ok(said().every((x) => x?.includes('只差一步')), said().join());
});

test('警报：沾盟友的光不算数，自己架的够三成才有人坐不住', () => {
  // 八段光路里 mine 段是自己架的，缺一段不合拢
  const shared = (mine: number): GameState => {
    const g = lab();
    const cs = Array.from({ length: 8 }, (_, i) => g.city(i < mine ? 0 : 1, idx(i * 6, EQ), { pop: 1 }));
    pact(g.s, 0, 1);
    cs.forEach((c, i) => i < 7 && wire(g, c, cs[i + 1]!));
    return g.s;
  };
  for (const [mine, want] of [[2, null], [3, 'ring']] as const) {
    const s = shared(mine);
    assert.ok(ringStatus(s, 0).coverage >= RULES.alarm.coverage);
    assert.equal(menace(s, s.civs[0]!), want, `own ${ringStatus(s, 0).own}`);
    assert.equal(menace(s, s.civs[1]!), 'ring');
  }
});

test('光环：绕着两极转一圈不算数', () => {
  const g = lab();
  const row = Array.from({ length: 30 }, (_, r) => r).find((r) => Math.abs(latOf(idx(0, r))) > RULES.ringLat)!;
  belt(g, row, true);
  assert.deepEqual([ringStatus(g.s, 0).closed, ringStatus(g.s, 0).coverage], [false, 0]);
});

test('征服：占住三座首都要守满几回合，中途丢一座就重来', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(2, 12));
  g.city(0, idx(12, 12), { capitalOf: 1 });
  const last = g.city(0, idx(22, 12), { capitalOf: 2 });
  g.city(1, idx(34, 12), { capitalOf: -1 });
  g.city(2, idx(40, 20), { capitalOf: -1 });
  g.city(3, idx(28, 20));
  g.tick(3);
  assert.equal(s.civs[0]!.capsHeld, 2);
  last.civ = 3;
  touch(s);
  g.tick(1);
  assert.equal(s.civs[0]!.capsHeld, -1);
  last.civ = 0;
  touch(s);
  g.tick(RULES.capitals.hold);
  assert.ok(!s.winner);
  g.tick(1);
  assert.deepEqual(s.winner, { civ: 0, kind: 'conquest', turn: s.turn });
});

test('奔蓝舟在途：举国熄灯，投射器那座城一失守，船就回不去了', () => {
  const g = lab();
  const { s } = g;
  s.turn = RULES.signalTurn;
  const a = g.city(0, bright(s, 8), { pop: 3, buildings: ['massdriver'], energy: RULES.arkEnergy });
  const b = g.city(0, a.tile + 5, { pop: 3 });
  s.civs[0]!.arkBuilt = true;
  assert.ok(act(s, 0, { t: 'launch', city: a.id }).ok);
  g.tick(1);
  assert.deepEqual([isLit(s, b.tile), a.awake, b.awake], [true, false, false]);
  fight(s, 0, 1);
  const u = g.unit(1, a.tile - 1, 'titanguard');
  a.hp = 1;
  resolveAttack(s, u, a.tile, []);
  assert.equal(a.civ, 1);
  assert.deepEqual([s.civs[0]!.arkArrives, s.civs[0]!.arkBuilt], [-1, false]);
  g.tick(1);
  assert.equal(b.awake, true);
});

// ───────── 剪线与接线 ─────────

/** 两座城之间一条长长的光路，剪线手站在当中 */
const wired = (): { g: Lab; link: Link; mid: number; a: City } => {
  const g = lab({ human: true });
  g.s.turn = 40;
  touch(g.s);
  g.city(0, idx(2, 4));
  const a = g.city(1, idx(10, EQ), { energy: 20 });
  const link = wire(g, a, g.city(1, idx(20, EQ), { energy: 20 }));
  fight(g.s, 0, 1);
  return { g, link, mid: link.path[5]!, a };
};

test('剪线：要占满一整回合，人被赶走就白忙', () => {
  const { g, link, mid } = wired();
  const u = g.unit(0, mid, 'slinger');
  assert.ok(act(g.s, 0, { t: 'cut', unit: u.id }).ok);
  assert.equal(link.cutTile, -1);
  assert.ok(g.s.log.some((l) => l.civ === 1 && l.text.includes(`第 ${g.s.turn} 回合结束时就断`)));
  g.tick(1);
  assert.equal(link.cutTile, mid);
  link.cutTile = -1;
  touch(g.s);
  g.tick(1);
  assert.ok(act(g.s, 0, { t: 'cut', unit: u.id }).ok);
  kill(g.s, u, []);
  g.tick(1);
  assert.equal(link.cutTile, -1);
});

test('剪线：斥候剪不了；醒着的城看得住两格之内，睡着了就看不住', () => {
  const { g, link, mid, a } = wired();
  const scout = g.unit(0, mid, 'scout');
  assert.ok(check(g.s, 0, { t: 'cut', unit: scout.id }));
  kill(g.s, scout, []);
  const near = link.path.find((t) => dist(t, a.tile) === 2)!;
  const u = g.unit(0, near, 'slinger');
  assert.ok(check(g.s, 0, { t: 'cut', unit: u.id })!.includes('眼皮底下'));
  a.awake = false;
  assert.equal(check(g.s, 0, { t: 'cut', unit: u.id }), null);
});

test('接线：自己人走上断口立刻接好；没人管就等几回合，敌人占着则一直断', () => {
  const { g, link, mid } = wired();
  const cut = (): void => {
    link.cutTile = mid;
    link.cutUntil = g.s.turn + RULES.linkRepair;
    touch(g.s);
  };
  cut();
  const u = g.unit(1, mid + 1, 'slinger');
  assert.ok(act(g.s, 1, { t: 'move', unit: u.id, to: mid }).ok);
  assert.equal(link.cutTile, -1);
  kill(g.s, u, []);
  cut();
  g.tick(RULES.linkRepair - 1);
  assert.equal(link.cutTile, mid);
  g.tick(1);
  assert.equal(link.cutTile, -1);
  cut();
  g.unit(0, mid, 'slinger');
  g.tick(RULES.linkRepair + 3);
  assert.equal(link.cutTile, mid);
});

test('剪线：一头的城丢了，这条光路就作废，谁也不会再去剪它', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const [a, b] = [g.city(0, idx(10, EQ)), g.city(0, idx(16, EQ))];
  const link = wire(g, a, b);
  fight(s, 0, 1);
  const u = g.unit(1, idx(13, EQ), 'slinger');
  assert.deepEqual(linksUnder(s, u), [link]);
  captureCity(s, b, 1, []);
  assert.deepEqual(linksUnder(s, u), []);
  assert.ok(check(s, 1, { t: 'cut', unit: u.id })!.includes('没有敌人的光路'));
});

test('剪线：谁在我们的光路上动手，隔着迷雾也看得见；停手就看不见了', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const at = where((t) => !isNearSide(t) && colOf(t) < W - 12);
  const link = wire(g, g.city(0, at), g.city(0, at + 10));
  const mid = link.path[5]!;
  fight(s, 0, 1);
  const u = g.unit(1, mid, 'slinger');
  for (const c of s.cities) c.awake = false;
  touch(s);
  assert.equal(visibleTo(s, 0)[mid], 0);
  assert.ok(act(s, 1, { t: 'cut', unit: u.id }).ok);
  assert.equal(visibleTo(s, 0)[mid], 1);
  u.order = 'none';
  touch(s);
  assert.equal(visibleTo(s, 0)[mid], 0);
});

test('易手的光路作废，不碍着新主人重架', () => {
  const g = lab();
  const a = g.city(0, idx(10, EQ), { stock: 999 });
  const b = g.city(1, idx(16, EQ));
  g.s.links.push({ id: g.s.nextId++, civ: 1, a: b.id, b: a.id, path: planLink(g.s, g.s.civs[1]!, b, a, 99) ?? [], cutTile: -1, cutUntil: 0 });
  touch(g.s);
  assert.equal(linked(g.s, a.id, b.id), undefined);
  pact(g.s, 0, 1);
  g.s.links[0]!.a = a.id; // 架设者一头已经丢了
  g.s.links[0]!.b = b.id;
  touch(g.s);
  assert.equal(whyNotBuild(g.s, a, { k: 'link', to: b.id }), null);
  a.item = { k: 'link', to: b.id };
  g.tick(1);
  assert.deepEqual(g.s.links.map((l) => [l.civ, l.a, l.b]), [[0, a.id, b.id]]);
});

// ───────── 战争与盟约 ─────────

test('头一个月日谁也不许动手', () => {
  const g = lab({ human: true });
  g.city(0, idx(10, EQ));
  g.city(1, idx(34, EQ));
  g.s.turn = RULES.truce;
  assert.ok(check(g.s, 0, { t: 'war', civ: 1 }));
  g.s.turn++;
  assert.equal(check(g.s, 0, { t: 'war', civ: 1 }), null);
});

test('围城：两支敌军压到城外两格，盟友的光就送不进来；斥候不算数', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const cap = g.city(0, dark(s, 8), { pop: 4, energy: 0, capitalOf: 0 });
  g.city(1, bright(s, 6), { capitalOf: 1 });
  pact(s, 0, 1);
  fight(s, 0, 2);
  const light = (): number => covenantLight(s, 0, [cap], s.turn + 1);
  assert.equal(light(), upkeepOf(s, cap, s.turn + 1));
  g.unit(2, cap.tile + 2, 'slinger');
  g.unit(2, cap.tile - 2, 'scout');
  assert.equal(besieged(s, cap), false);
  g.unit(2, cap.tile + 1, 'slinger');
  assert.equal(besieged(s, cap), true);
  assert.equal(light(), 0);
  assert.equal(plan(s, 0, s.turn + 1).grids[0]!.cities[0]!.awake, false);
});

test('赠光：同一家隔几回合才肯再收', () => {
  const g = lab({ human: true });
  g.s.turn = 40;
  const c = g.city(0, idx(10, EQ), { energy: 200 });
  g.city(1, idx(34, EQ));
  assert.ok(act(g.s, 0, { t: 'gift', civ: 1 }).ok);
  assert.equal(c.energy, 170);
  assert.ok(check(g.s, 0, { t: 'gift', civ: 1 })!.includes('刚送过'));
  g.s.turn += RULES.giftCooldown;
  assert.equal(check(g.s, 0, { t: 'gift', civ: 1 }), null);
});

test('打点：收到信号之后，出光请盟友把正面亮着的城都蒙上', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = RULES.signalTurn - 1;
  const c = g.city(0, idx(2, 4), { energy: 100 });
  const near = where((t) => isNearSide(t));
  const list = [g.city(1, near), g.city(1, near + 6)];
  g.city(1, where((t) => !isNearSide(t), 22));
  assert.ok(check(s, 0, { t: 'hush', civ: 1 })!.includes('盟约'));
  pact(s, 0, 1);
  assert.ok(check(s, 0, { t: 'hush', civ: 1 })!.includes('信号'));
  s.turn++;
  assert.deepEqual(showing(s, 1), list);
  assert.ok(act(s, 0, { t: 'hush', civ: 1 }).ok);
  assert.equal(c.energy, 100 - 2 * RULES.hushCost);
  assert.deepEqual(showing(s, 1), []);
  // 既然都蒙上了，再落在正面的城也照办；落在背面的用不着
  assert.equal(foundCity(s, 1, near + 12, []).concealed, true);
  assert.equal(foundCity(s, 1, where((t) => !isNearSide(t), 8), []).concealed, false);
});

test('打点：睡着的城天一亮就看得见，得一并蒙上，账也一并算', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = RULES.signalTurn;
  g.city(0, idx(2, 4), { energy: 3 * RULES.hushCost - 1 });
  const near = where((t) => isNearSide(t));
  const list = [0, 6, 12].map((d) => g.city(1, near + d));
  list[2]!.awake = false;
  pact(s, 0, 1);
  assert.deepEqual([showing(s, 1).length, bare(s, 1).length], [2, 3]);
  assert.ok(check(s, 0, { t: 'hush', civ: 1 })!.includes(`要送去 ${3 * RULES.hushCost} 光`));
  s.cities[0]!.energy++;
  assert.ok(act(s, 0, { t: 'hush', civ: 1 }).ok);
  assert.ok(list.every((c) => c.concealed));
});

test('丢城：失主听见的是坏消息，写明归了谁、首都挪到哪里；旁人听见的是大事', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  const [a, b, c] = [g.city(0, idx(10, EQ)), g.city(0, idx(16, EQ)), g.city(0, idx(22, EQ))];
  g.city(1, idx(30, 6));
  wire(g, a, b);
  fight(s, 0, 1);
  const heard = (): [number, string, string][] => s.log.splice(0).map((l) => [l.civ, l.tone, l.text]);
  heard();
  captureCity(s, c, 1, []);
  assert.deepEqual(heard(), [[0, 'bad', `「${c.name}」丢了，被穴居部占去`]]);
  captureCity(s, a, 1, []);
  assert.equal(capitalOf(s, 0), b);
  assert.deepEqual(heard(), [[0, 'bad', `首都「${a.name}」陷落，归了穴居部。首都挪到「${b.name}」`]]);
  // 夺回来，光路自己接上
  assert.equal(s.links.length, 1);
  captureCity(s, a, 0, []);
  assert.deepEqual(heard(), [[-1, 'big', `我们攻占了穴居部的「${a.name}」`]]);
  captureCity(s, b, 1, []);
  assert.deepEqual(heard(), [[0, 'bad', `「${b.name}」丢了，被穴居部占去。夺回来，光路会自己接上`]]);
});

test('丢城：顶替的首都再丢，也说清楚首都又挪到了哪里', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  const [a, b, c] = [g.city(0, idx(10, EQ)), g.city(0, idx(16, EQ)), g.city(0, idx(22, EQ))];
  g.city(1, idx(30, 6));
  fight(s, 0, 1);
  captureCity(s, a, 1, []);
  assert.equal(capitalOf(s, 0), b);
  s.log.splice(0);
  captureCity(s, b, 1, []);
  assert.equal(capitalOf(s, 0), c);
  assert.deepEqual(s.log.map((l) => l.text), [`首都「${b.name}」陷落，归了穴居部。首都挪到「${c.name}」`]);
});

test('剪线：一刀剪断几条重叠的，主人、剪的人、接的人都只听一句', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  // 三条光路共用一头，中段叠在一起
  const a = g.city(1, idx(10, EQ));
  const links = [12, EQ, 18].map((row) => wire(g, a, g.city(1, idx(22, row))));
  const mid = links[1]!.path[5]!;
  for (const l of links) l.path = [...new Set([...links[1]!.path.slice(0, 8), ...l.path])];
  fight(s, 0, 1);
  const u = g.unit(0, mid, 'slinger');
  const heard = (civ: number): string[] => s.log.filter((l) => l.civ === civ).map((l) => l.text);
  s.log.splice(0);
  assert.ok(act(s, 0, { t: 'cut', unit: u.id }).ok);
  assert.deepEqual(heard(1), [`逐日部的掷石手在剪我们的 3 条光路，第 40 回合结束时就断，快派人去赶`]);
  s.log.splice(0);
  g.tick(1);
  assert.ok(links.every((l) => l.cutTile === mid));
  assert.deepEqual(heard(0).filter((x) => x.includes('光路')), ['掷石手剪断了穴居部的 3 条光路']);
  assert.equal(heard(1).filter((x) => x.includes('被剪断了')).length, 1);
  kill(s, u, []);
  s.log.splice(0);
  g.unit(1, mid, 'titanguard');
  g.tick(1);
  assert.ok(links.every((l) => l.cutTile === -1));
  assert.deepEqual(heard(1).filter((x) => x.includes('接好')), ['钛甲卫接好了我们的 3 条光路']);
});

test('洗劫：无帆者在盟友城里剪断的是我们的光路，我们也听得见；作废的光路不去剪', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  const a = g.city(0, idx(10, EQ));
  const b = g.city(1, idx(20, EQ), { pop: 3 });
  pact(s, 0, 1);
  const l = wire(g, a, b);
  const raid = (): string[] => {
    s.log.splice(0);
    b.hp = 1;
    resolveAttack(s, g.unit(WILD, b.tile + 1, 'nightwalker'), b.tile, []);
    return s.log.filter((x) => x.civ === 0).map((x) => x.text);
  };
  assert.deepEqual(raid(), [`无帆者洗劫了「${b.name}」，剪断了「${a.name}」到「${b.name}」的光路。派队伍走到断口上立刻接好`]);
  assert.ok(l.path.includes(l.cutTile));
  // 毁了约，这条路就作废了
  l.cutTile = -1;
  pact(s, 0, 1, false);
  assert.deepEqual(raid(), []);
  assert.equal(l.cutTile, -1);
});

test('洗劫：城里一点光都没存，就不说偷走 0 光', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  const c = g.city(0, idx(10, EQ), { pop: 2, energy: 0, hp: 1 });
  s.log.splice(0);
  resolveAttack(s, g.unit(WILD, c.tile + 1, 'nightwalker'), c.tile, []);
  assert.deepEqual(s.log.filter((x) => x.civ === 0).map((x) => x.text), [`无帆者洗劫了「${c.name}」，没翻到光，拐走 1 人`]);
});

test('宣战：说得出由头，挨得太近、眼看要赢各有各的说法', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(10, EQ));
  g.city(1, idx(14, EQ));
  g.city(2, idx(34, EQ));
  assert.ok(causes(s, 1, 0).some((c) => c.n === -18 && c.text === '两家的城只隔 4 格'));
  assert.equal(grudge(s, 1, 0), '两家的城只隔 4 格，他们嫌挤');
  assert.ok(!causes(s, 2, 0).some((c) => c.text.includes('只隔')));
  s.civs[0]!.alarm = 0;
  s.civs[0]!.arkBuilt = true;
  assert.equal(grudge(s, 1, 0), '不能眼看着谁先到了蓝星');
  // 光有旧警报、眼下并无威胁的，不算
  s.civs[0]!.arkBuilt = false;
  assert.equal(grudge(s, 1, 0), '两家的城只隔 4 格，他们嫌挤');
});

test('宣战：昼夜互补的不会说成同昼同夜；一条不痛快的都没有，就说旧账', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const at = idx(4, EQ);
  g.city(2, at);
  // 守峰部天性平和；离得远、互补五成，没有一条是负的
  g.city(0, at + 12);
  assert.ok(complement(s, 2, 0) >= 0.4 && complement(s, 2, 0) < 0.6);
  assert.ok(causes(s, 2, 0).every((c) => c.n >= 0), JSON.stringify(causes(s, 2, 0)));
  s.civs[2]!.attitude[0] = -20;
  assert.equal(grudge(s, 2, 0), '他们还记着旧账');
  s.civs[2]!.attitude[0] = 5;
  assert.equal(grudge(s, 2, 0), '他们觉得这一仗打得赢');
});

test('打倒无帆者，夺回的光送到最近的城', () => {
  const g = lab();
  const c = g.city(0, idx(10, EQ), { energy: 0 });
  const u = g.unit(0, idx(14, EQ), 'titanguard');
  const w = g.unit(WILD, idx(15, EQ), 'nightwalker');
  w.hp = 1;
  resolveAttack(g.s, u, w.tile, []);
  assert.equal(c.energy, Math.min(capOf(g.s, c), RULES.spoils));
  // 差多少补多少，满了就照实说
  for (const [room, said] of [[3, '抖落 3 光，送回了'], [0, '已经存满了']] as const) {
    c.energy = capOf(g.s, c) - room;
    const x = g.unit(WILD, u.tile + 1, 'nightwalker');
    x.hp = 1;
    u.hp = 100;
    resolveAttack(g.s, u, x.tile, []);
    assert.equal(c.energy, capOf(g.s, c));
    assert.ok(g.s.log.at(-1)!.text.includes(said), g.s.log.at(-1)!.text);
  }
});

test('夜袭团：黑暗里人人都添战力，飞轮车也不例外', () => {
  const g = lab();
  const u = g.unit(0, dark(g.s, 6), 'flywheelcar');
  const base = attackPower(g.s, u, false);
  g.s.civs[0]!.doctrines = ['nightraiders'];
  assert.ok(attackPower(g.s, u, false) > base);
});

test('体光：正面有地照，两回合掉一格；背面回回都掉', () => {
  const near = where((t) => isNearSide(t));
  const far = where((t) => !isNearSide(t));
  assert.deepEqual([1, 2, 3, 4].map((k) => drains(near, k)), [false, true, false, true]);
  assert.ok([1, 2, 3, 4].every((k) => drains(far, k)));
});

// ───────── 审查逮到过的 ─────────

test('亡国的不留下没法答复的提议，最后一支拓荒队没了就算亡国', () => {
  const g = lab({ human: true });
  const { s } = g;
  g.city(0, idx(10, EQ));
  const u = g.unit(1, idx(30, EQ), 'settler');
  const guard = g.unit(1, idx(31, EQ), 'slinger');
  const other = g.unit(3, idx(40, 4), 'slinger');
  s.offers.push({ from: 1, to: 0, kind: 'peace' });
  kill(s, u, []);
  assert.equal(s.civs[1]!.alive, false);
  assert.deepEqual(s.offers, []);
  // 名单上已经撤走的，再报一次阵亡也不能牵连旁人
  kill(s, guard, []);
  assert.deepEqual(s.units, [other]);
});

test('聚能与测天：预告里就有，料存进整张光网', () => {
  const g = lab({ techs: 'none' });
  const { s } = g;
  const a = g.city(1, bright(s, 8), { pop: 4, energy: 30, item: make('storelight', 'project') });
  a.water = -1e6;
  assert.equal(capOf(s, a), 30);
  g.tick(1);
  assert.equal(a.energy, 30, 'A full battery must not lose light');
  const b = g.city(1, a.tile - 5, { pop: 1, energy: 0, buildings: ['stones'] });
  b.water = -1e6;
  wire(g, a, b);
  const p = plan(s, 1, s.turn + 1).grids[0]!;
  assert.ok(p.fed > 0 && Math.abs(p.fed - p.cities.find((x) => x.city === a)!.out.prod) < 1e-6);
  const f = forecastDay(s, a);
  for (let k = 0; k < 6; k++) {
    g.tick(1);
    const grid = gridsOf(s, 1)[0]!;
    assert.ok(Math.abs(grid.reduce((n, c) => n + c.energy, 0) / grid.reduce((n, c) => n + capOf(s, c), 0) - f[k]!.fill) < 1e-6);
  }
  a.item = make('stargaze', 'project');
  const sci = plan(s, 1, s.turn + 1).sci;
  a.item = null;
  assert.ok(sci > plan(s, 1, s.turn + 1).sci);
});

test('丢了原首都，预报照样算上军费', () => {
  const g = lab({ techs: 'none' });
  const { s } = g;
  const c = g.city(2, bright(s, 8), { pop: 3, energy: 20, buildings: ['stones'], capitalOf: -1 });
  c.water = -1e6;
  for (let i = 0; i < 8; i++) g.unit(2, idx(i * 2, 3), 'slinger');
  const f = forecastDay(s, c, 12);
  for (const h of f) {
    g.tick(1);
    assert.ok(Math.abs(c.energy / capOf(s, c) - h.fill) < 1e-6);
  }
});

test('急造：料够了不收光也不削存料，造不成的不收光', () => {
  const g = lab();
  const { s } = g;
  const c = g.city(0, bright(s, 8), { pop: 3, energy: 20, item: make('stones'), stock: 60 });
  assert.equal(rushCost(s, c), 0);
  assert.ok(check(s, 0, { t: 'rush', city: c.id }));
  g.tick(1);
  assert.ok(c.buildings.includes('stones') && c.stock >= 60 - itemCost(s, c, make('stones')));
  c.item = make('w_greatgnomon');
  s.wonders.push({ id: 'w_greatgnomon', civ: 1 });
  c.energy = 999;
  assert.ok(check(s, 0, { t: 'rush', city: c.id })!.includes('造不成'));
});

test('没地方站的队伍等着位置，排在后面的项目一个不少', () => {
  const g = lab({ techs: 'none' });
  const { s } = g;
  const c = g.city(2, bright(s, 8), { pop: 3, item: make('slinger', 'unit'), stock: 900, queue: [make('stones'), make('scout', 'unit')] });
  g.unit(2, c.tile, 'slinger');
  for (const t of [c.tile, ...reachable(s, g.unit(2, c.tile, 'settler'))]) if (dist(t, c.tile) === 1) g.unit(2, t, 'slinger');
  g.tick(3);
  assert.deepEqual([c.item, ...c.queue].map((x) => (x as { id: string }).id), ['slinger', 'stones', 'scout']);
});

test('别处排队排到同一座奇观，不挤掉快造好的那座', () => {
  const g = lab();
  const { s } = g;
  const a = g.city(0, bright(s, 8), { pop: 3, item: make('w_greatgnomon'), stock: 999 });
  const b = g.city(0, a.tile - 6, { pop: 3, item: make('w_greatgnomon') });
  g.tick(1);
  assert.ok(a.buildings.includes('w_greatgnomon'));
  assert.equal(b.buildings.length, 0);
});

test('手动移动盖掉旧命令：探索的记得新目的地，待命的重新待命令', () => {
  const g = lab();
  const { s } = g;
  g.city(0, idx(2, 4));
  const u = g.unit(0, idx(20, EQ), 'scout');
  u.order = 'explore';
  assert.ok(act(s, 0, { t: 'move', unit: u.id, to: idx(34, EQ) }).ok);
  assert.deepEqual([u.order, u.goto], ['goto', idx(34, EQ)]);
  const v = g.unit(0, idx(10, 22), 'scout');
  v.order = 'sleep';
  assert.ok(act(s, 0, { t: 'move', unit: v.id, to: v.tile + 1 }).ok);
  assert.deepEqual([v.order, v.goto], ['none', -1]);
});

test('走不动了还能改主意：记下新去处，下一回合照新的走', () => {
  const g = lab({ human: true });
  const { s } = g;
  g.city(0, idx(2, 4));
  const u = g.unit(0, idx(20, EQ), 'settler');
  assert.ok(act(s, 0, { t: 'move', unit: u.id, to: idx(34, EQ) }).ok);
  u.mp = 0;
  assert.ok(check(s, 0, { t: 'move', unit: u.id, to: idx(12, EQ) }));
  assert.ok(act(s, 0, { t: 'order', unit: u.id, order: 'goto', to: idx(12, EQ) }).ok);
  assert.deepEqual([u.order, u.goto, u.mp], ['goto', idx(12, EQ), 0]);
  const from = dist(u.tile, idx(12, EQ));
  g.tick(1);
  runOrders(s, 0);
  assert.ok(dist(u.tile, idx(12, EQ)) < from);
  assert.ok(act(s, 0, { t: 'order', unit: u.id, order: 'none' }).ok);
  assert.deepEqual([u.order, u.goto], ['none', -1]);
});

test('盟约没了、人还在他家地界里：可以往外走，不许借道穿进第三家', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(30, 4));
  const [b, c] = [g.city(1, idx(10, EQ), { pop: 6 }), g.city(2, idx(14, EQ), { pop: 6 })];
  for (const x of [b, c]) for (let t = 0; t < s.owner.length; t++) if (dist(t, x.tile) <= 2 && s.owner[t]! < 0) s.owner[t] = x.id;
  touch(s);
  const u = g.unit(0, idx(11, EQ), 'scout');
  const got = [...explorePaths(s, u).keys()].map((t) => ownerCiv(s, t));
  assert.ok(got.includes(1) && got.includes(-1));
  assert.ok(!got.includes(2));
});

test('敌城的射程：只数每回合歇脚的那一格，睡着的城不开火，不打仗的也不开火', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(2, 4));
  const c = g.city(1, idx(20, EQ - 3));
  const u = g.unit(0, idx(10, EQ), 'settler');
  const to = idx(20, EQ);
  const hit = (): City | undefined => {
    const m = explorePaths(s, u);
    const path = pathTo(s, u, to)!;
    return underFire(s, u, path, path.map((t) => m.get(t)!.turns));
  };
  assert.equal(hit(), undefined);
  fight(s, 0, 1);
  assert.equal(hit(), c);
  // 看不见的城，当它醒着
  c.awake = false;
  touch(s);
  assert.equal(hit(), c);
  g.unit(0, idx(18, EQ - 2), 'scout');
  assert.equal(hit(), undefined);
});

test('城上的人：躲在自家城里的打不着，一出城就挨打；指路的警告也这么算', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const home = g.city(0, bright(s, 8));
  // 只隔三格：真空纪的城互相够得着
  const foe = g.city(1, home.tile + 3);
  fight(s, 0, 1);
  g.unit(0, home.tile, 'settler').hp = 20;
  g.unit(1, foe.tile, 'slinger');
  const shots = (): number[] => g.tick().flatMap((f) => (f.k === 'shot' && f.type === 'city' ? [f.to] : []));
  assert.deepEqual([home.awake, foe.awake], [true, true]);
  assert.deepEqual(shots(), []);
  const u = g.unit(0, home.tile - 2, 'titanguard');
  const warned = (to: number): City | undefined => {
    const m = explorePaths(s, u);
    const path = pathTo(s, u, to)!;
    return underFire(s, u, path, path.map((t) => m.get(t)!.turns));
  };
  assert.equal(warned(home.tile), undefined);
  assert.equal(warned(home.tile + 1), foe);
  u.tile = home.tile + 1;
  touch(s);
  assert.deepEqual(shots(), [u.tile]);
});

test('可达范围不泄露迷雾里藏着的人', () => {
  const g = lab();
  const { s } = g;
  const u = g.unit(0, dark(s, 8), 'flywheelcar');
  const spy = g.unit(1, u.tile + 4, 'slinger');
  assert.ok(dist(spy.tile, u.tile) > UNIT.flywheelcar.vision);
  assert.ok(reachable(s, u).has(spy.tile));
});

test('剪线：警报写明哪一回合结束时断；电脑、无帆者和玩家一样，都要占满一回合', () => {
  for (const foe of [1, WILD]) {
    const g = lab({ human: true });
    const { s } = g;
    s.turn = 40;
    const left = where((t) => colOf(t) < 37 && Array.from({ length: 11 }, (_, k) => t + k).every((x) => [40, 41, 42].every((n) => !isLit(s, x, n))), 12);
    const link = wire(g, g.city(0, left, { energy: 0 }), g.city(0, left + 10, { energy: 0 }));
    const mid = link.path[5]!;
    fight(s, 0, 1);
    // 无帆者冲着光路对面的掷石手去，非得踩过光路不可
    if (foe === WILD) g.unit(0, mid - 2 * W, 'slinger');
    const u = g.unit(foe, foe === WILD ? mid + W : mid, foe === WILD ? 'nightwalker' : 'slinger');
    const brain = (x: GameState, civ: number): void => void (civ === foe && x.turn === 40 && assert.ok(act(x, civ, { t: 'cut', unit: u.id }).ok));
    endTurn(s, brain);
    const cry = s.log.filter((l) => l.civ === 0 && l.text.includes('在剪「'));
    assert.deepEqual([cry.length, cry[0]?.text.includes('第 41 回合结束时就断')], [1, true]);
    assert.ok(link.path.includes(u.tile));
    assert.equal(link.cutTile, -1);
    endTurn(s, brain);
    assert.equal(link.cutTile, u.tile);
  }
});

test('剪线：来剪的人倒在城下，先前的急报撤掉，换成一句好消息', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  const a = g.city(0, bright(s, 8), { energy: 30 });
  const link = wire(g, a, g.city(0, a.tile + 8, { energy: 30 }));
  fight(s, 0, 1);
  const u = g.unit(1, link.path[3]!, 'slinger');
  u.hp = 1;
  s.log.splice(0);
  let cried = false;
  endTurn(s, (x, civ) => {
    if (civ !== 1) return;
    assert.ok(act(x, 1, { t: 'cut', unit: u.id }).ok);
    cried = x.log.some((l) => l.civ === 0 && l.text.includes('在剪「'));
  });
  const mine = s.log.filter((l) => l.civ === 0 && l.text.includes('光路')).map((l) => [l.tone, l.text]);
  assert.ok(cried);
  assert.deepEqual(mine, [['good', `穴居部的掷石手想剪光路，被「${a.name}」城上的人打倒了`]]);
  assert.equal(link.cutTile, -1);
});

test('接线：打倒断口上的敌人、自己顶上去，也当场接好', () => {
  const { g, link, mid } = wired();
  Object.assign(link, { cutTile: mid, cutUntil: g.s.turn + 9 });
  g.unit(0, mid, 'slinger').hp = 1;
  const u = g.unit(1, mid + 1, 'titanguard');
  assert.ok(act(g.s, 1, { t: 'attack', unit: u.id, to: mid }).ok);
  assert.deepEqual([u.tile, link.cutTile], [mid, -1]);
});

test('攻城预估：自己会先倒下的，不说可击破', () => {
  const g = lab();
  g.s.turn = 40;
  fight(g.s, 0, 1);
  const c = g.city(1, idx(10, EQ), { pop: 6, hp: 1 });
  const u = g.unit(0, c.tile + 1, 'slinger');
  u.type = 'leaper';
  assert.equal(odds(g.s, u, c.tile)!.kills, true);
  u.hp = 5;
  assert.ok(odds(g.s, u, c.tile)!.take >= u.hp);
  assert.equal(odds(g.s, u, c.tile)!.kills, false);
});

test('打倒无帆者不算进别人领土的由头', () => {
  const g = lab();
  g.s.turn = 40;
  const c = g.city(1, idx(10, EQ), { pop: 1 });
  const edge = c.tile + 1;
  assert.equal(ownerCiv(g.s, edge), 1);
  const u = g.unit(0, edge + 1, 'titanguard');
  const w = g.unit(WILD, edge, 'nightwalker');
  w.hp = 1;
  resolveAttack(g.s, u, edge, []);
  assert.deepEqual([g.s.units.includes(w), u.tile], [false, edge + 1]);
});

const pad = (g: Lab, civ: number, tile: number, patch: Partial<City> = {}): City => {
  g.s.civs[civ]!.arkBuilt = true;
  return g.city(civ, tile, { pop: 3, buildings: ['massdriver'], energy: RULES.arkEnergy, ...patch });
};

test('奔蓝：赶不到来客前头的船，不许发射，也不许开工', () => {
  const g = lab();
  const { s } = g;
  const c = pad(g, 0, bright(s, 8));
  s.turn = RULES.lastTurn - RULES.arkFlight;
  assert.equal(check(s, 0, { t: 'launch', city: c.id }), null);
  s.turn++;
  assert.ok(check(s, 0, { t: 'launch', city: c.id })!.includes('赶不上'));
  s.civs[0]!.arkBuilt = false;
  assert.ok(whyNotBuild(s, c, make('ark', 'project'))!.includes('赶不上'));
});

test('奔蓝：两家同一回合到，先升空的赢', () => {
  for (const order of [[3, 1], [1, 3]]) {
    const g = lab();
    g.s.turn = RULES.signalTurn;
    const pads = new Map([[1, pad(g, 1, idx(10, EQ))], [3, pad(g, 3, idx(30, EQ))]]);
    for (const civ of order) assert.ok(act(g.s, civ, { t: 'launch', city: pads.get(civ)!.id }).ok);
    g.tick(RULES.arkFlight);
    assert.deepEqual([g.s.winner?.civ, g.s.winner?.kind], [order[0], 'ark']);
  }
});

test('奔蓝：丢了发射的那座城，手里另有一座投射器也没用', () => {
  for (const which of ['发射城', '另一座']) {
    const g = lab();
    const { s } = g;
    s.turn = RULES.signalTurn;
    fight(s, 0, 1);
    const a = pad(g, 0, idx(10, EQ));
    const b = pad(g, 0, idx(20, EQ), { energy: 0 });
    assert.ok(act(s, 0, { t: 'launch', city: a.id }).ok);
    const c = which === '发射城' ? a : b;
    c.hp = 1;
    resolveAttack(s, g.unit(1, c.tile - 1, 'titanguard'), c.tile, []);
    assert.equal(c.civ, 1);
    assert.equal(s.civs[0]!.arkArrives >= 0, which === '另一座');
  }
});

test('盟约：首都关掉守夜，多养的军队照样免费', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const cap = g.city(0, dark(s, 8), { pop: 4, energy: 20, vigil: false });
  g.city(1, bright(s, 6));
  for (let i = 0; i < 6; i++) g.unit(0, idx(i * 2, 3), 'slinger');
  pact(s, 0, 1);
  const up = plan(s, 0, s.turn + 1).unitUpkeep;
  assert.ok(up > 0);
  assert.equal(covenantLight(s, 0, [cap], s.turn + 1), up);
});

test('丢了原首都，新首都一样排在最前头醒着', () => {
  const g = lab();
  const { s } = g;
  s.turn = 40;
  const at = where((t) => colOf(t) < 40 && [0, 3, 6].every((k) => !isLit(s, t + k) && !isLit(s, t + k, 41)));
  const cap = g.city(0, at, { pop: 2, capitalOf: -1 });
  const big = g.city(0, at + 6, { pop: 6, capitalOf: -1, energy: 0 });
  wire(g, cap, big);
  cap.energy = upkeepOf(s, cap, 41);
  const p = plan(s, 0, 41).grids[0]!.cities;
  assert.deepEqual([p.find((x) => x.city === cap)!.awake, p.find((x) => x.city === big)!.awake], [true, false]);
});

test('提议：和战一变，先前的就作废；电脑不情愿了就收回', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  for (const civ of [0, 1, 2]) g.city(civ, idx(civ * 14, EQ));
  s.offers.push({ from: 1, to: 0, kind: 'covenant' }, { from: 2, to: 0, kind: 'covenant' });
  assert.ok(act(s, 0, { t: 'war', civ: 1 }).ok);
  assert.deepEqual(s.offers.map((o) => o.from), [2]);
  s.civs[0]!.alarm = 0;
  think(s, 2, []);
  assert.deepEqual(s.offers, []);
});

test('预报：添到三人地界变大，推演里也算进去', () => {
  // 头二十回合没有耀斑来搅局
  const g = lab({ techs: 'none', terrain: (i) => (i % 3 ? 'b' : 'm') });
  const { s } = g;
  const c = g.city(2, bright(s, 8), { pop: 2, energy: 4, focus: 'water' });
  const f = forecastDay(s, c, 19);
  for (const h of f) {
    g.tick(1);
    assert.equal(c.awake, h.awake);
    assert.ok(Math.abs(c.energy / capOf(s, c) - h.fill) < 1e-6);
    assert.ok(Math.abs(c.last.prod - h.out.prod) < 1e-6);
  }
  assert.ok(c.pop >= 3);
});

test('研究倒计时：夜里翻倍、添人都算上，说第几回合学会就是第几回合', () => {
  const g = lab({ techs: 'none' });
  const { s } = g;
  s.turn = 30;
  g.city(0, bright(s, 4), { pop: 2, energy: 15, buildings: ['stones'] });
  const me = s.civs[0]!;
  me.insight = 0;
  me.research = 'relay';
  me.techs.push('coldweld');
  const want = turnsToSum(sciAhead(s, 0), techCost('relay'));
  let k = 0;
  for (; k < 40 && !me.techs.includes('relay'); k++) g.tick(1);
  assert.equal(k, want);
});

test('盟友的城也能接光路，造价按长度分档', () => {
  const costs = [6, 11, 15].map((n) => {
    const g = lab();
    const a = g.city(0, idx(10, EQ));
    const b = g.city(1, idx(10 + n, EQ));
    pact(g.s, 0, 1);
    return buildOptions(g.s, a).find((o) => o.item.k === 'link' && o.item.to === b.id)!.cost / n;
  });
  assert.deepEqual(costs, [RULES.linkCost.relay, RULES.linkCost.alcable, RULES.linkCost.supercable]);
});
