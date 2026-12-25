/** 界面说的话：回合数、昼夜、先后次序，都要和引擎对得上。只读界面产出的 HTML 字符串，不碰 DOM。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { W, dist, idx } from '../src/geo.ts';
import { DOCTRINE, RULES, TRIBE } from '../src/content.ts';
import type { BuildItem, DoctrineId, GameState } from '../src/types.ts';
import { act, foundCity, isLit, isNearSide, linkSpan, newGame, touch, turnsToFlip } from '../src/engine/index.ts';
import { cityHtml } from '../src/ui/city.ts';
import { holdText, nextIdle, nextStep, statsHtml, tileHtml, toastsHtml, turnHtml, unitHtml, type UnitCtx } from '../src/ui/hud.ts';
import { currentHint } from '../src/ui/hints.ts';
import { diplomacyHtml, victoryHtml } from '../src/ui/modals.ts';
import { lab } from './lab.ts';

const EQ = 15;
const text = (html: string): string => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
const near = (s: GameState, f: (t: number) => boolean): number => {
  for (let c = 0; c < W; c++) if (isNearSide(idx(c, EQ)) && f(idx(c, EQ))) return idx(c, EQ);
  throw new Error('No tile matches');
};
const idle: UnitCtx = { aiming: false, target: null, disbanding: false, trip: null };

test('赤环那一回合：各处都说下回合复明，不把它当成夜里', () => {
  const g = lab({ human: true });
  const { s } = g;
  const eclipse = RULES.eclipses[0]!;
  s.turn = eclipse - 1;
  const at = near(s, (t) => isLit(s, t) && turnsToFlip(s, t) >= 6);
  g.city(0, at);
  g.tick(1);
  assert.equal(s.turn, eclipse);
  assert.equal(isLit(s, at), false);
  assert.ok(text(turnHtml(s, { k: 'end' }, false)).includes(`快进到第 ${eclipse + 1} 回合复明`));
  const tile = text(tileHtml(s, 0, at));
  assert.ok(tile.includes('赤环：下回合复明') && tile.includes('复明后') && !tile.includes('天亮'), tile);
  // 首领这时说的是几回合后天黑，不是天亮
  const hint = currentHint(s, new Set(['found', 'second', 'dial']), { unit: -1, city: -1 })!;
  assert.equal(hint.id, 'build');
  assert.match(hint.text, /回合后天黑/);
  assert.doesNotMatch(hint.text, /天亮/);
});

test('倒数：来客先到的，就不说再守几回合就赢', () => {
  const { s } = lab({ human: true });
  s.turn = RULES.lastTurn - 5;
  assert.equal(holdText(s, 5), '再守 5 回合就赢');
  assert.equal(holdText(s, 6), '守不满了，来客先到');
});

test('轮流调遣：下一支挑离刚才那支最近的，主按钮与自动选中说的是同一支', () => {
  const g = lab({ human: true, techs: 'none' });
  const { s } = g;
  g.city(0, idx(2, 4)).item = { k: 'project', id: 'stargaze' };
  s.civs[0]!.research = 'listen';
  const [far, close] = [g.unit(0, idx(4, EQ), 'scout'), g.unit(0, idx(30, EQ), 'slinger')];
  assert.equal(nextIdle(s, new Set())!.id, far.id);
  assert.equal(nextIdle(s, new Set(), idx(33, EQ))!.id, close.id);
  assert.deepEqual(nextStep(s, new Set(), idx(33, EQ)), { k: 'unit', id: close.id });
  assert.deepEqual(nextStep(s, new Set([close.id]), idx(33, EQ)), { k: 'unit', id: far.id });
});

test('队伍卡：赶路的写明还要几回合，走得到的可以反悔；走不动了也能改去处', () => {
  const g = lab({ human: true });
  const { s } = g;
  g.city(0, idx(2, 4));
  const u = g.unit(0, idx(20, EQ), 'settler');
  assert.ok(act(s, 0, { t: 'move', unit: u.id, to: idx(34, EQ) }).ok);
  u.mp = 0;
  const html = unitHtml(s, u, { ...idle, trip: 3 });
  assert.ok(text(html).includes(`第 ${s.turn + 3} 回合到`));
  assert.ok(html.includes('data-cmd="halt"'));
  assert.doesNotMatch(html.match(/<button[^>]*data-cmd="aim"[^>]*>/)![0], /aria-disabled/);
});

test('外交：毁约、宣战都要点两下，第一下只换成一句提醒', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(10, EQ));
  g.city(1, idx(34, EQ));
  g.city(2, idx(20, 6));
  s.relations[0]![1]!.covenant = s.relations[1]![0]!.covenant = true;
  touch(s);
  const plain = diplomacyHtml(s);
  assert.ok(plain.includes('data-arg="break:1"') && plain.includes('data-arg="war:2"'));
  assert.ok(!plain.includes('grave sure'));
  for (const asking of ['break:1', 'war:2']) assert.match(diplomacyHtml(s, asking), new RegExp(`class="btn grave sure"[^>]*data-arg="${asking}"`));
});

test('外交：威胁过去了，不再说各家要毁约、宣战，倒数的是消气', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(10, EQ));
  g.city(1, idx(34, EQ));
  for (const c of s.civs) c.alarm = 2;
  const now = text(diplomacyHtml(s));
  assert.ok(now.includes('再过 3 回合各家才消气') && !now.includes('毁约') && !now.includes('离赢不远'), now);
  for (const i of [0, 1]) s.civs[i]!.arkBuilt = true;
  const then = text(diplomacyHtml(s));
  assert.ok(then.includes('我们离赢不远了') && then.includes('逐个宣战') && !then.includes('消气'), then);
  assert.equal(then.split('离赢不远').length - 1, 2);
});

test('外交：首都没有黑夜的，不说成两家同昼同夜', () => {
  const g = lab({ human: true, terrain: (i) => (i === idx(10, EQ) ? 'e' : 'm') });
  const { s } = g;
  s.turn = 30;
  g.city(0, idx(10, EQ));
  g.city(1, idx(34, EQ));
  g.city(2, idx(11, 9));
  const t = text(diplomacyHtml(s));
  assert.equal(t.split('我们的首都没有黑夜').length - 1, 2);
  assert.ok(!t.includes('同昼同夜'), t);
  assert.match(currentHint(s, new Set(['build', 'second', 'dial', 'link', 'day2']), { unit: -1, city: -1 })!.text, /没有黑夜，用不着借光/);
});

test('首领：关了守夜的城，不说攒够了光会醒、也不劝人垒热石堆', () => {
  const g = lab({ human: true, techs: 'none' });
  const { s } = g;
  s.turn = 30;
  const c = g.city(0, near(s, (t) => isLit(s, t) && turnsToFlip(s, t) === 3), { vigil: false, energy: 20, stock: 0 });
  c.item = { k: 'project', id: 'stargaze' };
  const say = (): string => currentHint(s, new Set(['build', 'second', 'dial', 'link', 'pact', 'day2']), { unit: -1, city: -1 })?.text ?? '';
  assert.ok(say().includes('把「守夜」打开') && !say().includes('热石堆'), say());
  g.tick(4);
  assert.equal(c.awake, false);
  assert.ok(say().includes('没留人守夜') && !say().includes('会醒一阵'), say());
  c.vigil = true;
  assert.ok(say().includes('会醒一阵'), say());
});

test('首领：城里只剩一个人，不劝人造派不出去的拓荒队', () => {
  const g = lab({ human: true, techs: 'none' });
  const { s } = g;
  const c = g.city(0, near(s, (t) => isLit(s, t) && turnsToFlip(s, t) > 3), { pop: 1 });
  c.buildings.push('stones');
  touch(s);
  const say = (): string => currentHint(s, new Set(['found', 'second', 'dial']), { unit: -1, city: -1 })!.text;
  assert.match(say(), /派个斥候去认路/);
  assert.doesNotMatch(say(), /攒一支拓荒队/);
  g.unit(0, c.tile, 'scout');
  assert.doesNotMatch(say(), /斥候|攒一支拓荒队/);
  assert.match(say(), /造一支守城的队伍，等城里添了人再派拓荒队/);
  c.pop = 2;
  touch(s);
  assert.match(say(), /攒一支拓荒队/);
});

test('首领：已经有盟友了，就不再劝人结盟', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 30;
  g.city(0, near(s, (t) => isLit(s, t) && turnsToFlip(s, t) === 9));
  g.city(1, idx(34, 5));
  const id = (): string | undefined => currentHint(s, new Set(['build', 'second', 'dial', 'link', 'day2']), { unit: -1, city: -1 })?.id;
  assert.equal(id(), 'pact');
  s.relations[0]![1]!.covenant = s.relations[1]![0]!.covenant = true;
  touch(s);
  assert.equal(id(), undefined);
});

test('首领：光路够得着多远，照眼下的本事说', () => {
  const g = lab({ human: true });
  const { s } = g;
  g.city(0, idx(10, EQ));
  g.city(0, idx(21, EQ));
  const span = linkSpan(s, s.civs[0]!);
  assert.ok(span > RULES.linkSpan.relay);
  const t = currentHint(s, new Set(['build', 'second', 'dial', 'dusk', 'sleep', 'day2', 'pact']), { unit: -1, city: -1 })!;
  assert.equal(t.id, 'link');
  assert.ok(t.text.includes(`不超过 ${span} 格`), t.text);
});

test('顶栏：光不够全城过夜的，说清楚是谁会睡', () => {
  const s = newGame({ tribe: 'tranq', seed: 7 });
  s.units = s.units.filter((u) => u.civ !== 0 || u.type !== 'settler');
  const at = near(s, (t) => isLit(s, t) && turnsToFlip(s, t) > 3);
  foundCity(s, 0, at, []);
  touch(s);
  assert.match(text(statsHtml(s)), /能醒 \d+ 回合|存光够醒一整夜|入夜即冬眠/);
});

test('顶栏：胜负一分，就不再倒数谁快赢了、来客几时到', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = RULES.signalTurn + 2;
  g.city(0, idx(10, EQ));
  s.civs[1]!.arkArrives = s.turn + 4;
  const before = text(statsHtml(s));
  assert.ok(before.includes('奔蓝舟还有 4 回合到') && before.includes('回合后抵达'), before);
  s.winner = { civ: 0, kind: 'conquest', turn: s.turn };
  const after = text(statsHtml(s));
  assert.ok(!after.includes('奔蓝舟还有') && !after.includes('回合后抵达'), after);
});

test('外交：说清楚谁和谁有盟约，向一家宣战会得罪另一家', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(10, EQ));
  for (const i of [1, 2]) g.city(i, idx(10 + 12 * i, 6));
  s.relations[1]![2]!.covenant = s.relations[2]![1]!.covenant = true;
  touch(s);
  assert.equal(text(diplomacyHtml(s)).split('，向他们宣战，盟友也会记仇').length - 1, 2);
  // 已经在打的，不必再提醒
  for (const r of [s.relations[0]![1]!, s.relations[1]![0]!]) r.war = true;
  touch(s);
  assert.equal(text(diplomacyHtml(s)).split('，向他们宣战，盟友也会记仇').length - 1, 1);
});

test('外交：有提议等着答复的排最前；盟友里没见过的合成一句，不报名字', () => {
  const g = lab({ human: true });
  const { s } = g;
  s.turn = 40;
  g.city(0, idx(10, EQ));
  for (const i of [1, 2, 3]) g.city(i, idx(10 + 8 * i, 6));
  const first = (): string => /<h3>([^<]+)/.exec(diplomacyHtml(s))![1]!;
  const [one, last] = [1, 3].map((i) => TRIBE[s.civs[i]!.tribe].name) as [string, string];
  assert.equal(first(), one);
  s.offers.push({ from: 3, to: 0, kind: 'peace' });
  assert.equal(first(), last);
  // 第一家和另外两家都有盟约，那两家我们都没见过
  for (const i of [2, 3]) {
    s.relations[1]![i]!.covenant = s.relations[i]![1]!.covenant = true;
    s.relations[0]![i]!.met = s.relations[i]![0]!.met = false;
  }
  s.offers = [];
  touch(s);
  const t = text(diplomacyHtml(s));
  assert.ok(t.includes('和两个没见过的部族有盟约') && !t.includes(last), t);
});

test('主按钮：智识还没攒下，就不说它没处用', () => {
  const { s } = lab({ human: true });
  const say = (insight: number): string => {
    s.civs[0]!.insight = insight;
    return text(turnHtml(s, { k: 'research' }, false));
  };
  assert.ok(say(0).includes('定好下一项要学什么'));
  assert.ok(say(12).includes('智识攒着，还没处用'));
});

test('主按钮：科技全学完了，就不再催着选研究', () => {
  const g = lab({ human: true });
  g.city(0, idx(10, EQ), { item: { k: 'project', id: 'storelight' } });
  g.s.civs[0]!.doctrines = Object.keys(DOCTRINE) as DoctrineId[];
  assert.equal(nextStep(g.s, new Set()).k, 'end');
});

test('城里写着几回合造好，就是几回合造好', () => {
  const tried = new Set<number>();
  for (const [id, stock] of [['stones', 0], ['stones', 9], ['anvil', 3], ['walls', 0], ['walls', 21]] as const) {
    const g = lab({ human: true });
    const item: BuildItem = { k: 'building', id };
    const c = g.city(0, idx(10, EQ), { item, stock, pop: 2 });
    g.city(1, idx(40, EQ));
    const said = Number(/料，(\d+) 回合/.exec(cityHtml(g.s, c))?.[1]);
    let n = 0;
    while (!c.buildings.includes(id) && n < 60) {
      g.tick();
      n++;
    }
    assert.equal(said, n, `${id} with ${stock} in stock`);
    tried.add(n);
  }
  assert.ok(tried.size > 2, `Only tried ${[...tried]} turns`);
});

test('队伍卡：正在挑去处时，状态行标成要紧的，小屏上也不藏', () => {
  const g = lab({ human: true });
  const u = g.unit(0, idx(10, EQ), 'scout');
  const state = (aiming: boolean): string => /<p class="(state[^"]*)">([^<]*)/.exec(unitHtml(g.s, u, { ...idle, aiming }))!.slice(1).join('|');
  assert.equal(state(true), 'state aim|点地图选目的地，再按「前往」取消');
  assert.ok(!state(false).includes('aim'));
});

test('消息条：各有各的号，点掉一条，别的不改号', () => {
  const log = ['甲', '乙', '丙'].map((t) => ({ turn: 3, civ: 0, tone: 'info' as const, text: t, tile: 5 }));
  const ids = (list: typeof log): (string | undefined)[] => [...toastsHtml(list, 0).matchAll(/data-cmd="toast" data-arg="(\d+)"/g)].map((m) => m[1]);
  const all = ids(log);
  assert.equal(new Set(all).size, 3);
  assert.deepEqual(ids(log.slice(1)), all.slice(1));
});

test('胜利：没见过面的合成一句，不逐个列', () => {
  const g = lab({ human: true });
  const { s } = g;
  g.city(0, idx(10, EQ));
  for (const i of [1, 2, 3]) {
    g.city(i, idx(10 + 8 * i, 5));
    s.relations[0]![i]!.met = s.relations[i]![0]!.met = false;
  }
  const t = text(victoryHtml(s));
  assert.equal(t.split('没见过面').length - 1, 1);
  assert.ok(dist(idx(10, EQ), idx(18, 5)) > 6);
});
