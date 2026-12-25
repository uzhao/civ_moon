/** 动手：打、剪、赶工、换侧重、发射，按下去真的办了，办的就是那一样；画在地图上的也一样不少。 */
import { describe } from 'node:test';
import { FOCUS, RULES } from '../../src/content.ts';
import { isLit, planLink } from '../../src/engine/index.ts';
import { idx } from '../../src/geo.ts';
import type { GameState, UnitType } from '../../src/types.ts';
import { lab } from '../lab.ts';
import { SIZE, across, type Ui } from './page.ts';

const EQ = 15;
const still = { still: true };
/** 空旷的赤道上，自己的城和两座敌城隔得老远，敌城之间通着光路；手里一支队伍站在第 col 列，第 25 列上有一支敌人 */
function field(type: UnitType, col: number): { s: GameState; id: number; foe: number; at: number } {
  const g = lab({ human: true, techs: 'none' });
  g.city(0, idx(40, EQ), { energy: 900, pop: 4 });
  const [a, b] = [g.city(1, idx(10, EQ)), g.city(1, idx(18, EQ))];
  g.s.links.push({ id: g.s.nextId++, civ: 1, a: a.id, b: b.id, path: planLink(g.s, g.s.civs[1]!, a, b, 99)!, cutTile: -1, cutUntil: 0 });
  for (const [x, y] of [[0, 1], [1, 0]] as const) Object.assign(g.s.relations[x]![y]!, { met: true, war: true });
  const foe = g.unit(1, idx(25, EQ), 'slinger');
  return { s: g.s, id: g.unit(0, idx(col, EQ), type).id, foe: foe.id, at: foe.tile };
}
const take = async (ui: Ui, s: GameState, id: number): Promise<void> => {
  await ui.load(s);
  await ui.app.evaluate((a, id) => a.focusUnit(id), id);
  await ui.settle();
};

describe('动手', { concurrency: 3 }, () => {
  across('进攻：鼠标右键点敌人就打；手指先看战果，按「进攻」才动手', [SIZE.laptop, SIZE.phone], { prefs: still }, async (ui) => {
    const { s, id, foe, at } = field('slinger', 24);
    const hp = (): Promise<number> => ui.app.evaluate(({ s }, id) => s.units.find((u: any) => u.id === id)?.hp ?? 0, foe);
    await take(ui, s, id);
    const { x, y } = await ui.where(at);
    if (ui.touch) {
      await ui.tap([x, y]);
      await ui.settle();
      await ui.ok(await hp() === 100, 'The first tap should show the odds and nothing else');
      await ui.press('#unit [data-cmd=attack]');
    } else await ui.click([x, y], 'right');
    await ui.ok(await hp() < 100, 'The attack never happened');
  });

  across('敌人的光路上，按「剪断光路」或者 X 就开始剪，过了回合路就断了', [SIZE.window], { prefs: still }, async (ui) => {
    for (const [how, start] of [['The button', () => ui.press('#unit [data-cmd=cut]')], ['The key', () => ui.page.keyboard.press('x')]] as const) {
      const { s, id } = field('slinger', 14);
      await take(ui, s, id);
      await start();
      await ui.page.keyboard.press('Shift+Enter');
      await ui.settle();
      await ui.ok(await ui.app.evaluate((a, tile) => a.s.links[0]?.cutTile === tile, idx(14, EQ)), `${how} to cut the path of the light does nothing`);
    }
  });

  across('城里：能发射了，一开城就看得到；侧重点哪样换哪样，「守夜」拨得动，「赶工」把料补齐，「发射奔蓝舟」真的升空', [SIZE.window, SIZE.phone, SIZE.short], { prefs: still }, async (ui) => {
    const { s } = field('slinger', 24);
    const home = Object.assign(s.cities[0]!, { item: { k: 'building', id: 'stones' }, stock: 5 });
    home.buildings.push('massdriver');
    s.civs[0]!.arkBuilt = true;
    s.turn = RULES.signalTurn;
    await ui.load(s);
    await ui.app.evaluate((a, id) => a.focusCity(id), home.id);
    await ui.settle();
    await ui.ok(await ui.page.$eval('#city [data-cmd=launch]', (e) => {
      const r = e.getBoundingClientRect();
      return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    }), 'The ship is ready, but the button to launch it is out of sight');
    const city = (): Promise<{ focus: string; stock: number; vigil: boolean }> => ui.app.evaluate((a) => a.s.cities[0]);
    for (const k of Object.keys(FOCUS)) {
      await ui.press(`#city [data-cmd=focus][data-arg=${k}]`);
      await ui.ok((await city()).focus === k, `Picked ${k}, got ${(await city()).focus}`);
    }
    const { vigil } = await city();
    await ui.press('#city [data-cmd=vigil]');
    await ui.ok((await city()).vigil !== vigil, 'The switch for the night watch does nothing');
    await ui.press('#city [data-cmd=rush]');
    await ui.ok((await city()).stock > 5 && await ui.box('#city [data-cmd=rush][aria-disabled]'), 'Paying for the work did not finish it');
    const [left, top, right, bottom] = (await ui.box('#city [data-cmd=rush]'))!;
    await ui.wait(500);
    await (ui.touch ? ui.tap([(left + right) / 2, (top + bottom) / 2]) : ui.click([(left + right) / 2, (top + bottom) / 2]));
    await ui.ok((await ui.toasts())[0]?.includes('料已经够了'), `Nothing says why there is nothing to pay for: ${await ui.toasts()}`);
    await ui.press('#city [data-cmd=launch]');
    await ui.ok(await ui.app.evaluate((a) => a.s.civs[0].arkArrives - a.s.turn) === RULES.arkFlight, 'The ship is still on the ground');
  });

  across('城、队伍、光路、要走的路，都画在地图上；摸黑走远路，先说会冻僵、会挨打', [SIZE.laptop], { prefs: still }, async (ui) => {
    const { s, id, at } = field('slinger', 23);
    const me = s.units.find((u) => u.id === id)!;
    // 天黑的时候，身上只剩一格光，从敌城眼皮底下过
    while ([0, 1, 2, 3, 4, 5, 6].some((k) => isLit(s, me.tile, s.turn + k))) s.turn++;
    me.charge = 1;
    await take(ui, s, id);
    await ui.place(me.tile, [600, 330]);
    const bare = await ui.strokes(idx(27, EQ));
    for (const [what, tile] of [['unit', me.tile], ['enemy', at], ['city', idx(18, EQ)]] as const) await ui.ok(await ui.strokes(tile) > bare, `The ${what} is not on the map: as many strokes there as on bare ground, ${bare}`);
    const all = await ui.strokes();
    /** 指着第 col 列：地图上写了什么，画了多少笔 */
    const plan = async (col: number): Promise<[string, number]> => {
      const { x, y } = await ui.where(idx(col, EQ));
      await ui.point([x, y]);
      return [(await ui.written()).slice(-4).join(), await ui.strokes()];
    };
    const [[cold, far], [fire]] = [await plan(28), await plan(20)];
    await ui.ok(far > all + 6, `The way there is not on the map: ${all} strokes before, ${far} now`);
    await ui.ok(cold.includes('半路就冻僵') && fire.includes('会挨「'), `The map keeps quiet about the danger: ${cold}, ${fire}`);
    await ui.app.evaluate((a) => { a.s.links = []; });
    await ui.page.mouse.move(600, 10);
    await ui.ok(await ui.strokes() < all, 'The path of the light is not on the map');
  });
});
