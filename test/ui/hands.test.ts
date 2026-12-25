/** 手上的动作：手抖一点仍算点，拖出去松手不粘住，该缩放的缩放，说明看得全。各条互不相干，同时跑省时间。 */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { citiesOf } from '../../src/engine/index.ts';
import { N, WORLD_W } from '../../src/geo.ts';
import { KEPT, SITE, SIZE, across, chrome, gameHtml, played, serve, tidy, type Ui } from './page.ts';

const open = { save: tidy(played('tranq', 40)), prefs: { still: true } };
const view = (ui: Ui): Promise<string> => ui.settle().then(() => ui.app.evaluate(({ cam }) => [cam.x, cam.y, cam.scale].map((v) => v.toFixed(4)).join()));
/** 页面里装个耳朵：记下某种事件最后一回有没有被拦下，不让浏览器照自己的规矩办 */
const listen = (ui: Ui, type: string): Promise<void> => ui.page.evaluate((type) => {
  addEventListener(type, (e) => { (window as any).testStopped = e.defaultPrevented; });
}, type);
const stopped = (ui: Ui): Promise<boolean> => ui.page.evaluate(() => (window as any).testStopped);

describe('手上的动作', { concurrency: 3 }, () => {
  across('鼠标：点的时候手抖几个像素仍算点；拖到面板上才松手，地图不会粘在鼠标上', [SIZE.laptop], open, async (ui) => {
    const { mouse } = ui.page;
    const [x, y] = [760, 330];
    const tile = await ui.tileAt([x, y]);
    await ui.point([x, y]);
    await mouse.down();
    await mouse.move(x + 3, y + 2);
    await mouse.up();
    await ui.ok((await ui.state()).tile === tile, `A click with a trembling hand on tile ${tile} got lost`);
    const [left, top, right, bottom] = (await ui.box('#sky'))!;
    await mouse.down();
    await mouse.move((left + right) / 2, (top + bottom) / 2, { steps: 6 });
    await mouse.up();
    await mouse.move(x, y, { steps: 3 });
    const before = await view(ui);
    await mouse.move(x + 120, y + 60, { steps: 4 });
    await ui.ok(await view(ui) === before, 'The map still follows the mouse after the button went up over a panel');
  });

  across('滚轮：鼠标底下的那一点不动；按着 Ctrl 滚只缩放地图，右键也不弹浏览器自己的菜单', [SIZE.laptop], open, async (ui) => {
    const at = [900, 260] as const;
    const under = (): Promise<number[]> => ui.app.evaluate((a, [x, y]) => a.cam.toWorld(x, y), at);
    await ui.point(at);
    const [before, was] = [await under(), await ui.app.evaluate((a) => a.cam.scale)];
    await ui.page.mouse.wheel(0, -300);
    await ui.page.waitForFunction(([a, was]) => a.cam.scale > was, [ui.app, was] as const);
    const now = await under();
    await ui.ok(Math.hypot(now[0]! - before[0]!, now[1]! - before[1]!) < 0.05, `The place under the mouse went from ${before} to ${now}`);
    await listen(ui, 'wheel');
    await ui.page.keyboard.down('Control');
    await ui.page.mouse.wheel(0, -100);
    await ui.page.keyboard.up('Control');
    await ui.page.waitForFunction(() => 'testStopped' in window);
    await ui.ok(await stopped(ui), 'Ctrl and the wheel zoom the whole page');
    await listen(ui, 'contextmenu');
    await ui.click(at, 'right');
    await ui.ok(await stopped(ui), 'The right button brings up the menu of the browser');
  });

  across('拖到南北两头、缩到最小，屏幕上始终大半是月面', [SIZE.laptop], open, async (ui) => {
    const [w, h] = ui.size;
    for (const [way, tile] of [[1, 0], [-1, N - 1]] as const) {
      for (let i = 0; i < 4; i++) {
        await ui.point([760, h / 2 - way * 200]);
        await ui.page.mouse.down();
        await ui.page.mouse.move(760, h / 2 + way * 200, { steps: 3 });
        await ui.page.mouse.up();
      }
      const { y } = await ui.where(tile);
      await ui.ok(way > 0 ? y < h * 0.4 : y > h * 0.6, `The map ends at ${y} of ${h}, all black beyond`);
    }
    for (let i = 0; i < 12; i++) await ui.page.mouse.wheel(0, 400);
    await ui.wait(200);
    const wide = await ui.app.evaluate((a, W) => a.cam.scale * W, WORLD_W);
    await ui.ok(wide >= w - 1, `The whole moon is ${wide} px wide on a screen of ${w}`);
  });

  across('手指：拖得动地图，两指张开就放大，点一下带说明的字出说明', [SIZE.phone, SIZE.wide], open, async (ui) => {
    const [w, h] = ui.size;
    const at = [w * 0.6, h * 0.6] as const;
    // 横竖都要试：浏览器可能只抢走其中一个方向，拿去滚页面
    for (const [dx, dy] of [[-90, 0], [0, -90]] as const) {
      const tile = await ui.tileAt(at);
      const from = await ui.where(tile);
      await ui.swipe(at, [at[0] + dx, at[1] + dy]);
      await ui.settle();
      const to = await ui.where(tile);
      await ui.ok(Math.hypot(to.x - from.x - dx, to.y - from.y - dy) < 12, `The map moved by ${to.x - from.x},${to.y - from.y}, the finger by ${dx},${dy}`);
    }
    const scale = (): Promise<number> => ui.app.evaluate((a) => a.cam.scale);
    const was = await scale();
    await ui.down([w * 0.45, at[1]], [w * 0.55, at[1]]);
    for (let d = 0.05; d < 0.2; d += 0.05) await ui.move([w * (0.45 - d), at[1]], [w * (0.55 + d), at[1]]);
    await ui.up();
    await ui.ok(await scale() > was * 1.2, `Spreading two fingers took the scale from ${was} to ${await scale()}`);
    await ui.press('#sky h1');
    await ui.ok((await ui.tip()).includes('回合'), 'A tap on the date explains nothing');
    // 按住不放时系统会来要菜单，自动操作的浏览器里它不来，替它问一声
    await ui.ok(await ui.page.$eval('#sky h1', (e) => !e.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))), 'Holding a finger on the date brings up the menu of the system');
  });

  test('手指在面板上横着划一下，浏览器不会当成「后退」，把整局关掉', { concurrency: 2 }, async (t) => {
    const shell = '<meta name="viewport" content="width=device-width"><style>body { margin: 0 } iframe { display: block; border: 0; width: 100%; height: 100vh }</style><iframe src="/game"></iframe>';
    // 成品多半套在别人的网页里，两种开法都要试：在框里，划不动的那一下会交给外面那一页
    await Promise.all([false, true].flatMap((framed) => [SIZE.phone, [1366, 768] as const].map(([width, height]) => t.test(`${framed ? '套在别人的网页里' : '单独打开'} ${width}×${height}`, async () => {
      const page = await (await chrome()).newPage({ viewport: { width, height }, hasTouch: true, isMobile: true });
      const html = await gameHtml();
      await serve(page, framed ? { '/': shell, '/game': html } : { '/': html });
      await page.addInitScript((key) => localStorage.setItem(key, '{"mute":true,"still":true}'), KEPT.prefs);
      await page.goto(SITE, { waitUntil: 'commit' });
      const game = framed ? (await (await page.waitForSelector('iframe')).contentFrame())! : page.mainFrame();
      await game.locator('[data-cmd=new-game]').waitFor();
      // 软件渲染一帧要上百毫秒，手势跟着拖慢；这里只看手势，就不画了
      await game.evaluate(() => { const { terrain } = (window as any).__app; terrain.draw = terrain.drawGlobe = () => {}; });
      let left = '';
      page.on('framenavigated', (f) => { if (f === page.mainFrame()) left = f.url(); });
      const cdp = await page.context().newCDPSession(page);
      const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', touchPoints: { x: number; y: number }[]): Promise<unknown> => cdp.send('Input.dispatchTouchEvent', { type, touchPoints }).catch(() => {});
      for (const [what, arg, panel] of [['', '', '#screen'], ['new-game', '', '#sky'], ['open', 'menu', '#modal .sheet'], ['open', 'tech', '#modal .tree'], ['close-modal', '', '#unit'], ['found', '', '#city']] as const) {
        await game.evaluate(([what, arg]) => (window as any).__app.command(what, arg), [what, arg] as const);
        const box = (await game.locator(panel).boundingBox())!;
        const y = box.y + Math.min(box.height, height - box.y) / 2;
        const swipe = async (from: number, by: number): Promise<void> => {
          await send('touchStart', [{ x: from, y }]);
          for (let d = 1; d <= 6; d++) await send('touchMove', [{ x: from + (by * d) / 6, y }]);
          await send('touchEnd', []);
          await page.waitForTimeout(500);
          assert.equal(left, '', `A swipe across ${panel} took the browser back`);
        };
        const [near, far] = [box.x + 12, box.x + Math.min(box.width, width) - 20];
        // 划一下没事不算数：在框里，常常是接着的第二下才退回去
        await swipe(near, 300);
        await swipe(near, 300);
        if (panel !== '#modal .tree') continue;
        // 科技树比手机宽，本来就要横着划着看：往右翻得动，翻得回来，翻到头再划也不退回
        const [at, room] = [() => game.locator(panel).evaluate((e) => e.scrollLeft), await game.locator(panel).evaluate((e) => e.scrollWidth - e.clientWidth)];
        await swipe(far, -300);
        assert.equal(await at() > 0, room > 0, `Swiping left moved the tree to ${await at()} of ${room}`);
        // 点开一项，窗口重画，树还停在原处，也还翻得动
        await game.evaluate(() => { const a = (window as any).__app; a.command('tech-focus', (document.querySelectorAll('#modal .tech')[7] as HTMLElement).dataset.arg); });
        for (let i = 0; i < 4 && await at() > 0; i++) await swipe(near, 300);
        assert.equal(await at(), 0, 'The tree does not swipe back to its left edge');
        await swipe(near, 300);
        await swipe(near, 300);
      }
      await page.context().close();
    }))));
  });

  across('说明从不伸出屏幕，靠边的、顶上的也一样', [SIZE.laptop, SIZE.phone], open, async (ui) => {
    await ui.select(() => true);
    let tried = 0;
    // 鼠标是停上去，手指是按住不放。选中的队伍、右上角的菜单、左上角的天象，都在屏幕边上
    for (const e of await ui.page.locator('#hud [data-tip]:visible').all()) {
      const { x, y, width, height } = (await e.boundingBox())!;
      const at = [x + width / 2, y + height / 2] as const;
      await (ui.touch ? ui.down(at) : ui.point(at));
      await ui.page.locator('#tip').waitFor({ timeout: 5000 });
      await ui.ok(!(await ui.outside('#tip')).length, `"${await ui.tip()}" runs off the screen: ${await ui.box('#tip')}`);
      if (ui.touch) await ui.up();
      tried++;
    }
    await ui.ok(tried > 8, `Only ${tried} things to explain`);
  });

  across('高分屏：地图上的城画在它该在的地方，地形跟格子对得上', [SIZE.phone, SIZE.laptop], { ...open, dpr: 2 }, async (ui) => {
    const [width, height] = ui.size;
    const home = citiesOf(open.save, open.save.human)[0]!;
    await ui.place(home.tile, [width / 2, height / 2]);
    const name = await ui.whereWritten(home.name);
    const { x, y } = await ui.where(home.tile);
    await ui.ok(name && Math.hypot(name[0] - x, name[1] - y) < 90, `The city is at ${x},${y}, its name at ${name}`);
    // 地形照多大画的，画的时候才知道
    const land = await ui.app.evaluate((a) => new Promise<number>((done) => {
      a.terrain.draw = (v: any) => done((v.scale * innerWidth) / a.glCanvas.width);
      a.drawn = '';
    }));
    await ui.ok(Math.abs(land - await ui.app.evaluate((a) => a.cam.scale)) < 0.01, `The ground is drawn at the scale of ${land}`);
  });
});
