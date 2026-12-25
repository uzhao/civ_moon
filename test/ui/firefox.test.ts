/** 换 Firefox 也玩得了：从标题开局，开几个窗口，过十来个回合，滚轮、拖动，刷新后接着玩，全程不报错。 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { firefox } from 'playwright';
import { SITE, SIZE, Ui, gameHtml, serve } from './page.ts';

const [width, height] = SIZE.laptop;
/** 平常装的 Firefox 在哪：先沿着 PATH 找，再看 macOS 和 Windows 惯常放的地方 */
const executablePath = [
  ...(process.env.PATH ?? '').split(path.delimiter).map((dir) => path.join(dir, 'firefox')),
  '/Applications/Firefox.app/Contents/MacOS/firefox',
  path.join(process.env.ProgramFiles ?? '', 'Mozilla Firefox/firefox.exe'),
].find((file) => existsSync(file));

test('Firefox 里从标题玩过十来个回合，刷新后接着玩', { skip: !executablePath && 'Firefox is not installed' }, async () => {
  // 写明这个频道，开的才是平常装的那个。进程和临时的配置目录，关的时候 playwright 会收走
  const browser = await firefox.launch({ channel: 'moz-firefox', executablePath });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
    await serve(page, { '/': await gameHtml() });
    const enter = async (): Promise<Ui> => {
      await page.waitForFunction(() => '__app' in window && !document.querySelector('#boot'));
      return new Ui(page, await page.evaluateHandle(() => (window as any).__app), SIZE.laptop, false, errors);
    };
    await page.goto(SITE, { waitUntil: 'commit' });
    let ui = await enter();
    // 开局的种子平时是随机的，这里定死：每次都玩同一局，出了错好复现
    await page.evaluate(() => { Date.now = () => 1; Math.random = () => 0.5; });
    for (const q of ['[data-cmd=new-game]', '#unit [data-cmd=found]', '#city .opt:not(.off) .pick', '#city [data-cmd=close]']) await ui.press(q);
    for (const k of ['tech', 'diplo', 'victory', 'codex:how', 'menu']) for (const q of [`#menu [data-arg="${k}"]`, '#modal [data-cmd=close-modal]']) await ui.press(q);
    for (let i = 0; i < 40 && (await ui.state()).turn < 12; i++) {
      await page.keyboard.press('Shift+Enter');
      // 有人求见、要选信条的时候，先得办了才过得去；答复过别人，窗口还开着，要自己关
      for (const q of ['#modal [data-cmd=answer]', '#modal [data-cmd=doctrine]', '#modal [data-cmd=close-modal]']) if (await ui.box(q)) await ui.press(q);
    }
    await ui.ok((await ui.state()).turn === 12, 'Some turn before the twelfth never ends');
    const cam = (): Promise<{ scale: number; x: number }> => ui.app.evaluate(({ cam }) => ({ scale: cam.scale, x: cam.x }));
    const { scale } = await cam();
    await ui.point([700, 300]);
    await page.mouse.wheel(0, 300);
    await page.waitForFunction((k) => (window as any).__app.cam.scale < k, scale);
    const { x } = await cam();
    await page.mouse.down();
    await page.mouse.move(500, 340, { steps: 4 });
    await page.mouse.up();
    await ui.ok((await cam()).x !== x, 'Dragging did not move the map');
    await page.reload({ waitUntil: 'commit' });
    ui = await enter();
    await ui.press('[data-cmd=continue]');
    await ui.ok((await ui.state()).turn === 12, 'The game did not come back after a reload');
    await ui.close();
  } finally {
    await browser.close();
  }
});
