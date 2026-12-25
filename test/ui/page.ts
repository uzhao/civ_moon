/**
 * 界面检查的公共工具：开一个真的浏览器，用真鼠标、真触摸去点。
 *
 * 规则和文字由 test/*.test.ts 管，那里不开浏览器，所以管不到“点下去的是不是这一格”“卡片有没有盖住按钮”。
 * 这一套专管这些。页面是现构建的调试版，局面也是现做的，改了代码直接跑就行：
 *
 *   pnpm test:ui                                                  全部跑一遍，同时最多跑八篇：不限的话会开出两百来个 Chrome 进程，吃掉十几 GB 内存，也快不了几秒
 *   node --test test/ui/touch.test.ts                             只跑一篇
 *   node --test --test-name-pattern=看一眼 test/ui/touch.test.ts   只跑名字对得上的
 *   UI_PAGE=/绝对路径/debug.html node --test test/ui/…             换一个版本的调试页，看旧版有没有同样的毛病
 *
 * 没通过的会截一张图，路径写在报错里，旁边还有只重跑那一条的命令。需要装有 Chrome；没有就用 playwright 自带的那个。
 * 半路按 Ctrl+C 打断，系统的临时文件夹里会留下 playwright_ 开头的目录，删掉就行。
 *
 * 文中常说的两件事：“看一眼”是触屏上按住一格，卡片临时出来，碰别处就收走；“钉住”是点一格，卡片一直留着。
 */
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, test, type TestContext } from 'node:test';
import { chromium, type Browser, type CDPSession, type JSHandle, type Page } from 'playwright';
import { bundle } from '../../tools/build.ts';
import type { City, GameState, TribeId, Unit } from '../../src/types.ts';
import { citiesOf, endTurn, isLit, newGame, turnsToFlip } from '../../src/engine/index.ts';
import { think } from '../../src/ai/brain.ts';
import { HINTS } from '../../src/ui/hints.ts';
import { nextStep } from '../../src/ui/hud.ts';

const ROOT = path.resolve(import.meta.dirname, '../..');
/** 检查时游戏挂在这个地址上。并没有这个网站，内容由 serve() 从内存里给 */
export const SITE = 'http://ribuluo.test/';
/** 游戏在浏览器里存东西用的名字 */
export const KEPT = { save: 'ribuluo.save.v1', prefs: 'ribuluo.prefs.v1', hints: 'ribuluo.hints.v1' };

export type Size = readonly [w: number, h: number];
/** 常见的几种屏幕。竖屏手机要扣掉浏览器自己的上下栏，横屏同理 */
export const SIZE = {
  desktop: [1440, 900], laptop: [1280, 720], window: [1000, 700], half: [720, 800],
  phone: [390, 664], small: [360, 640],
  wide: [844, 390], short: [667, 375], tiny: [640, 360],
  tablet: [820, 1180],
} as const satisfies Record<string, Size>;
/** 等一样东西最多等多久。机器再忙，十五秒也该出来了 */
const PATIENCE = 15_000;
/** 一条检查最多跑多久。页面要是卡死了，等是等不回来的 */
const LIMIT = 180_000;
/** 小于这个宽度的都当触屏来测 */
const TOUCH_BELOW = 1000;

export interface Setup {
  /** 读哪个局面接着玩；不给就停在标题页 */
  save?: GameState;
  /** 不给就看尺寸：窄的当触屏 */
  touch?: boolean;
  /** 首领的话还一句都没说过 */
  hints?: boolean;
  /** still 是「减少动画」：镜头直接到位，不查动画的都可以打开，快一倍 */
  prefs?: { still?: boolean; auto?: boolean; yields?: boolean; grid?: boolean };
  /** 真的画出来。软件渲染一帧要上百毫秒，只看版式和点按的不必画，截图里地图是黑的 */
  draw?: boolean;
  /** 外面的站点一直没回音，而不是立刻报错：连不上字体站时就是这样 */
  stall?: boolean;
  /** 屏幕一个点画几个像素。手机多半是 2 或 3，高分屏的电脑是 2；默认 1，画得快 */
  dpr?: number;
}
type Box = readonly [left: number, top: number, right: number, bottom: number];
export type Point = readonly [x: number, y: number];

let html: Promise<string> | null = null;
/** 要查的那一页：现构建的调试版，或者 UI_PAGE 指定的 */
export const gameHtml = (): Promise<string> => (html ??= process.env.UI_PAGE ? readFile(process.env.UI_PAGE, 'utf8') : bundle(true));

let light: Promise<string> | null = null;
/** 不真画的，月面那五张大图换成一个灰点：页面从 4.8 MB 缩到 0.6 MB，开一页快一半 */
const lightHtml = (): Promise<string> => (light ??= gameHtml().then((h) => h.replace(/data:image\/[a-z]+;base64,[\w+/=]{9999,}/g, GRAY)));
const GRAY = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVQI12NoaGgAAAMEAYGa8M1PAAAAAElFTkSuQmCC';

/** 这一页打开什么地址看到什么，全由 pages 说了算：'/' 是 SITE 本身。网上的字体之类一律不放行；stall 是不答复，像断了网那样吊着 */
export const serve = (page: Page, pages: Record<string, string>, stall = false): Promise<unknown> => page.route('**/*', (r) => {
  const body = pages[r.request().url().replace(SITE, '/')];
  if (body !== undefined) return r.fulfill({ body, contentType: 'text/html; charset=utf-8' });
  return stall ? undefined : r.abort();
});

let browser: Promise<Browser> | null = null;
/** 一篇检查共用一个浏览器，跑完自己关。平常用 Ui.open 就够了，页面要套别的壳时才直接用它 */
export const chrome = (): Promise<Browser> => (browser ??= launch());
after(async () => (await browser)?.close());

/** 有显卡没显卡都用软件渲染，结果才一致 */
async function launch(): Promise<Browser> {
  const args = ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'];
  try {
    return await chromium.launch({ channel: 'chrome', args });
  } catch {
    return chromium.launch({ args }).catch(() => {
      throw new Error('No browser to drive. Install Google Chrome, or run: pnpm exec playwright install chromium');
    });
  }
}

const made = new Map<string, GameState>();
/** 让电脑替玩家走到第 turn 回合。引擎按种子复现，所以局面不必存成文件，改了规则也不会过期 */
export function played(tribe: TribeId, turn: number, seed = 11, difficulty = 1): GameState {
  const key = [tribe, turn, seed, difficulty].join();
  let s = made.get(key);
  if (!s) {
    s = newGame({ tribe, difficulty, seed });
    while (s.turn < turn && !s.winner) {
      think(s, s.human, []);
      endTurn(s);
    }
    made.set(key, s);
  }
  return structuredClone(s);
}

/** 替玩家把这一回合的事办完：信回了，城有活干，队伍都歇着，主按钮上只剩「下一回合」 */
export function tidy(s: GameState): GameState {
  // 走完队伍才建的城，第二遍才安排得上
  for (let i = 0; i < 2; i++) think(s, s.human, []);
  s.offers = [];
  for (const u of s.units) if (u.civ === s.human) u.order = 'sleep';
  assert.equal(nextStep(s, new Set()).k, 'end', 'Something is still left to do');
  return s;
}

/** 太平日子：天刚亮，月面上只剩我们一座城，学的造的都没个完，没有一件事会叫停快进。from：不早于第几回合 */
export function quiet(from = 1): GameState & { cities: [City] } {
  const s = tidy(played('tranq', 40));
  s.turn = Math.max(s.turn, from);
  const sunny = (): City | undefined => citiesOf(s, s.human).find((c) => isLit(s, c.tile) && turnsToFlip(s, c.tile) >= 10);
  while (!sunny()) s.turn++;
  const home = Object.assign(sunny()!, { item: { k: 'project', id: 'storelight' }, queue: [] });
  Object.assign(s, { cities: [home], links: [], units: [] });
  s.civs[s.human]!.insight = -5000;
  for (const r of s.relations.flat()) r.met = false;
  return s as GameState & { cities: [City] };
}

/** 这一格没有城，也没有队伍 */
export const vacant = (s: GameState, tile: number): boolean => ![...s.units, ...s.cities].some((x) => x.tile === tile);
/** 在 tile 上添一支还走得动的队伍，不另说就是自己的掷石手 */
export function add(s: GameState, tile: number, o: Partial<Unit> = {}): Unit {
  const u: Unit = { id: s.nextId++, type: 'slinger', civ: s.human, tile, hp: 100, mp: 2, charge: 6, gourd: false, dug: 0, order: 'none', goto: -1, ...o };
  s.units.push(u);
  return u;
}

/** 往地图上落的一笔：写字的记下写了什么。位置按屏幕算；连成片的线条一笔画完，都记在左上角 */
interface Mark { x: number; y: number; text: string }
/**
 * 给地图换一支不落笔的笔：流程照走，动画照常收尾，只是不花时间上色。
 * 顺手记下每一帧落了哪些笔，Ui.marks() 读的就是它。真画的时候只记不拦。
 */
function sham(a: any, draw: boolean): void {
  const real = a.g as CanvasRenderingContext2D;
  const pen = { count: 0, now: [] as Mark[], last: [] as Mark[], real };
  a.pen = pen;
  const clear = (): void => {
    pen.count++;
    pen.last = pen.now;
    pen.now = [];
  };
  const mark = (text = '', x = 0, y = 0): void => {
    const m = real.getTransform();
    pen.now.push({ x: (m.a * x + m.c * y + m.e) / a.dpr, y: (m.b * x + m.d * y + m.f) / a.dpr, text });
  };
  if (draw) {
    const { clearRect, fillText } = real;
    real.clearRect = (...r) => (clear(), clearRect.apply(real, r));
    real.fillText = (...r) => (mark(r[0], r[1], r[2]), fillText.apply(real, r as Parameters<typeof fillText>));
    return;
  }
  a.terrain.draw = a.terrain.drawGlobe = () => {};
  const own: Record<string, unknown> = {
    canvas: real.canvas, font: real.font, globalAlpha: 1, clearRect: clear, fillText: mark, fill: () => mark(), stroke: () => mark(), drawImage: () => mark(),
    measureText: (t: string) => {
      real.font = own.font as string;
      return real.measureText(t);
    },
  };
  // 图符按当前的变换挑大小，这几样不落笔，照旧用真的
  for (const k of ['save', 'restore', 'translate', 'rotate', 'scale', 'transform', 'setTransform', 'getTransform'] as const) own[k] = (real[k] as () => void).bind(real);
  a.g = new Proxy(own, { get: (o, k) => (k in o ? o[k as string] : String(k).startsWith('create') ? () => ({ addColorStop() {} }) : () => {}) });
}

/** 一个开着的页面，加上看和点的手段 */
export class Ui {
  readonly page: Page;
  /** 游戏实例。用法：ui.app.evaluate((a, arg) => …, arg)，a 就是页面里的 App，私有字段也读得到 */
  readonly app: JSHandle<any>;
  readonly size: Size;
  readonly touch: boolean;
  private readonly errors: string[];
  private cdp: Promise<CDPSession> | null = null;
  /** 怎么只重跑这一条，写在报错里 */
  again = '';

  constructor(page: Page, app: JSHandle<any>, size: Size, touch: boolean, errors: string[]) {
    this.page = page;
    this.app = app;
    this.size = size;
    this.touch = touch;
    this.errors = errors;
  }

  static async open(size: Size, o: Setup = {}): Promise<Ui> {
    const body = await (o.draw ? gameHtml() : lightHtml());
    const touch = o.touch ?? size[0] < TOUCH_BELOW;
    const ctx = await (await chrome()).newContext({ viewport: { width: size[0], height: size[1] }, hasTouch: touch, isMobile: touch, deviceScaleFactor: o.dpr ?? 1 });
    const page = await ctx.newPage();
    page.setDefaultTimeout(PATIENCE);
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e.stack ?? e).slice(0, 400)));
    // 开机时的错被游戏自己接住，只写在控制台里。字体连不上的不算
    page.on('console', (m) => { if (m.type() === 'error' && !m.location().url.startsWith('https:')) errors.push(m.text().slice(0, 400)); });
    await serve(page, { '/': body }, o.stall);
    await page.addInitScript((kv) => {
      if (sessionStorage.length) return;
      sessionStorage.setItem('seeded', '1');
      for (const [k, v] of Object.entries(kv)) localStorage.setItem(k, v);
    }, {
      ...(o.save ? { [KEPT.save]: JSON.stringify(o.save) } : {}),
      [KEPT.hints]: JSON.stringify(o.hints ? [] : HINTS.map((h) => h.id)),
      [KEPT.prefs]: JSON.stringify({ mute: true, auto: false, ...o.prefs }),
    });
    await page.addInitScript(() => {
      for (const on of ['pointermove', 'pointerdown'] as const) addEventListener(on, (e) => { (window as any).lastPoint = [e.clientX, e.clientY]; }, { capture: true, passive: true });
    });
    // 不等整页加载完：字体不回音时，那一刻永远不来
    await page.goto(SITE, { waitUntil: 'commit' });
    await page.waitForFunction(() => '__app' in window && !document.querySelector('#boot')).catch((e) => {
      throw new Error(`The page did not start: ${errors.join('\n') || e}`);
    });
    const app: JSHandle<any> = await page.evaluateHandle(() => (window as any).__app);
    const ui = new Ui(page, app, size, touch, errors);
    await app.evaluate(sham, !!o.draw);
    if (o.save) {
      await ui.press('[data-cmd=continue]').catch(async (e) => { throw await ui.failed(e); });
      await ui.settle();
    }
    return ui;
  }

  // ───────── 等 ─────────

  /** 等镜头停稳，再多等几帧让界面跟上 */
  async settle(): Promise<void> {
    const still = await this.app.evaluate((a, end) => new Promise<boolean>((done) => {
      let calm = 0;
      const f = (): void => {
        calm = a.cam.fly ? 0 : calm + 1;
        if (calm > 3 || Date.now() > end) done(calm > 3);
        else requestAnimationFrame(f);
      };
      requestAnimationFrame(f);
    }), Date.now() + PATIENCE);
    await this.ok(still, 'The camera never comes to rest');
  }
  wait(ms: number): Promise<void> {
    return this.page.waitForTimeout(ms);
  }

  // ───────── 看 ─────────

  /** 眼下选着什么、开着什么、局面走到哪 */
  state(): Promise<{ mode: string; modal: string | null; unit: number; city: number; tile: number; hover: number; peeking: boolean; aiming: boolean; turn: number; cities: number; skipped: number; units: string }> {
    return this.app.evaluate((a) => {
      const s = a.s;
      return {
        mode: a.mode, modal: a.modal?.k ?? null, unit: a.unit, city: a.city, tile: a.tile, hover: a.hover, peeking: !!a.peeking, aiming: !!a.aiming, turn: s?.turn ?? 0,
        cities: s?.cities.filter((c: any) => c.civ === s.human).length ?? 0, skipped: a.skipped.size,
        // 自己的队伍各在哪、奉着什么令：误触往往改的就是这个
        units: s?.units.filter((u: any) => u.civ === s.human).map((u: any) => `${u.id}@${u.tile}:${u.order}`).join(' ') ?? '',
      };
    });
  }
  /** 这一格的中心在屏幕哪里，那一点上是不是露着地图 */
  where(tile: number): Promise<{ x: number; y: number; clear: boolean }> {
    return this.app.evaluate((a, tile) => {
      const [x, y] = a.cam.tileToScreen(tile);
      return { x, y, clear: document.elementFromPoint(x, y) === a.canvas };
    }, tile);
  }
  /** 屏幕上这一点是哪一格；压着面板的算 -1 */
  tileAt([x, y]: Point): Promise<number> {
    return this.app.evaluate((a, [x, y]) => (document.elementFromPoint(x!, y!) === a.canvas ? a.cam.tileAtScreen(x, y) : -1), [x, y]);
  }
  /** 头一个看得见的，它的框；没有就是空 */
  box(selector: string): Promise<Box | null> {
    return this.page.evaluate((q) => {
      for (const e of document.querySelectorAll(q)) {
        const r = e.getBoundingClientRect();
        if (r.width && r.height) return [r.left, r.top, r.right, r.bottom] as const;
      }
      return null;
    }, selector);
  }
  /** 这几块面板里，哪些两两压着 */
  overlaps(...selectors: string[]): Promise<string[]> {
    return this.page.evaluate((qs) => {
      const all = qs.flatMap((q) => [...document.querySelectorAll(q)].map((e) => ({ q, r: e.getBoundingClientRect() }))).filter(({ r }) => r.width && r.height);
      return all.flatMap((a, i) => all.slice(i + 1).filter((b) => a.q !== b.q && a.r.left < b.r.right - 1 && b.r.left < a.r.right - 1 && a.r.top < b.r.bottom - 1 && b.r.top < a.r.bottom - 1).map((b) => `${a.q} × ${b.q}`));
    }, selectors);
  }
  /** 从头到尾新画一帧，这一帧往地图上落了哪些笔 */
  private async marks(): Promise<Mark[]> {
    const from = await this.app.evaluate((a) => a.pen.count);
    await this.page.waitForFunction(([a, from]) => a.pen.count > from + 1, [this.app, from] as const);
    return this.app.evaluate((a) => a.pen.last);
  }
  /** 地图上眼下写着哪些字：城名、地名，还有画在去路尽头的「要几回合」「进不去」 */
  async written(): Promise<string[]> {
    return (await this.marks()).filter((m) => m.text).map((m) => m.text);
  }
  /** 这几个字写在屏幕的哪里 */
  async whereWritten(text: string): Promise<Point | null> {
    const m = (await this.marks()).find((m) => m.text === text);
    return m ? [m.x, m.y] : null;
  }
  /** 画地图用了多少笔，字不算；给出格子，就只数落在它附近的。多画了东西，笔数就多 */
  async strokes(tile = -1): Promise<number> {
    const all = (await this.marks()).filter((m) => !m.text);
    if (tile < 0) return all.length;
    const [{ x, y }, near] = [await this.where(tile), await this.app.evaluate((a) => a.cam.scale)];
    return all.filter((m) => Math.hypot(m.x - x, m.y - y) < near).length;
  }
  /** 有没有哪一块伸出了屏幕 */
  outside(...selectors: string[]): Promise<string[]> {
    return this.page.evaluate((qs) => qs.filter((q) => [...document.querySelectorAll(q)].some((e) => {
      const r = e.getBoundingClientRect();
      return r.width && r.height && (r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1);
    })), selectors);
  }

  /** 说明最长的几格：卡片越高越容易撑破版面。自己的城和队伍所在的格子不算，点它们是选中，不出格子卡 */
  wordy(count: number): Promise<number[]> {
    return this.app.evaluate((a, count) => {
      const { s } = a;
      const box = document.querySelector('#tile')!;
      const { explored } = s.civs[s.human];
      const own = new Set([...s.cities, ...s.units].filter((x) => x.civ === s.human).map((x) => x.tile));
      const all: [number, number][] = [];
      a.pick({});
      for (let tile = 0; tile < explored.length * 32; tile++) {
        // 测绘记录是按位存的，一个数管 32 格
        if (own.has(tile) || !((explored[tile >> 5] >>> (tile & 31)) & 1)) continue;
        a.tile = tile;
        a.renderCards();
        all.push([tile, box.getBoundingClientRect().height]);
      }
      a.pick({});
      return all.sort((x, y) => y[1] - x[1]).slice(0, count).map(([tile]) => tile);
    }, count);
  }

  /** 主按钮上的大字：下一回合、选择研究、安排建造…… */
  next(): Promise<string> {
    return this.page.locator('#turn .next strong').innerText();
  }
  /** 浮出来的那条说明；没有就是空串 */
  tip(): Promise<string> {
    return this.page.evaluate(() => {
      const e = document.querySelector<HTMLElement>('#tip');
      return e && !e.hidden && e.getBoundingClientRect().height ? e.innerText : '';
    });
  }
  /** 看得见的提示条，从上到下 */
  toasts(): Promise<string[]> {
    return this.page.$$eval('#toasts .toast', (l) => l.filter((e) => e.getBoundingClientRect().height).map((e) => (e as HTMLElement).innerText));
  }

  // ───────── 摆 ─────────

  /** 换一个局面接着玩，和读档是同一条路。比重开一页快得多，同一种尺寸里要看好几个局面就用它 */
  async load(save: GameState): Promise<void> {
    await this.app.evaluate((a, s) => a.load(s), save);
    await this.forget();
    await this.settle();
  }
  /** 上一下点击算过去了。隔得太近、落点又近的两下，游戏会当成连点，第二下不作数 */
  forget(): Promise<void> {
    return this.app.evaluate((a) => { a.tapped = { key: '', of: '', t: -1e9, x: 0, y: 0 }; });
  }
  /** 改窗口大小，也用来转屏。等到地图认了新尺寸、镜头停稳 */
  async resize([width, height]: Size): Promise<void> {
    await this.page.setViewportSize({ width, height });
    await this.page.waitForFunction(([a, w, h]) => a.cam.w === w && a.cam.h === h, [this.app, width, height] as const);
    await this.settle();
  }
  /** 选中自己的一支队伍并等镜头停稳。which 在页面里跑，默认挑头一支还走得动的 */
  async select(which: (u: any, a: any) => boolean = (u) => u.mp > 0): Promise<{ id: number; tile: number; type: string }> {
    const u = await this.app.evaluate((a, src) => {
      const f = (0, eval)(`(${src})`);
      const u = a.s.units.find((u: any) => u.civ === a.s.human && f(u, a));
      if (!u) return null;
      a.focusUnit(u.id);
      return { id: u.id, tile: u.tile, type: u.type };
    }, which.toString());
    assert.ok(u, 'No unit matches');
    await this.forget();
    await this.settle();
    return u;
  }
  /** 什么都不选 */
  async clear(): Promise<void> {
    await this.app.evaluate((a) => a.pick({}));
    await this.forget();
    await this.settle();
  }
  /** 挪镜头，让这一格落在屏幕的某一点上；地图到头了挪不过去，所以返回实际的位置 */
  async place(tile: number, [x, y]: Point): Promise<{ x: number; y: number; clear: boolean }> {
    await this.app.evaluate((a, [tile, x, y]) => {
      const [x0, y0] = a.cam.tileToScreen(tile);
      a.cam.pan(x! - x0, y! - y0);
    }, [tile, x, y]);
    await this.settle();
    return this.where(tile);
  }

  // ───────── 点 ─────────

  /** 点一个按钮：触屏用手指，否则用鼠标 */
  async press(selector: string): Promise<void> {
    const at = this.page.locator(selector).first();
    await (this.touch ? at.tap() : at.click());
  }
  /** 鼠标挪过去。先停在旁边再过去，中间就有一次真的移动 */
  async point([x, y]: Point): Promise<void> {
    await this.page.mouse.move(x - 3, y - 2);
    await this.page.mouse.move(x, y);
  }
  async click(p: Point, button: 'left' | 'right' = 'left'): Promise<void> {
    await this.point(p);
    await this.page.mouse.down({ button });
    await this.page.mouse.up({ button });
  }

  /** 直接给浏览器触摸事件，手势由它自己认 */
  private async send(type: 'touchStart' | 'touchMove' | 'touchEnd', at: Point[]): Promise<void> {
    const cdp = await (this.cdp ??= this.page.context().newCDPSession(this.page));
    await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
  }
  down(...at: Point[]): Promise<void> {
    return this.send('touchStart', at);
  }
  move(...at: Point[]): Promise<void> {
    return this.send('touchMove', at);
  }
  up(): Promise<void> {
    return this.send('touchEnd', []);
  }
  /** 按下和抬起一起发出去：分两次发，页面一忙，中间隔久了就成了长按 */
  async tap(p: Point): Promise<void> {
    await Promise.all([this.down(p), this.up()]);
  }
  /** 按住不放，默认刚好算长按（游戏里的门槛是 480 毫秒）。时间由页面自己数：它忙起来，两边一起慢 */
  async hold(p: Point, ms = 560): Promise<void> {
    await this.down(p);
    await this.page.evaluate((ms) => new Promise((done) => setTimeout(done, ms)), ms);
    await this.up();
    await this.settle();
  }
  /** 从一点滑到另一点 */
  async swipe(from: Point, to: Point, steps = 6): Promise<void> {
    await this.down(from);
    for (let i = 1; i <= steps; i++) await this.move([from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps]);
    await this.up();
  }

  // ───────── 判 ─────────

  /** 不成立就报错 */
  async ok(cond: unknown, message: string): Promise<void> {
    if (!cond) throw await this.failed(message);
  }
  /** 把出的岔子说全：截一张图，附上页面自己报的错，写明怎么只重跑这一条 */
  async failed(why: unknown): Promise<Error> {
    if (why instanceof Failed) return why;
    const shot = await this.shoot().catch((e) => `none, ${String(e).split('\n')[0]}`);
    const lines = [`${this.size.join('x')}: ${why instanceof Error ? why.message : why}`, `Screenshot: ${shot}`];
    if (this.errors.length) lines.push(`The page itself threw: ${[...new Set(this.errors)].slice(0, 3).join('\n')}`);
    if (this.again) lines.push(`Run it again: ${this.again}`);
    const e = new Failed(lines.join('\n'));
    // 只留检查自己的那几行，点进去就是出事的地方
    const from = (why instanceof Error ? why : e).stack ?? '';
    e.stack = [`${e.name}: ${e.message}`, ...from.split('\n').filter((l) => /^ +at .*test\/ui\/(?!page\.ts)/.test(l))].join('\n');
    return e;
  }
  /** 平时地图不落笔，截图时补画一遍；红圈是鼠标或手指最后停的地方 */
  private async shoot(): Promise<string> {
    const dir = path.join(ROOT, 'dist/ui');
    await mkdir(dir, { recursive: true });
    const file = path.join(dir, `${this.size.join('x')}-${process.pid}-${++Ui.shots}.png`);
    const undo = await this.app.evaluateHandle(async (a) => {
      const { g, terrain } = a;
      const { draw, drawGlobe } = terrain;
      delete terrain.draw;
      delete terrain.drawGlobe;
      Object.assign(a, { g: a.pen.real, drawn: '', lastOverlay: 0 });
      const [x, y] = (window as any).lastPoint ?? [-99, -99];
      const ring = document.createElement('div');
      ring.style.cssText = `position:fixed;left:${x - 11}px;top:${y - 11}px;width:16px;height:16px;border:3px solid #f33;border-radius:50%;z-index:99;pointer-events:none`;
      document.body.append(ring);
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
      return () => {
        ring.remove();
        Object.assign(terrain, { draw, drawGlobe });
        a.g = g;
      };
    });
    await this.page.screenshot({ path: file });
    await undo.evaluate((f) => f());
    return file;
  }
  private static shots = 0;
  /** 收摊。途中页面报过错的，算没通过 */
  async close(): Promise<void> {
    try {
      await this.clean();
    } finally {
      await this.page.context().close();
    }
  }
  /** 页面自己报过错，也算没通过。说过就清掉，免得连累后面接着用这一页的检查 */
  async clean(): Promise<void> {
    if (!this.errors.length) return;
    const bad = await this.failed('The page did what it should, but threw errors on the way');
    this.errors.length = 0;
    throw bad;
  }
}
class Failed extends Error {}

/** 挑出来的那一个；一个也没有就当场说清缺什么，别等后面冒出一句 undefined */
export function need<T>(found: T | null | undefined, what: string): T {
  if (found == null) throw new Error(`Found no ${what}. Either the page hides it, or the scene has changed`);
  return found;
}

/** 只重跑这一条的命令 */
export const rerun = (t: TestContext): string => `node --test --test-name-pattern='${t.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}' ${path.relative(process.cwd(), t.filePath ?? '')}`;

/** 同一件事在几种屏幕上各做一遍。每种尺寸是一条检查，开一个新页面，做完关掉。名字末尾写着尺寸，重跑时挑得出来 */
export function across(name: string, sizes: readonly Size[], setup: Setup | (() => Setup), body: (ui: Ui, t: TestContext) => Promise<void>): void {
  for (const size of sizes) test(`${name}（${size.join('×')}）`, { timeout: LIMIT }, async (t) => {
    const ui = await Ui.open(size, typeof setup === 'function' ? setup() : setup);
    ui.again = rerun(t);
    try {
      await body(ui, t);
    } catch (e) {
      const bad = await ui.failed(e);
      await ui.page.context().close();
      throw bad;
    }
    await ui.close();
  });
}
