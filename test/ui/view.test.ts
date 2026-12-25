/** 镜头与眼界：看得清就不乱晃，看不清就推近；没见过的不说，看不见的敌人不画；旁观说停就停。各条互不相干，同时跑省时间。 */
import { describe } from 'node:test';
import { capitalOf, citiesOf, isExplored, isLit, unitsOf, visibleTo } from '../../src/engine/index.ts';
import { N, NEIGHBORS, W, dist, idx, within } from '../../src/geo.ts';
import type { GameState } from '../../src/types.ts';
import { SIZE, across, add, played, tidy, vacant, type Ui } from './page.ts';

const still = { still: true };
const early = (): GameState => tidy(played('tranq', 20));
const view = (ui: Ui): Promise<string> => ui.settle().then(() => ui.app.evaluate(({ cam }) => [cam.x, cam.y, cam.scale].map((v) => v.toFixed(3)).join()));

describe('镜头与眼界', { concurrency: 4 }, () => {
  across('选中队伍：本来就看得清的，镜头不动；拉得太远、认不出来的，才推近', [SIZE.window, SIZE.phone], () => ({ save: early(), prefs: still }), async (ui) => {
    const { id, tile } = await ui.select((u) => u.type === 'scout');
    const again = (): Promise<string> => ui.app.evaluate((a, id) => a.focusUnit(id), id).then(() => view(ui));
    await ui.clear();
    if (ui.touch) {
      const width = (): Promise<number> => ui.app.evaluate((a) => a.cam.hexPx);
      await ui.app.evaluate((a) => a.cam.zoomAt(innerWidth / 2, innerHeight / 2, 0.01));
      const [was, , now] = [await width(), await again(), await width()];
      await ui.ok(was < 26 && now > 27, `A tile was ${was.toFixed(1)} px wide, now ${now.toFixed(1)}: too small to tell who is who`);
      return;
    }
    await ui.place(tile, [560, 300]);
    const before = await view(ui);
    await ui.ok(await again() === before, `The unit was in plain sight, yet the camera left ${before}`);
  });

  across('竖屏：关掉城的抽屉，城回到正中；在极地放下队伍，不留半屏漆黑', [SIZE.phone, SIZE.small], () => ({ save: early(), prefs: still }), async (ui) => {
    const s = early();
    const [home, walker] = [capitalOf(s, s.human)!, unitsOf(s, s.human)[0]!];
    const [, h] = ui.size;
    await ui.app.evaluate((a, id) => a.focusCity(id), home.id);
    await ui.settle();
    await ui.press('#city [data-cmd=close]');
    await ui.settle();
    const { y, clear } = await ui.where(home.tile);
    await ui.ok(clear && y > h * 0.35 && y < h * 0.8, `The drawer is closed, but the city stays at ${y} of ${h}`);
    walker.tile = N - 1; // 最南的一格
    await ui.load(s);
    await ui.app.evaluate((a, id) => a.focusUnit(id), walker.id);
    await ui.settle();
    await ui.clear();
    const south = (await ui.where(walker.tile)).y;
    await ui.ok(south > h * 0.65, `The map ends at ${south} of ${h}, all black below`);
  });

  across('没测绘过的格子只说没测绘；看不见的敌人，地图上不画，卡片里不提，走进视野才有', [SIZE.laptop], { prefs: still }, async (ui) => {
    const s = early();
    const me = s.civs[s.human]!;
    const seen = visibleTo(s, s.human);
    const home = capitalOf(s, s.human)!.tile;
    const near = within(home, 14).filter((t) => vacant(s, t)).sort((a, b) => dist(a, home) - dist(b, home));
    const fog = near.find((t) => isExplored(me, t) && !seen[t])!;
    const open = near.find((t) => seen[t] && !NEIGHBORS[t]!.includes(fog))!;
    const blank = near.find((t) => !isExplored(me, t))!;
    /** 指着这一格时卡片上的话，还有画地图用了多少笔 */
    const look = async (s: GameState, tile: number): Promise<{ card: string; strokes: number }> => {
      await ui.load(s);
      const { x, y } = await ui.place(tile, [760, 330]);
      await ui.point([x, y]);
      return { card: await ui.page.locator('#tile').innerText(), strokes: await ui.strokes() };
    };
    await ui.ok((await look(s, blank)).card.startsWith('未测绘'), `The card gives away what nobody has seen: ${(await look(s, blank)).card}`);
    for (const [tile, hidden] of [[fog, true], [open, false]] as const) {
      const [before, after] = [await look(s, tile), await look({ ...s, units: [...s.units, { ...add(structuredClone(s), tile, { civ: 1 }), id: 9999 }] }, tile)];
      await ui.ok((before.card === after.card) === hidden && (before.strokes === after.strokes) === hidden, `An enemy ${hidden ? 'out of sight' : 'in plain sight'}: ${before.strokes} and ${after.strokes} strokes, the card says ${after.card}`);
    }
  });

  across('地图首尾相接的那条缝上，两边照样连成一片：看着挨在一起，点哪格是哪格', [SIZE.laptop], () => ({ save: early(), prefs: still }), async (ui) => {
    // 从缝的西边数到东边，一共八列
    const row = [-4, -3, -2, -1, 0, 1, 2, 3].map((c) => idx((c + W) % W, 15));
    await ui.place(row[4]!, [700, 330]);
    const wide = await ui.app.evaluate((a) => a.cam.hexPx);
    const at = await Promise.all(row.map((t) => ui.where(t)));
    await ui.ok(at.slice(1).every(({ x }, i) => Math.abs(x - at[i]!.x - wide) < 1), `Neighbours ${wide} px wide are at ${at.map(({ x }) => Math.round(x))}`);
    const west = at.findIndex(({ clear }) => clear);
    await ui.click([at[west]!.x, at[west]!.y]);
    await ui.ok(west < 3 && (await ui.state()).tile === row[west], `A click across the seam hit ${(await ui.state()).tile}, not ${row[west]}`);
  });

  across('旁观：局面自己往前走，按「暂停」就停，再按接着走', [SIZE.window], { prefs: still }, async (ui) => {
    await ui.press('[data-cmd=observe]');
    const past = (turn: number): Promise<unknown> => ui.page.waitForFunction((turn) => (window as any).__app.s.turn > turn, turn);
    await past(2);
    await ui.press('#turn .next');
    const { turn } = await ui.state();
    await ui.wait(2500);
    await ui.ok((await ui.state()).turn === turn, `Paused at turn ${turn}, yet it went on to ${(await ui.state()).turn}`);
    await ui.press('#turn .next');
    await past(turn);
  });

  across('刚跳过一支队伍就去开城，城不会被下一支挤掉；看过的格子再点一下，卡片收起；界面的颜色跟着首都的昼夜', [SIZE.window], () => ({ save: early(), prefs: { auto: true } }), async (ui) => {
    const s = early();
    const home = capitalOf(s, s.human)!;
    for (const u of unitsOf(s, s.human)) u.order = 'none';
    await ui.load(s);
    await ui.press('#turn .next');
    await Promise.all([ui.page.keyboard.press('Space'), ui.page.keyboard.press('c')]);
    await ui.wait(700);
    await ui.ok((await ui.state()).city === home.id, 'The next unit pushed the city we had just opened aside');
    await ui.clear();
    const tile = within(home.tile, 3).find((t) => vacant(s, t))!;
    const { x, y } = await ui.place(tile, [560, 330]);
    await ui.click([x, y]);
    await ui.ok((await ui.state()).tile === tile, 'A click should bring up the card of the tile');
    await ui.wait(500);
    await ui.click([x, y]);
    await ui.ok((await ui.state()).tile < 0, 'A second click should put the card away');
    const colors: string[] = [];
    const day = structuredClone(s);
    while (!isLit(day, home.tile)) day.turn++;
    for (const when of [s, day]) {
      await ui.load(when);
      colors.push(await ui.page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--panel')));
    }
    await ui.ok(colors[0] !== colors[1], `Day and night look the same: ${colors}`);
  });

  across('触屏：城里的小按钮够大，手指点得准', [SIZE.phone, SIZE.wide], { prefs: still }, async (ui) => {
    const s = early();
    const home = Object.assign(citiesOf(s, s.human)[0]!, { item: { k: 'unit', id: 'slinger' }, queue: [{ k: 'unit', id: 'scout' }] });
    await ui.load(s);
    await ui.app.evaluate((a, id) => a.focusCity(id), home.id);
    const small = await ui.page.evaluate(() => ([['#city .opt .btn', 44], ['#city header .btn', 44], ['#city .queue .btn', 34]] as const).filter(([q, min]) => {
      const all = [...document.querySelectorAll(q)].map((e) => e.getBoundingClientRect());
      return !all.length || all.some((r) => r.width < min - 0.5 || r.height < min - 0.5);
    }).map(([q]) => q));
    await ui.ok(!small.length, `Too small for a finger: ${small}`);
  });
});
