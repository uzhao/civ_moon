/** 开局与存档：标题页选什么，开出来就是什么；存档旧了、坏了也开得了新局；关掉的声音、听过的话，刷新以后还记得。 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { DIFFICULTY, TRIBES } from '../../src/content.ts';
import { bundle } from '../../tools/build.ts';
import { KEPT, SITE, SIZE, across, chrome, gameHtml, played, serve, type Ui } from './page.ts';

/** 重开网页，像玩家刷新那样。kept：趁刷新以前改掉浏览器里存着的东西。往后 ui.app 就作废了，只能看网页 */
async function reopen(ui: Ui, kept: Record<string, string> = {}): Promise<void> {
  await ui.page.evaluate((kv) => { for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v); }, kept);
  await ui.page.reload({ waitUntil: 'commit' });
  await ui.page.waitForFunction(() => '__app' in window && !document.querySelector('#boot'));
}

describe('开局与存档', { concurrency: 4 }, () => {
  across('标题页选了哪个部族、哪档难度，开出来就是那样', [SIZE.window, SIZE.phone], {}, async (ui) => {
    for (const [i, tribe] of TRIBES.entries()) {
      const difficulty = (i + 1) % DIFFICULTY.length;
      for (const q of [`[data-cmd=pick-tribe][data-arg=${tribe}]`, `[data-cmd=pick-diff][data-arg="${difficulty}"]`, '[data-cmd=new-game]']) await ui.press(q);
      const got = await ui.app.evaluate(({ s }) => [s.civs[s.human].tribe, s.difficulty]);
      await ui.ok(`${got}` === `${[tribe, difficulty]}`, `Picked ${tribe} and difficulty ${difficulty}, got ${got}`);
      await ui.app.evaluate((a, key) => (localStorage.removeItem(key), a.toTitle()), KEPT.save);
    }
  });

  across('标题页：开始的按钮就在第一屏，不用往下滚', [SIZE.small, SIZE.phone, SIZE.window, SIZE.laptop], {}, async (ui) => {
    await ui.page.evaluate(() => { for (const e of document.querySelectorAll('#screen, #screen *')) e.scrollTop = 0; });
    const [, , , bottom] = (await ui.box('[data-cmd=new-game]'))!;
    await ui.ok(bottom <= ui.size[1], `The button to start is ${Math.round(bottom - ui.size[1])} px below the first screen`);
  });

  across('存档是旧版留下的、写到一半断了、连设置都坏了：标题页照样打得开，开得了新局', [SIZE.window], {}, async (ui) => {
    const old = played('tranq', 12);
    for (const [what, save] of [['An old save', JSON.stringify({ ...old, v: old.v - 1 })], ['Half a save', JSON.stringify(old).slice(0, 9000)]] as const) {
      await reopen(ui, { [KEPT.save]: save, [KEPT.prefs]: '{"mute":tr', [KEPT.hints]: '["fou' });
      await ui.ok(!await ui.box('[data-cmd=continue]'), `${what} is offered to play on`);
      await ui.press('[data-cmd=new-game]');
      await ui.ok(await ui.box('#unit [data-cmd=found]'), `${what} keeps a new game from starting`);
    }
  });

  across('改过的设置、关掉的声音、点过「知道了」的话，刷新以后还记得', [SIZE.window], () => ({ save: played('tranq', 1), hints: true }), async (ui) => {
    const heard = await ui.page.locator('#hint').innerText();
    for (const q of ['#hint [data-cmd=hint-ok]', '#menu [data-arg=menu]', '#modal [data-arg=yields]']) await ui.press(q);
    /** 菜单里每个开关开着没有，标题栏上的喇叭划没划掉 */
    const all = (): Promise<string> => ui.page.evaluate(() => [...document.querySelectorAll('#modal .switch, #menu [data-cmd=mute]')].map((e) => e.ariaChecked ?? (e as HTMLElement).dataset.tip).join());
    const before = await all();
    await reopen(ui);
    for (const q of ['[data-cmd=continue]', '#menu [data-arg=menu]']) await ui.press(q);
    await ui.ok(before.includes('打开声音') && await all() === before, `The switches were ${before}, now they are ${await all()}`);
    await ui.ok(heard && await ui.page.locator('#hint').innerText() !== heard, 'The chief says the same thing all over again');
  });

  test('正式版（发出去的那一份，没有调试接口）照样打得开、开得了局', async () => {
    const page = await (await chrome()).newPage();
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
    await serve(page, { '/': await bundle() });
    await page.goto(SITE, { waitUntil: 'commit' });
    for (const q of ['[data-cmd=new-game]', '#unit [data-cmd=found]', '#city .opt:not(.off) .pick', '#turn [data-cmd=end-turn]']) await page.locator(q).first().click({ timeout: 15e3 });
    assert.match(await page.locator('#sky h1').getAttribute('data-tip') ?? '', /第 2 回合/);
    assert.ok(!await page.evaluate(() => '__app' in window), 'The debug hook is still in the page that players get');
    assert.deepEqual(errors, [], 'The page threw errors');
    await page.close();
  });

  test('网页挂在会换新版的地方：新版换上来，接着刚才那一回合玩；存档格式变了，就回标题页', async () => {
    const page = await (await chrome()).newPage();
    await serve(page, { '/': await gameHtml() });
    // 那地方管两样：新版换上来时把留着的局面交给它，换下去以前问旧版要局面
    await page.addInitScript(() => { Object.assign(window, { claude: { hot: { ready: (f: unknown) => { Object.assign(window, { testStart: f }); }, snapshot: (f: unknown) => { Object.assign(window, { testKeep: f }); } } } }); });
    const swap = async (data: unknown): Promise<void> => {
      await page.goto(SITE, { waitUntil: 'commit' });
      await page.waitForFunction(() => 'testStart' in window);
      await page.evaluate((data) => (window as any).testStart(data), data);
      await page.waitForFunction(() => 'testKeep' in window);
    };
    const old = played('tranq', 12);
    await swap({ save: old });
    assert.match(await page.locator('#sky h1').getAttribute('data-tip', { timeout: 15e3 }) ?? '', /第 12 回合/);
    assert.equal(await page.evaluate(() => (window as any).testKeep().save.turn), 12, 'The old page keeps nothing for the new one');
    await swap({ save: { ...old, v: old.v - 1 } });
    await page.locator('[data-cmd=new-game]').waitFor({ timeout: 15e3 });
    await page.close();
  });

  test('系统里开了「减少动态效果」，头一回打开就照办', async () => {
    const page = await (await chrome()).newPage({ reducedMotion: 'reduce' });
    await serve(page, { '/': await gameHtml() });
    await page.goto(SITE, { waitUntil: 'commit' });
    for (const q of ['[data-cmd=new-game]', '#menu [data-arg=menu]']) await page.locator(q).click({ timeout: 15e3 });
    assert.equal(await page.locator('#modal [data-arg=still]').getAttribute('aria-checked'), 'true', 'Everything still moves');
    await page.close();
  });

  test('浏览器画不了三维：说清楚为什么打不开，不停在加载画面上', async () => {
    const page = await (await chrome()).newPage();
    await serve(page, { '/': await gameHtml() });
    await page.addInitScript(() => {
      const real = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, kind: string, ...rest: unknown[]) { return kind === 'webgl2' ? null : Reflect.apply(real, this, [kind, ...rest]); } as typeof real;
    });
    await page.goto(SITE, { waitUntil: 'commit' });
    await page.locator('#boot', { hasText: 'WebGL2' }).waitFor({ timeout: 15e3 });
    await page.close();
  });
});
