/** 版式：各种屏幕上，面板不互相压、不出屏，要看的东西露得出来，字看得清。 */
import { test } from 'node:test';
import type { GameState } from '../../src/types.ts';
import { TRIBES } from '../../src/content.ts';
import { buildOptions, capitalOf, citiesOf, frostIn, isEndless, unitsOf } from '../../src/engine/index.ts';
import { N } from '../../src/geo.ts';
import { HINTS } from '../../src/ui/hints.ts';
import { SIZE, Ui, played, rerun, tidy, type Size } from './page.ts';

const PANELS = ['#sky', '#menu', '#hint', '#toasts > *', '#unit', '#city', '#turn > .next'];
const SMALL = '#turn .turn-more .btn';
const WINDOWS = [{ k: 'tech', focus: null }, { k: 'diplo' }, { k: 'victory' }, { k: 'menu' }, { k: 'doctrine' }, ...['how', 'land', 'true', 'log', 'credit'].map((tab) => ({ k: 'codex', tab }))];
/** 各个窗口里能滚的几块 */
const AREAS: Record<string, string[]> = { tech: ['.tree', '.techs aside'], diplo: ['.civs'], victory: ['.scroll'], codex: ['.scroll'], menu: [], doctrine: [] };

const pages: Record<string, Promise<Ui>> = {};
/** 同一件事在几种屏幕上各看一遍。一种尺寸只开一页，几条检查接着用：开一页要两三秒，换个局面只要零点一秒 */
const on = (name: string, sizes: readonly Size[], body: (ui: Ui) => Promise<void>): void => {
  const open = (size: Size): Promise<Ui> => (pages[size.join()] ??= Ui.open(size, { prefs: { still: true } }).catch((e) => { delete pages[size.join()]; throw e; }));
  test(name, { concurrency: 3 }, async (t) => {
    await Promise.all(sizes.map((size) => t.test(size.join('×'), async () => {
      const ui = await open(size);
      ui.again = rerun(t);
      await body(ui);
      await ui.clean();
    })));
  });
};
/** 换一个局面。talk：首领还有话要说，要占一块地方。bad：弹出来的三条消息里有一条坏的，它会自己排到最前 */
const show = async (ui: Ui, s: GameState, { talk = false, bad = true } = {}): Promise<void> => {
  const line = (tone: 'info' | 'good' | 'bad', text: string) => ({ turn: s.turn, civ: s.human, tone, text, tile: 0 });
  s.log.push(line('info', '「晨曦」多了一支掷石手'), line('info', '「晨曦」建成了集光塔'), bad ? line('bad', '无帆者洗劫了「群星」，偷走 9 光，拐走 1 人') : line('good', '研究出了「真空热解」'));
  await ui.app.evaluate((a, seen) => { a.hintSeen = new Set(seen); }, talk ? [] : HINTS.map((h) => h.id));
  await ui.load(s);
};
/** 直接叫 App 做一件事：选中队伍 focusUnit，打开城 focusCity，打开窗口 open */
const call = (ui: Ui, how: string, what: unknown): Promise<void> => ui.app.evaluate((a, [how, what]) => a[how](what), [how, what] as const);
/** 挨个看四角（往里缩 4 像素）和正中，点上去是不是都是它自己。roll：先把它滚到眼前再看 */
const probe = (ui: Ui, selector: string, roll = false): Promise<{ text: string; bare: boolean }[]> =>
  ui.page.$$eval(selector, (list, roll) => list.filter((e) => e.getClientRects().length).map((e) => {
    if (roll) e.scrollIntoView({ block: 'center', inline: 'center' });
    // 窗体自己是滚不动的，被上面这一句带偏了就拨回来
    e.closest('.sheet')?.scrollTo(0, 0);
    const { left, top, width, height } = e.getBoundingClientRect();
    const spots = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]].map(([x, y]) => [left + 4 + (width - 8) * x!, top + 4 + (height - 8) * y!]);
    return { text: (e as HTMLElement).innerText || e.outerHTML.slice(0, 90), bare: spots.every(([x, y]) => e.contains(document.elementFromPoint(x!, y!))) };
  }), roll);
/** 在 area 里一把一把地滚，触屏用手指，否则用滚轮。button 整个露出来就停；不给 button，就要滚到头 */
const scroll = async (ui: Ui, area: string, button = ''): Promise<boolean> => {
  const [left, top, right, bottom] = (await ui.box(area))!;
  const [x, y] = [(left + right) / 2, (top + bottom) / 2];
  if (!ui.touch) await ui.page.mouse.move(x, y);
  for (let i = 0; i < 40; i++) {
    if (button && (await probe(ui, button)).some((b) => b.bare)) return true;
    const [dx, dy] = await ui.page.$eval(area, (e) => [e.scrollWidth - e.clientWidth - e.scrollLeft, e.scrollHeight - e.clientHeight - e.scrollTop] as const);
    // 刚才还没露出来，可能是最后一把还没滑停：到头了再看一眼
    if (dx < 4 && dy < 4) return !button || (await probe(ui, button)).some((b) => b.bare);
    const [w, h] = dy < 4 ? [right - left - 24, 0] : [0, bottom - top - 24];
    if (ui.touch) await ui.swipe([x + w / 2, y + h / 2], [x - w / 2, y - h / 2], 2);
    else await ui.page.mouse.wheel(w, h).then(() => ui.settle());
  }
  return false;
};
/** 换上一种天色，把每一段字和它底下的颜色比一比，返回看不清的。算法和及格线照网页无障碍的通行标准（WCAG 的 AA 一级）：小字 4.5，大字 3 */
const faint = (ui: Ui, selector: string, sky: string): Promise<string[]> => ui.page.$$eval(selector, (list, sky) => {
  document.documentElement.dataset.sky = sky;
  // 颜色都先乘上不透明度，叠起来就是一次加法
  const parse = (css: string): number[] => {
    const [r = 0, g = 0, b = 0, a = 1] = (css.match(/[\d.]+/g) ?? [0, 0, 0, 0]).map(Number);
    return [r * a, g * a, b * a, a];
  };
  const over = (top: number[], under: number[]): number[] => top.map((v, i) => v + under[i]! * (1 - top[3]!));
  const gray = ([r, g, b]: number[]): number => 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  const light = (c: number[]): number => gray(c.map((v) => (v < 10 ? v / 3295 : ((v / 255 + 0.055) / 1.055) ** 2.4))) + 0.05;
  const contrast = ([a, b]: number[][]): number => Math.max(light(a!) / light(b!), light(b!) / light(a!));
  return list.flatMap((el) => {
    const text = [...el.childNodes].map((n) => (n.nodeType === 3 ? n.textContent : '')).join('').trim();
    if (!text || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return [];
    const css = getComputedStyle(el);
    // 图里的字描着一道底色的边，跟那道边比
    let pair = (el instanceof SVGElement ? [css.fill, css.stroke] : [css.color, 'none']).map(parse);
    for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
      const { backgroundColor, opacity, filter } = getComputedStyle(e);
      // 快进中的主按钮褪了色，每种颜色都往灰里靠
      const keep = Number(/saturate\((.+?)\)/.exec(filter)?.[1] ?? 1);
      pair = pair.map((c) => over(c, parse(backgroundColor))).map((c) => c.map((v, i) => (i < 3 ? gray(c) + keep * (v - gray(c)) : v) * +opacity));
    }
    // 底下没垫满的，透出来的可能是亮地，也可能是黑地
    const ratio = Math.min(...[150, 20].map((v) => contrast(pair.map((c) => over(c, [v, v, v, 1])))));
    // 大字放宽到 3；灰掉的按钮本来就该淡一些，也按 3。主按钮不放宽
    const easy = !el.closest('.next') && (parseFloat(css.fontSize) >= (+css.fontWeight >= 700 ? 18.66 : 24) || el.closest('.btn[aria-disabled=true]'));
    return ratio < (easy ? 3 : 4.5) ? [`${sky} "${text}" ${ratio.toFixed(2)}`] : [];
  });
}, sky);

on('读完档、选中队伍、打开城：面板不互相压、不出屏，要看的那一格露在外面，南极也一样', [SIZE.small, SIZE.phone, SIZE.short, SIZE.wide, SIZE.tablet, SIZE.half, SIZE.window], async (ui) => {
  const met = new Set<string>();
  for (const talk of [true, false]) for (const bad of [true, false]) {
    // 一半局面在南极：地图到了头，镜头再也挪不过去
    const polar = talk === bad;
    const s = played(polar ? 'south' : 'tranq', 40);
    // 一个兵种看一支，有一半正在赶路，卡片上多出一行
    const units = [...new Map(unitsOf(s, s.human).map((u) => [u.type, u])).values()];
    units.forEach((u, i) => i % 2 === +bad && Object.assign(u, { order: 'goto', goto: (u.tile + 6) % N }));
    if (polar) units[0]!.tile = N - 1;
    await show(ui, s, { talk, bad });
    for (const [how, x] of [['load', capitalOf(s, s.human)!], ...units.map((u) => ['focusUnit', u] as const), ...citiesOf(s, s.human).slice(0, 2).map((c) => ['focusCity', c] as const)] as const) {
      if (how !== 'load') await call(ui, how, x.id);
      await ui.settle();
      // 很矮的屏幕上，城市抽屉有意盖住天象面板，不然只剩一条缝
      const over = (await ui.overlaps(...PANELS)).filter((o) => o !== '#sky × #city' || ui.size[1] > 540);
      const out = await ui.outside(...PANELS);
      const { clear } = await ui.where(x.tile);
      await ui.ok(!over.length && !out.length && clear, `${how} ${x.id}${talk ? ', hint' : ''}${bad ? ', bad news' : ''}: overlap [${over}], off the screen [${out}], ${clear ? 'visible' : 'hidden'}`);
      for (const q of ['#hint', '.toast.bad', '#unit .odds', '#city']) if (!met.has(q) && (await ui.box(q))) met.add(q);
    }
  }
  await ui.ok(met.size === 4, `Not everything came up, only ${[...met].join(' ')}`);
});

on('标题和终幕的按钮滚得到；四个部族一开局，拓荒队就在眼前', [SIZE.small, SIZE.phone, SIZE.tiny, SIZE.short, SIZE.window], async (ui) => {
  for (const tribe of TRIBES) {
    await ui.app.evaluate((a) => Object.assign(a, { hintSeen: new Set() }).toTitle());
    // 挨着点得快，游戏会当成连点，第二下不作数。前后两次各是各的
    await ui.forget();
    await ui.press(`[data-cmd=pick-tribe][data-arg=${tribe}]`);
    await ui.ok(await scroll(ui, '#screen', '[data-cmd=new-game]'), `${tribe}: cannot scroll to the start button`);
    // 上一局的存档让标题页多出一块「继续」，开局的按钮更靠下。看过了就删掉，免得按下去还要再问一句
    await ui.page.evaluate(() => localStorage.clear());
    await ui.forget();
    await ui.press('[data-cmd=new-game]');
    await ui.settle();
    const got = await ui.app.evaluate((a) => a.s?.civs[a.s.human].tribe);
    await ui.ok(got === tribe, `Picked ${tribe}, got ${got}`);
    const tile = await ui.app.evaluate((a) => a.s.units.find((u: any) => u.civ === a.s.human && u.type === 'settler').tile);
    await ui.ok((await ui.where(tile)).clear, `${tribe}: the settler is hidden under a panel`);
  }
  await ui.load({ ...played('tranq', 60), winner: { civ: 0, kind: 'silence', turn: 60 } });
  for (const cmd of ['to-title', 'reveal']) await ui.ok(await scroll(ui, '#screen', `#screen [data-cmd=${cmd}]`), `Finale: cannot scroll to "${cmd}"`);
});

on('小屏上办不到的缘由看得见，没有别的面板盖着它', [[320, 568], SIZE.small, SIZE.phone, SIZE.tiny, SIZE.short], async (ui) => {
  for (const talk of [true, false]) for (const away of [true, false]) {
    const s = played('tranq', 40);
    const home = capitalOf(s, s.human)!;
    const settler = unitsOf(s, s.human)[0]!;
    // 站在自己城里的拓荒队建不了城；光网空了，急造不了
    Object.assign(settler, { type: 'settler', tile: home.tile, mp: 2 }, away && { order: 'goto', goto: (home.tile + 6) % N });
    Object.assign(home, { item: buildOptions(s, home).find((o) => !o.why && !isEndless(o.item))!.item, stock: 0, awake: true });
    for (const c of s.cities) c.energy = 0;
    await show(ui, s, { talk });
    for (const [how, id, button, why] of [['focusUnit', settler.id, '#unit [data-cmd=found]', '太近'], ['focusCity', home.id, '#city [data-cmd=rush]', '光网里需有']] as const) {
      await call(ui, how, id);
      // 按钮是灰的，ui.press 会一直等它亮起来
      await ui.page.locator(button).tap({ force: true });
      await ui.settle();
      await ui.ok((await probe(ui, '#toasts .toast')).some((t) => t.bare && t.text.includes(why)), `The reason "${why}" is covered or missing${talk ? ', hint' : ''}${away ? ', marching' : ''}`);
    }
  }
});

on('白天、夜里、冬眠：主按钮、地图、城和各个窗口里的字都看得清', [SIZE.desktop, SIZE.phone], async (ui) => {
  const bad = new Set<string>();
  const read = async (selector: string): Promise<void> => {
    await ui.ok(await ui.box(selector), `Nothing to read in ${selector}`);
    for (const sky of ['day', 'night', 'sleep']) for (const x of await faint(ui, `${selector} *`, sky)) bad.add(x);
  };
  const s = tidy(played('tranq', 60));
  // 主按钮的三种样子：可以过回合，快进中，还有事没做完
  await show(ui, s);
  await read('.next.go:not([data-busy])');
  await ui.app.evaluate((a) => Object.assign(a, { skipping: true }).refresh());
  await read('.next[data-busy]');
  for (const u of unitsOf(s, s.human)) Object.assign(u, { order: 'none', mp: 2 });
  s.civs[s.human]!.doctrines = [];
  await show(ui, s, { talk: true });
  await read('#hud:has(.next.todo)');
  for (const [how, what] of [...unitsOf(s, s.human).map((u) => ['focusUnit', u.id] as const), ...citiesOf(s, s.human).slice(0, 3).map((c) => ['focusCity', c.id] as const), ...WINDOWS.map((m) => ['open', m] as const)]) {
    await call(ui, how, what);
    await read(how === 'open' ? '#modal' : '#hud');
  }
  await ui.ok(!bad.size, `Hard to read: ${[...bad].join('; ')}`);
});

on('各个窗口不出屏，滚得到底，按钮个个够得着', [SIZE.small, SIZE.tiny, SIZE.phone, SIZE.window], async (ui) => {
  const s = tidy(played('tranq', 60));
  s.civs[s.human]!.doctrines = [];
  await show(ui, s);
  for (const m of WINDOWS) {
    const what = JSON.stringify(m);
    await call(ui, 'open', m);
    await ui.ok(!(await ui.outside('.sheet')).length, `${what} runs off the screen: ${await ui.box('.sheet')}`);
    for (const area of AREAS[m.k]!) await ui.ok(await scroll(ui, area), `${what}: cannot scroll ${area} to the end`);
    const list = await probe(ui, '.sheet button', true);
    await ui.ok(list.length && list.every((b) => b.bare), `${what}: out of reach: ${list.filter((b) => !b.bare).map((b) => b.text)}`);
  }
});

on('从「安排建造」进城，能造什么当场就看得到，也翻得到底；换一座城，又从头看起', [SIZE.small, SIZE.phone, SIZE.tiny, SIZE.short, SIZE.wide], async (ui) => {
  const s = tidy(played('tranq', 40));
  Object.assign(capitalOf(s, s.human)!, { item: null, queue: [] });
  await show(ui, s);
  await ui.press('#turn > .next');
  await ui.settle();
  await ui.ok((await probe(ui, '#city .pick')).some((b) => b.bare), 'The drawer opens without a single option in full view');
  await ui.ok(await scroll(ui, '#city'), 'Cannot scroll the drawer to the end');
  await ui.ok((await probe(ui, '#city header .btn')).every((b) => b.bare), 'The buttons at the top of the drawer scroll away');
  await ui.press('#city header [data-arg="1"]');
  await ui.ok(!(await ui.page.$eval('#city', (e) => e.scrollTop)), 'The next city opens half-way down');
});

on('主按钮旁边的小按钮不被裁掉，也不压着别的面板', [[320, 568], SIZE.small, SIZE.phone, SIZE.tiny, SIZE.short], async (ui) => {
  const met = new Set<string>();
  for (const talk of [true, false]) for (const idle of [true, false]) {
    const s = tidy(played('tranq', 60));
    // 天亮前会冻僵的、还能走的，各多出一个小按钮
    const [cold, free] = unitsOf(s, s.human);
    cold!.charge = 1;
    cold!.tile = [...s.terrain].findIndex((_, t) => !s.cities.some((c) => c.tile === t) && Number.isFinite(frostIn(s, cold!, t)));
    if (idle) Object.assign(free!, { order: 'none', mp: 2 });
    await show(ui, s, { talk });
    const list = await probe(ui, SMALL);
    const wrong = [...list.filter((b) => !b.bare).map((b) => b.text), ...(await ui.overlaps(SMALL, ...PANELS)).filter((x) => x.includes(SMALL))];
    await ui.ok(!wrong.length, `Cut off or covered${talk ? ' while a hint is up' : ''}: ${wrong.join('; ')}`);
    for (const { text } of list) met.add(text.replace(/\d+/g, ''));
  }
  await ui.ok(met.size >= 3, `Not every small button came up, only ${[...met]}`);
});

test('一路看下来，页面没有报过错', async () => {
  for (const page of Object.values(pages)) await (await page).close();
});
