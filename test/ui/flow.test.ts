/** 整局流程：从标题到终幕一路点下来不出错，存档不丢。各条互不相干，同时跑省时间。 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { RULES } from '../../src/content.ts';
import { buildOptions, citiesOf, suggestSites, unitsOf, whyNotFound } from '../../src/engine/index.ts';
import { NEIGHBORS, within } from '../../src/geo.ts';
import type { City, Civ, GameState, Unit } from '../../src/types.ts';
import { KEPT, SITE, SIZE, across, add, chrome, gameHtml, played, quiet, serve, tidy, vacant, type Ui } from './page.ts';

/** 打到一半的局面：有好几座城，见过各家。每次都给一份新的 */
function midway(): GameState {
  const s = tidy(played('tranq', 40));
  assert.ok(!s.winner && citiesOf(s, s.human).length >= 5, 'This seed no longer leads to a game in full swing, pick another');
  return s;
}

/** 眼前能点什么就点什么，排前面的先点：窗口里的，首领的话，选中的队伍，打开的城；都没有，才轮到主按钮 */
const TODO = [
  '#modal [data-cmd=answer]', '#modal [data-cmd=doctrine]', '#modal [data-cmd=research]:not([aria-disabled])', '#modal [data-cmd=close-modal]', '#hint [data-cmd=hint-ok]',
  '#unit [data-cmd=found]:not([aria-disabled])', '#unit [data-cmd=sleep]', '#city:has(.making.empty) .opt:not(.off) .pick', '#city header [data-cmd=close]', '#turn .next',
];
/** 照着点，直到第 until 回合，或者终幕。移过去、按下、抬起一起发出去：一局要点几百下，比 ui.press 快得多 */
async function play(ui: Ui, until = Infinity): Promise<void> {
  for (let turn = 0, clicks = 0; ; clicks++) {
    const now = await ui.page.waitForFunction((list) => {
      const a = (window as any).__app;
      if (a.mode === 'finale') return { turn: Infinity, what: '', x: 0, y: 0 };
      // 刚下过令的队伍马上会让位给下一支，等它一下
      if (a.s.units.some((u: any) => u.id === a.unit && u.order !== 'none')) return null;
      // 人不会点得这么快，别当成连点
      a.tapped = { key: '', of: '', t: -1e9, x: 0, y: 0 };
      for (const what of list) for (const e of document.querySelectorAll(what)) {
        e.scrollIntoView({ block: 'nearest' });
        const r = e.getBoundingClientRect();
        const [x, y] = [r.x + r.width / 2, r.y + r.height / 2];
        // 看得见还不够，得真点得着
        if (r.width && e.contains(document.elementFromPoint(x, y))) return { turn: a.s.turn as number, what, x, y };
      }
      return null;
    }, TODO).then((found) => found.jsonValue(), (e) => ui.ok(false, `Turn ${turn} never ends, there is nothing left to click: ${e}`));
    if (!now || now.turn >= until) return;
    if (now.turn > turn) [turn, clicks] = [now.turn, 0];
    await ui.ok(clicks < 150, `Turn ${turn} never ends, it still asks for ${now.what}`);
    await (ui.touch ? ui.tap([now.x, now.y]) : ui.page.mouse.click(now.x, now.y));
  }
}

describe('整局流程', { concurrency: 4 }, () => {
  across('头一回玩，照着按钮从标题一路点到终幕', [SIZE.desktop, SIZE.phone], { hints: true, prefs: { still: true, auto: true } }, async (ui) => {
    // 开局的种子平时是随机的，这里定死：每次都玩同一局，出了错好复现
    await ui.page.evaluate(() => { Date.now = () => 1; Math.random = () => 0.5; });
    for (const q of [`.tribe[data-arg=${ui.touch ? 'tranq' : 'far'}]`, '[data-cmd=new-game]']) await ui.press(q);
    await play(ui);
    await ui.press('.finale [data-cmd=to-title]');
    await ui.ok(!await ui.box('[data-cmd=continue]'), 'A finished game should not be offered again');
  });

  across('没打完的那局丢不了：旁观别人、误点「新的一局」、刷新网页，回来还能接着玩', [SIZE.desktop], () => ({ save: midway(), prefs: { still: true, auto: true } }), async (ui) => {
    await play(ui, midway().turn + 2);
    const before = await ui.app.evaluate((a) => JSON.stringify(a.s));
    const kept = async (after: string): Promise<void> => {
      const now = await ui.page.evaluate((key) => localStorage.getItem(key), KEPT.save);
      await ui.ok(now === before && await ui.box('[data-cmd=continue]'), `The unfinished game is gone after ${after}`);
    };
    await ui.app.evaluate((a) => a.toTitle());
    for (const q of ['[data-cmd=observe]', '#menu [data-arg=menu]', '#modal [data-cmd=restart]']) await ui.press(q);
    await kept('leaving a watched game');
    await ui.press('[data-cmd=observe]');
    await ui.app.evaluate((a, turn) => { a.s.turn = turn; }, RULES.lastTurn - 1);
    await ui.press('.finale [data-cmd=to-title]');
    await kept('watching a game to the end');
    await ui.page.dblclick('[data-cmd=new-game]');
    await kept('a double click on the new game button');
    await ui.ok(await ui.page.locator('[data-cmd=new-game]', { hasText: '放弃旧局' }).count(), 'The new game button should ask once more');
    await ui.page.reload({ waitUntil: 'commit' });
    await ui.press('[data-cmd=continue]');
    await ui.ok(await ui.page.evaluate(() => JSON.stringify((window as any).__app.s)) === before, 'It came back as a different game');
  });

  across('快进：松开按住的主按钮、按 Esc 都停得下；跳过队伍马上快进，不会半路停下', [SIZE.window], { prefs: { auto: true } }, async (ui) => {
    const save = quiet();
    for (const tile of within(save.cities[0].tile, 2).filter((t) => vacant(save, t)).slice(0, 3)) add(save, tile, { order: 'sleep' });
    /** 等快进停下来，看它又跑了几回合 */
    const ran = async (): Promise<number> => {
      const { turn } = await ui.state();
      await ui.page.waitForSelector('.next:not([data-busy])');
      return (await ui.state()).turn - turn;
    };
    await ui.load(save);
    await ui.page.hover('#turn .next');
    await ui.page.keyboard.press('n');
    await ui.page.mouse.down();
    // 按着的工夫里，界面又翻过一回合
    await ui.page.waitForFunction((turn) => (window as any).__app.s.turn > turn, (await ui.state()).turn);
    await ui.page.mouse.up();
    await ui.ok(!await ran(), 'Releasing the main button did not stop the fast-forward');
    await ui.load(save);
    await ui.page.keyboard.press('n');
    await ui.page.keyboard.press('Escape');
    await ui.ok(!await ran(), 'Esc did not stop the fast-forward');
    for (const u of save.units) u.order = 'none';
    await ui.load(save);
    await ui.press('#turn .next');
    // 跳过之后，过一会儿才轮到下一支：快进抢在它前头
    await Promise.all([ui.page.keyboard.press('Space'), ui.page.keyboard.press('n')]);
    await ui.ok(await ran() > 4, 'The fast-forward stopped half way');
  });

  across('最后一回合连点主按钮，终幕不会被点掉；揭开迷雾看过，还能再来一局', [SIZE.desktop], () => ({ save: { ...midway(), turn: RULES.lastTurn - 1 }, prefs: { still: true } }), async (ui) => {
    await ui.page.dblclick('#turn .next');
    // 来客落地要演几秒，等不及的人会接着点
    await ui.wait(600);
    await ui.page.mouse.down();
    await ui.page.mouse.up();
    await ui.ok((await ui.state()).mode === 'play', 'The extra click cut the landing short');
    await ui.press('.finale [data-cmd=reveal]');
    // 回车平时是「下一步」。胜负已定，就算还有信条没选，也不该弹出那个关不掉的窗口
    await ui.app.evaluate((a) => a.s.civs[a.s.human].doctrines.pop());
    await ui.page.keyboard.press('Enter');
    await ui.ok(!(await ui.state()).modal, 'Enter opened a window after the game was over');
    await ui.press('#turn .next');
    await ui.ok((await ui.state()).mode === 'title', 'The button should lead back to the title');
  });

  test('网页套在不给存储的框里：照样开得了局，菜单里写明存不了档', async () => {
    const page = await (await chrome()).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
    await serve(page, { '/': '<iframe src="/game" sandbox="allow-scripts" width="1000" height="700">', '/game': await gameHtml() });
    await page.goto(SITE, { waitUntil: 'commit' });
    const game = page.frameLocator('iframe');
    for (const q of ['[data-cmd=new-game]', '#unit [data-cmd=found]', '#city .opt:not(.off) .pick', '#turn [data-cmd=end-turn]', '#menu [data-arg=menu]']) await game.locator(q).first().click();
    assert.match(await game.locator('#sky h1').getAttribute('data-tip') ?? '', /第 2 回合/);
    assert.match(await game.locator('#modal .saved').innerText(), /存不了档/);
    assert.deepEqual(errors, [], 'The page threw errors');
    await page.close();
  });

  across('字体站一直没回音：几秒内照样进标题页', [SIZE.desktop], { stall: true, prefs: { still: true } }, async (ui) => {
    const [ms, waiting] = await ui.page.evaluate(() => [performance.now(), [...document.querySelectorAll('link')].some((l) => l.rel === 'stylesheet' && !l.sheet)] as const);
    await ui.ok(waiting && ms < 15e3, `The title took ${ms} ms, the stylesheet ${waiting ? 'never came' : 'came, so this proves nothing'}`);
  });

  across('显卡断开又连上：地图自己画得回来', [SIZE.window], () => ({ save: midway(), prefs: { still: true }, draw: true }), async (ui) => {
    const shot = (): Promise<Buffer> => ui.settle().then(() => ui.page.screenshot({ clip: { x: 350, y: 220, width: 300, height: 260 } }));
    const before = await shot();
    const gpu = await ui.page.evaluateHandle(() => document.querySelector<HTMLCanvasElement>('#terrain')!.getContext('webgl2')!.getExtension('WEBGL_lose_context')!);
    await gpu.evaluate((x) => x.loseContext());
    await ui.page.waitForFunction(() => (window as any).__app.terrain.lost);
    await ui.ok(!before.equals(await shot()), 'The map should be blank without a graphics context');
    await gpu.evaluate((x) => x.restoreContext());
    await ui.page.waitForFunction(() => !(window as any).__app.terrain.lost);
    await ui.ok(before.equals(await shot()), 'The map did not come back');
  });

  across('求见的部族亡了，主按钮不再说「有人求见」；开着的城在别人的回合里丢了，抽屉跟着收起', [SIZE.desktop], { prefs: { still: true } }, async (ui) => {
    const s = midway();
    const [foe, gone] = s.civs.filter((c) => !c.human) as [Civ, Civ];
    gone.alive = false;
    s.offers = [{ from: gone.id, to: s.human, kind: 'covenant' }];
    // 这座城只剩一口气，六面都是敌人
    const town = Object.assign(citiesOf(s, s.human).at(-1)!, { hp: 1, buildings: [] });
    s.units = NEIGHBORS[town.tile]!.map((tile) => ({ id: s.nextId++, type: 'ironguard', civ: foe.id, tile, hp: 100, mp: 2, charge: 6, gourd: false, dug: 0, order: 'none', goto: -1 }));
    for (const r of s.relations.flat()) Object.assign(r, { met: true, war: true, covenant: false });
    await ui.load(s);
    await ui.app.evaluate((a, id) => a.focusCity(id), town.id);
    await ui.press('#turn .next');
    const now = await ui.state();
    await ui.ok(now.turn > s.turn, 'The main button waits for a tribe that is no more');
    await ui.ok(now.cities < citiesOf(s, s.human).length, 'The city should have fallen');
    await ui.ok(!await ui.box('#city'), 'The drawer still shows a city that is not ours');
  });

  across('城名里写了尖括号：用到城名的地方都照原样显示', [SIZE.desktop], { prefs: { still: true } }, async (ui) => {
    const s = midway();
    for (const c of s.cities) c.name = '<u>k</u>';
    // 首都丢给了交战的一家，另一座归了相安无事的一家；剩下的一座没事做，一座忙着架光路，还等着发射奔蓝舟
    const [lost, given, ...ours] = citiesOf(s, s.human) as [City, City, ...City[]];
    [lost.civ, given.civ] = s.civs.filter((c) => !c.human).map((c) => c.id) as [number, number];
    for (const [a, row] of s.relations.entries()) for (const [b, r] of row.entries()) Object.assign(r, { met: true, war: a === lost.civ || b === lost.civ, covenant: false });
    s.links = [];
    // 架光路的那座，得够得着别的城，可造的单子里才写着城名
    const home = ours.find((c) => buildOptions(s, c).some((o) => o.item.k === 'link'))!;
    const [idle, spare] = ours.filter((c) => c !== home) as [City, City];
    s.civs[s.human]!.arkBuilt = true;
    Object.assign(idle, { item: null, queue: [] });
    Object.assign(home, { item: { k: 'link', to: idle.id }, queue: [{ k: 'link', to: spare.id }], buildings: ['massdriver'] });
    s.log.push({ turn: s.turn, civ: s.human, tone: 'bad', text: '「<u>k</u>」出了事', tile: home.tile });
    const [walker, fighter, settler] = unitsOf(s, s.human) as [Unit, Unit, Unit];
    Object.assign(walker, { tile: home.tile, order: 'goto', goto: idle.tile });
    Object.assign(fighter, { tile: NEIGHBORS[lost.tile]![0], type: 'ironguard', mp: 2, charge: 6 });
    Object.assign(settler, { tile: within(given.tile, 4).find((t) => !whyNotFound(s, s.human, t)), type: 'settler', mp: 2 });
    // 首领只剩「首都丢了」那一句没说过，城名就写在里面
    await ui.app.evaluate((a) => a.hintSeen.delete('fallen'));
    await ui.load(s);
    const wrong: string[] = [];
    for (const [when, unit, method, arg, ...where] of [
      ['at first sight', -1, 'pick', {}, '#toasts', '#hint', '#turn .next'],
      ['in an open city', -1, 'focusCity', home.id, '#city h2', '#city .now', '#city .queue', '#city .opts'],
      ['with a unit on its way', walker.id, 'setHover', -1, '#unit h3', '#unit .odds'],
      ['before an attack', fighter.id, 'setHover', lost.tile, '#unit .odds', '#tile .foe'],
      ['while settling', settler.id, 'setHover', suggestSites(s, s.human, settler.tile)[0], '#unit .odds', '#tile .resline'],
      // 四条路里，奔蓝（第二张卡）说到从哪座城发射，征服（第三张）列出各家首都
      ['among the victories', -1, 'open', { k: 'victory' }, '#modal .card:nth-child(2)', '#modal .card:nth-child(3)'],
      ['in the log', -1, 'open', { k: 'codex', tab: 'log' }, '#modal .log'],
    ] as [string, number, string, unknown, ...string[]][]) {
      await ui.app.evaluate((a, [unit, method, arg]) => (a.pick({ unit }), a[method](arg)), [unit, method, arg] as const);
      wrong.push(...await ui.page.evaluate(([when, where]) => where.filter((q) => {
        const all = [...document.querySelectorAll<HTMLElement>(q)];
        return all.some((e) => e.querySelector('u')) || !all.some((e) => e.offsetHeight && e.innerText.includes('<u>k</u>'));
      }).map((q) => `${q} ${when} ${document.querySelector(`${q} u`) ? 'takes it for markup' : 'has no city name at all'}`), [when, where] as const));
    }
    await ui.ok(!wrong.length, `The city name does not show as written: ${wrong.join(', ')}`);
  });
});
