/** 窗口与消息：点哪项说哪项，误点关不掉窗口，办不到的说得出缘由，要紧的消息先露面。各条互不相干，同时跑省时间。 */
import { describe } from 'node:test';
import { TECH } from '../../src/content.ts';
import { capitalOf, citiesOf, isExplored, ownerCiv, unitsOf } from '../../src/engine/index.ts';
import { NEIGHBORS, dist } from '../../src/geo.ts';
import type { GameState, LogEntry, TechId } from '../../src/types.ts';
import { SIZE, across, add, played, tidy, vacant, type Ui } from './page.ts';

const still = { still: true };
const early = (): GameState => tidy(played('tranq', 20));
/** 第 40 回合，和三家都见过面，没打仗也没结盟 */
const calm = (): GameState => {
  const s = tidy(played('tranq', 40));
  for (const r of s.relations.flat()) Object.assign(r, { met: true, war: false, covenant: false });
  return s;
};
const press = async (ui: Ui, ...list: string[]): Promise<void> => {
  for (const q of list) await ui.press(q);
};
const text = (ui: Ui, selector: string): Promise<string> => ui.page.locator(selector).first().innerText();

describe('窗口与消息', { concurrency: 4 }, () => {
  across('科技窗：点哪项就说哪项，「开始研究」一直露着，按下去学的就是它', [SIZE.window, SIZE.phone, SIZE.wide], () => ({ save: early(), prefs: still }), async (ui) => {
    await ui.app.evaluate((a) => a.command('open', 'tech'));
    const techs = await ui.page.$$eval('#modal .tech:not(.done)', (l) => l.map((e) => (e as HTMLElement).dataset.arg as TechId));
    for (const t of techs) {
      await ui.press(`#modal .tech[data-arg=${t}]`);
      await ui.ok(await text(ui, '#modal aside h3') === TECH[t].name, `Pressed ${TECH[t].name}, read about ${await text(ui, '#modal aside h3')}`);
      await ui.ok(await ui.page.$eval('#modal .begin .btn', (e) => {
        const r = e.getBoundingClientRect();
        return e.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      }), `The button to research ${TECH[t].name} is out of sight`);
    }
    await ui.press('#modal [data-cmd=research]');
    const { research, plan } = await ui.app.evaluate(({ s }) => s.civs[s.human]);
    await ui.ok([research, ...plan].at(-1) === techs.at(-1), `Asked for ${techs.at(-1)}, got ${[research, ...plan]}`);
  });

  across('窗里拖选文字、拖到窗外才松手，窗口不关；信条窗点外面也关不掉；问过「确定吗」没点下去，重开就从头问；用键盘拨过开关，焦点还在原处', [SIZE.window], () => ({ save: calm(), prefs: still }), async (ui) => {
    const { mouse, keyboard } = ui.page;
    const open = (k: string): Promise<void> => ui.app.evaluate((a, k) => a.command('open', k), k);
    await open('codex:how');
    const [left, top, right] = (await ui.box('#modal .sheet'))!;
    await mouse.move((left + right) / 2, top + 200);
    await mouse.down();
    await mouse.move(left - 20, top + 220, { steps: 4 });
    await mouse.up();
    await ui.ok((await ui.state()).modal === 'codex', 'Selecting text past the edge of the window closed it');
    await mouse.click(left - 20, top + 220);
    await ui.ok(!(await ui.state()).modal, 'A click outside should close the window');
    for (const [k, button] of [['menu', '#modal [data-cmd=restart]'], ['diplo', '#modal [data-arg^="war:"]:not([aria-disabled])']] as const) {
      await open(k);
      const ask = await text(ui, button);
      await ui.press(button);
      await ui.ok(await text(ui, button) !== ask, `${ask} should ask once more`);
      await keyboard.press('Escape');
      await open(k);
      await ui.ok(await text(ui, button) === ask, `${ask} is one click away from being done after the window was closed`);
      await keyboard.press('Escape');
    }
    await open('menu');
    const on = (): Promise<string | null> => ui.page.getAttribute('#modal [data-arg=yields]', 'aria-checked');
    await ui.page.focus('#modal [data-arg=yields]');
    const seen = [await on()];
    for (let i = 0; i < 2; i++) {
      await keyboard.press('Space');
      seen.push(await on());
    }
    await ui.ok(seen[0] !== seen[1] && seen[0] === seen[2], `Two presses of the space bar took the switch through ${seen}`);
    await keyboard.press('Escape');
    await ui.app.evaluate((a) => { a.s.civs[a.s.human].doctrines.pop(); a.open({ k: 'doctrine' }); });
    await mouse.click(5, 350);
    await ui.ok((await ui.state()).modal === 'doctrine', 'A click outside waved the choice of a doctrine away');
  });

  across('读档时坏消息排最前，丢了城的更在前，看过城再回来还在；点一条消息、大事记里的一条，窗口让开，出事的地方露出来；一回合出的事太多，写明还有几条', [SIZE.window, SIZE.phone], { prefs: still }, async (ui) => {
    const s = early();
    const [home, second] = citiesOf(s, s.human);
    const say = (tone: LogEntry['tone'], text: string, tile = -1): LogEntry => ({ turn: s.turn, civ: s.human, tone, text, tile });
    await ui.load({ ...s, log: [...s.log, say('bad', '丢了城', s.cities.find((c) => c.civ !== s.human)!.tile), say('big', '大事')] });
    await ui.ok((await ui.toasts())[0] === '丢了城', `A lost city should come before everything else: ${await ui.toasts()}`);
    s.log.push(say('bad', '坏事', second!.tile), say('info', '小事'), say('good', '好事', home!.tile));
    await ui.load(s);
    await ui.ok((await ui.toasts())[0] === '坏事', `The bad news should come first: ${await ui.toasts()}`);
    await ui.app.evaluate((a, id) => a.focusCity(id), home!.id);
    await ui.press('#city [data-cmd=close]');
    await ui.ok((await ui.toasts())[0] === '坏事', `Looking into a city lost the news: ${await ui.toasts()}`);
    const there = async (tile: number): Promise<boolean> => ui.settle().then(async () => !(await ui.state()).modal && (await ui.where(tile)).clear);
    await ui.press('#toasts .toast');
    await ui.ok(await there(second!.tile) && !(await ui.toasts()).includes('坏事'), 'The message does not lead to the place it is about');
    await ui.app.evaluate((a) => a.command('open', 'codex:log'));
    await ui.page.locator('#modal .log button', { hasText: '好事' }).click();
    await ui.ok(await there(home!.tile), 'The log does not lead to the place it is about');
    // 六座城同一回合完工
    const busy = tidy(played('tranq', 40));
    for (const c of citiesOf(busy, busy.human)) Object.assign(c, { item: { k: 'unit', id: 'scout' }, stock: 900, queue: [{ k: 'project', id: 'storelight' }], energy: 90, awake: true });
    await ui.load(busy);
    const last = await ui.app.evaluateHandle((a) => a.s.log.at(-1));
    await ui.press('#turn .next');
    const [all, more] = await ui.app.evaluate((a, last) => [a.s.log.slice(a.s.log.lastIndexOf(last) + 1).filter((l: any) => l.civ === a.s.human || l.civ === -1).length, document.querySelector('#toasts .more')?.textContent] as const, last);
    await ui.ok(all > 5 && more === `还有 ${all - 5} 条`, `${all} things happened, the last line says: ${more}`);
  });

  across('月志里的「出处」另开一页，这一局还开着', [SIZE.window], () => ({ save: early(), prefs: still }), async (ui) => {
    // 不真的上网：新开的那一页给张白纸；这一页要是被顶掉，就当没这回事，留在原处好报错
    await ui.page.context().route(/^https/, (r) => r.fulfill({ body: '' }));
    await ui.page.route(/^https/, (r) => r.abort('aborted'));
    await ui.app.evaluate((a) => a.command('open', 'codex:true'));
    const [tab] = await Promise.all([ui.page.waitForEvent('popup', { timeout: 5000 }).catch(() => null), ui.page.locator('#modal .facts a').first().click()]);
    await ui.ok(tab && (await ui.state()).modal === 'codex', 'The link to a source takes the place of the game');
  });

  across('右键点去不了的地方、没交战的部族，说得出缘由；「会冻僵」的提示带到那支队伍跟前', [SIZE.laptop], { prefs: still }, async (ui) => {
    const s = early();
    const me = s.civs[s.human]!;
    // 站在别家的边界外头
    const far = Object.keys(NEIGHBORS).map(Number).find((t) => vacant(s, t) && isExplored(me, t) && ownerCiv(s, t) < 0 && NEIGHBORS[t]!.some((x) => ownerCiv(s, x) === 1 && vacant(s, x) && isExplored(me, x)))!;
    const walker = add(s, far);
    const land = NEIGHBORS[far]!.find((x) => ownerCiv(s, x) === 1 && vacant(s, x) && isExplored(me, x))!;
    const other = add(s, NEIGHBORS[far]!.find((x) => ownerCiv(s, x) < 0 && vacant(s, x))!, { civ: 1 });
    const cold = add(s, NEIGHBORS[capitalOf(s, s.human)!.tile]!.find((x) => vacant(s, x))!, { charge: 1, order: 'sleep' });
    await ui.load(s);
    for (const [tile, why] of [[land, '领土'], [other.tile, '宣战']] as const) {
      await ui.app.evaluate((a, id) => a.focusUnit(id), walker.id);
      await ui.place(walker.tile, [700, 330]);
      const { x, y, clear } = await ui.where(tile);
      await ui.ok(clear, 'The place to click is covered');
      await ui.click([x, y], 'right');
      await ui.ok((await ui.toasts())[0]?.includes(why) && (await ui.state()).units.includes(`${walker.id}@${walker.tile}:none`), `Nothing says why the unit stays: ${await ui.toasts()}`);
    }
    s.units.splice(s.units.indexOf(walker), 1);
    await ui.load(s);
    await ui.press('#turn [data-cmd=cold]');
    await ui.settle();
    await ui.ok((await ui.state()).unit === cold.id && (await ui.where(cold.tile)).clear, 'The warning does not lead to the unit that is about to freeze');
  });

  across('「排到后面」是排队，手上的照造；指着一条光路，地图上先画出它怎么走', [SIZE.window], () => ({ save: early(), prefs: still }), async (ui) => {
    const s = early();
    const home = citiesOf(s, s.human).find((c) => c.item?.k === 'link')!;
    await ui.app.evaluate((a, id) => a.focusCity(id), home.id);
    const button = ui.page.locator('#city [data-cmd=enqueue]').first();
    const item = await button.getAttribute('data-arg');
    await button.click();
    const { item: now, queue } = await ui.app.evaluate((a) => a.s.cities.find((c: any) => c.id === a.city));
    await ui.ok(JSON.stringify(now) === JSON.stringify(home.item) && queue.length === home.queue.length + 1 && item!.endsWith(`:${queue.at(-1).id ?? queue.at(-1).to}`), `Queued ${item} behind ${JSON.stringify(home.item)}, got ${JSON.stringify([now, queue])}`);
    await ui.page.locator('#city .pick[data-arg^="link:"]:not([aria-disabled])').first().hover();
    await ui.ok(await ui.app.evaluate((a) => a.linkPath?.length > 1), 'The path of the light is not on the map');
  });
});
