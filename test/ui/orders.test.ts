/** 按键与答复：月志里写的快捷键都管用，点哪一项办的就是哪一项，走不成的说得出缘由。 */
import { describe } from 'node:test';
import { capitalOf, citiesOf, unitsOf } from '../../src/engine/index.ts';
import { NEIGHBORS } from '../../src/geo.ts';
import { WILD, type City, type GameState } from '../../src/types.ts';
import { SIZE, across, add, played, tidy, vacant } from './page.ts';

const still = { still: true };
const early = (): GameState => tidy(played('tranq', 20));

describe('按键与答复', { concurrency: 2 }, () => {
  across('快捷键：T、R、V、J 各开各的窗口，方向键往哪按就往哪看，加减号缩放，逗号句号轮着选队伍，C 回首都', [SIZE.window], () => ({ save: early(), prefs: still }), async (ui) => {
    const s = early();
    const press = (k: string): Promise<void> => ui.page.keyboard.press(k).then(() => ui.settle());
    for (const [k, modal] of [['t', 'tech'], ['r', 'diplo'], ['v', 'victory'], ['j', 'codex']] as const) {
      await press(k);
      await ui.ok((await ui.state()).modal === modal, `${k} opened ${(await ui.state()).modal}`);
      await press(k);
      await ui.ok(!(await ui.state()).modal, `${k} should close the window again`);
    }
    const home = capitalOf(s, s.human)!;
    for (const [k, dx, dy] of [['ArrowLeft', 1, 0], ['ArrowRight', -1, 0], ['ArrowUp', 0, 1], ['ArrowDown', 0, -1]] as const) {
      await ui.place(home.tile, [500, 350]);
      const from = await ui.where(home.tile);
      await press(k);
      const to = await ui.where(home.tile);
      await ui.ok(Math.sign(Math.round(to.x - from.x)) === dx && Math.sign(Math.round(to.y - from.y)) === dy, `${k} moved the map by ${to.x - from.x},${to.y - from.y}`);
    }
    const scale = (): Promise<number> => ui.app.evaluate((a) => a.cam.scale);
    const [was, more, less] = [await scale(), await press('+').then(scale), await press('-').then(() => press('-')).then(scale)];
    await ui.ok(more > was && less < was, `The scale went from ${was} to ${more}, then to ${less}`);
    for (const u of unitsOf(s, s.human)) Object.assign(u, { order: 'none', mp: 2 });
    await ui.load(s);
    const all = unitsOf(s, s.human).map((u) => u.id);
    const seen: number[] = [];
    for (const k of ['.', '.', ',']) seen.push(await press(k).then(() => ui.state()).then((now) => now.unit));
    await ui.ok(all.length > 1 && `${seen}` === `${[all[0], all[1], all[0]]}`, `Going through ${all} went ${seen}`);
    await press('c');
    await ui.ok((await ui.state()).city === home.id, 'C should open the capital');
    const shown = (): Promise<boolean> => ui.app.evaluate((a) => a.prefs.yields);
    await ui.ok(!await shown() && await press('y').then(shown) && !await press('y').then(shown), 'Y should show what each tile yields, and hide it again');
  });

  across('城市抽屉上的箭头换到下一座城，队列里点哪一项的叉就去掉哪一项；来信点「缔结」就结盟，点「回绝」就不结；探索走不成，说得出缘由', [SIZE.window], { prefs: still }, async (ui) => {
    const s = early();
    const [first, second] = citiesOf(s, s.human) as [City, City];
    Object.assign(first, { item: { k: 'project', id: 'storelight' }, queue: ['slinger', 'scout', 'settler'].map((id) => ({ k: 'unit', id })) });
    const [yes, no] = s.civs.filter((c) => !c.human && s.relations[s.human]![c.id]!.met && !s.relations[s.human]![c.id]!.covenant).map((c) => c.id) as [number, number];
    s.offers = [yes, no].map((from) => ({ from, to: s.human, kind: 'covenant' }));
    const u = unitsOf(s, s.human).find((x) => x.type === 'scout')!;
    Object.assign(u, { order: 'none', mp: 2 });
    add(s, NEIGHBORS[u.tile]!.find((t) => vacant(s, t))!, { civ: WILD, type: 'nightwalker' });
    await ui.load(s);
    await ui.app.evaluate((a, id) => a.focusCity(id), first.id);
    await ui.press('#city [data-cmd=dequeue][data-arg="1"]');
    const left = await ui.app.evaluate((a) => a.s.cities.find((c: any) => c.id === a.city).queue.map((q: any) => q.id));
    await ui.ok(`${left}` === 'slinger,settler', `Took the scout out of the queue, left with ${left}`);
    await ui.press('#city [data-cmd=city-step][data-arg="1"]');
    await ui.ok((await ui.state()).city === second.id, 'The arrow should lead to the next city');
    await ui.app.evaluate((a) => a.open({ k: 'diplo' }));
    await ui.page.locator('#modal [data-cmd=answer]', { hasText: '缔结' }).first().click();
    await ui.page.locator('#modal [data-cmd=answer]', { hasText: '回绝' }).first().click();
    const pacts = await ui.app.evaluate(({ s }, [yes, no]) => [yes, no].map((id) => s.relations[s.human][id!].covenant), [yes, no]);
    await ui.ok(`${pacts}` === 'true,false' && !await ui.box('#modal [data-cmd=answer]'), `Said yes to one and no to the other, got ${pacts}`);
    await ui.page.keyboard.press('Escape');
    await ui.app.evaluate((a, id) => a.focusUnit(id), u.id);
    await ui.press('#unit [data-cmd=explore]');
    await ui.ok((await ui.toasts())[0]?.includes('敌人就在两格之内'), `Nothing says why the scout does not go: ${await ui.toasts()}`);
  });
});
