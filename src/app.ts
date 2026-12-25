/** 主控：把引擎、渲染器、界面和输入接在一起。规则一概不在这里写。 */
import { N, SQRT3, dist, latOf, lonOf } from './geo.ts';
import { RULES, TECH, TRIBE, TRIBES, UNIT } from './content.ts';
import type { Action, Fx, GameState, LogEntry, TechId, TribeId, Unit } from './types.ts';
import { MOON } from './data/moon.ts';
import {
  SAVE_VERSION, act, attackable, blocker, capitalOf, chargeAfter, citiesOf, cityAt, cityById, dateOf, eraOf, explorePaths, flaring, hostile, hourAngle, isEclipse, isExplored, isLit,
  isMilitary, newGame, odds, ownerCiv, pendingDoctrine, planLink, reachable, ringStatus, runOrders, subLon, suggestSites, terrainAt, underFire, unitById, unitsAt, unitsOf, vigils,
  visibleTo, endTurn as advance, type NewGame, type Step as PathStep,
} from './engine/index.ts';
import { MARK, TerrainRenderer, projectGlobe, type GlobeFrame, type TerrainImages } from './render/terrain.ts';
import { Camera } from './render/camera.ts';
import { Overlay, civColor } from './render/overlay.ts';
import { LANDING_MS, TOUCH } from './render/lander.ts';
import { drawPortrait, drawUnit } from './render/sprites.ts';
import { createAudio, type SoundId } from './audio.ts';
import { $, btn, esc, put } from './ui/dom.ts';
import { drawDial, type DialInk } from './ui/dial.ts';
import { coldUnits, idleUnit, menuHtml, nextIdle, nextStep, statsHtml, tileHtml, toastKey, toastsHtml, turnHtml, unitHtml } from './ui/hud.ts';
import { cityHtml, parseItem } from './ui/city.ts';
import { codexHtml, diplomacyHtml, doctrineHtml, menuModalHtml, techHtml, victoryHtml, type Prefs } from './ui/modals.ts';
import { finaleHtml, titleHtml } from './ui/screens.ts';
import { currentHint } from './ui/hints.ts';

const SAVE = 'ribuluo.save.v1';
const PREFS = 'ribuluo.prefs.v1';
const SEEN = 'ribuluo.hints.v1';
const store = {
  get(k: string): string | null {
    try {
      return localStorage.getItem(k);
    } catch {
      return null;
    }
  },
  /** 隐私模式、嵌在受限的框里或配额已满时存不进去，没有存档也能玩，但要告诉玩家 */
  set(k: string, v: string): boolean {
    try {
      localStorage.setItem(k, v);
      return true;
    } catch {
      return false;
    }
  },
};
/** 存档可能被截断或改坏，读不懂就当没有 */
function parsed<T>(text: string | null, or: T): T {
  try {
    return (JSON.parse(text ?? 'null') as T | null) ?? or;
  } catch {
    return or;
  }
}

type Modal = { k: 'tech'; focus: TechId | null } | { k: 'diplo' | 'victory' | 'menu' | 'doctrine' } | { k: 'codex'; tab: string };
type Mode = 'title' | 'play' | 'finale';
const TERRAIN_CODE: Record<string, number> = { m: 0, h: 1, r: 2, b: 3, p: 4, e: 5 };
const FX_SOUND: Partial<Record<Fx['k'], SoundId>> = {
  move: 'move', melee: 'attack', shot: 'shot', die: 'die', found: 'found', capture: 'capture', link: 'link', cut: 'cut', meteor: 'meteor',
  grow: 'grow', built: 'built', landmark: 'landmark', lander: 'signal',
};
const covers = (r: DOMRect, [x, y]: readonly [number, number]): boolean => r.width > 0 && x > r.left && x < r.right && y > r.top && y < r.bottom;
const HEX = 82;
/** 每格至少这么宽，队伍才认得出来 */
const LEGIBLE = 28;

export class App {
  private s: GameState | null = null;
  private mode: Mode = 'title';
  private readonly cam = new Camera();
  private readonly overlay = new Overlay();
  private readonly audio = createAudio();
  private readonly terrain: TerrainRenderer;
  private readonly glCanvas = $<HTMLCanvasElement>('#terrain');
  private readonly canvas = $<HTMLCanvasElement>('#overlay');
  private readonly g: CanvasRenderingContext2D;
  private dpr = 1;

  // 选择与指向
  private unit = -1;
  private city = -1;
  private tile = -1;
  private hover = -1;
  private aiming = false;
  private confirmAt = -1;
  private disbanding = false;
  private skipped = new Set<number>();
  /** 刚调过的那支队伍在哪：下一支挑离它最近的 */
  private near = -1;
  /** 触屏上正按着地图瞄一眼：格子卡暂时顶替队伍卡 */
  private peeking = false;
  /** 为了露出瞄着的那一格，镜头离开了选中的队伍：看完要回去 */
  private away = false;
  /** 鼠标停在地图的哪一点上。不在地图上，或者用的是手指，就是空 */
  private mouse: [number, number] | null = null;
  /** 钉着的格子卡本来占哪一块，队伍卡没多出胜算那行时占哪一块。鼠标走进来就是要用卡片，不是指着底下的格子 */
  private home: { tile: DOMRect | null; unit: DOMRect | null } = { tile: null, unit: null };
  /** 推荐给选中的拓荒队的城址 */
  private sites = new Set<number>();
  private reach = new Set<number>();
  private hits = new Set<number>();
  private paths = new Map<number, PathStep>();
  /** 城市面板里悬停的光路，提前画在地图上 */
  private linkPath: number[] | null = null;
  /** 自己每座城这一夜逐回合醒不醒得着，画在城名底下 */
  private nights = new Map<number, boolean[]>();

  // 界面
  private modal: Modal | null = null;
  private toasts: LogEntry[] = [];
  /** 手机上一开抽屉，剩下看城的地方很小：这时已有的消息先收着，关了抽屉再摆出来 */
  private shelved = new Set<LogEntry>();
  private toastMore = 0;
  private hintSeen: Set<string>;
  private sure = false;
  /** 毁约、宣战点过一下，等着再点一下的那条命令 */
  private asking = '';
  /** 最近一次存档写进去了没有 */
  private kept = true;
  private prefs: Prefs;
  private title: { tribe: TribeId; difficulty: number } = { tribe: 'tranq', difficulty: 0 };
  /** 终局后揭开迷雾 */
  private revealed = false;
  private observing = false;
  private paused = false;

  // 动画
  private sun = { from: 1, to: 1, t0: 0, dur: 1 };
  private skipping = false;
  private globe = { lat: 0, lon: 0 };
  private spin = 0;
  private drawn = '';
  private tilesVersion = 0;
  private lastOverlay = 0;
  private dialKey = '';
  private ink: DialInk = { panel: '', ink: '', dim: '', line: '', accent: '' };

  constructor(images: TerrainImages) {
    this.terrain = new TerrainRenderer(this.glCanvas, images, MOON.relief as never, TRIBES.map((t) => TRIBE[t].color));
    this.g = this.canvas.getContext('2d')!;
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.prefs = { grid: true, still: reduce, yields: false, auto: true, mute: false, ...parsed<Partial<Prefs>>(store.get(PREFS), {}) };
    this.audio.setMuted(this.prefs.mute);
    this.hintSeen = new Set(parsed<string[]>(store.get(SEEN), []));
    this.overlay.onplay = (fx) => this.fxSound(fx);
    this.bind();
    this.resize();
    // 时辰盘是画出来的，网络字体晚到时要重画一次
    document.fonts?.addEventListener('loadingdone', () => { this.dialKey = ''; });
    requestAnimationFrame(this.frame);
  }

  // ───────── 开局与存档 ─────────

  /** 从热更新快照、浏览器存档或标题画面进入 */
  boot(hot: unknown): void {
    $('#boot').remove();
    const kept = (hot as { save?: GameState } | null | undefined)?.save;
    if (kept?.v === SAVE_VERSION) this.load(kept);
    else this.toTitle();
  }
  snapshot(): { save: GameState | null } {
    return { save: this.s };
  }
  private saved(): GameState | null {
    const s = parsed<GameState | null>(store.get(SAVE), null);
    return s?.v === SAVE_VERSION && s.human >= 0 && !s.winner ? s : null;
  }
  private save(): void {
    if (this.s && this.s.human >= 0) this.kept = store.set(SAVE, JSON.stringify(this.s));
  }

  private toTitle(): void {
    this.mode = 'title';
    this.sure = false;
    this.s = null;
    this.modal = null;
    this.observing = false;
    this.revealed = false;
    this.overlay.clear();
    const at = MOON.starts[this.title.tribe];
    this.globe = { lat: latOf(at), lon: lonOf(at) };
    document.documentElement.dataset.sky = 'night';
    this.render();
  }

  private begin(o: NewGame): void {
    this.load(newGame(o));
    const s = this.s!;
    if (s.human >= 0) {
      const u = unitsOf(s, s.human).find((x) => x.type === 'settler');
      if (u) {
        this.pick({ unit: u.id });
        this.fly(u.tile);
      }
    }
    this.save();
  }

  private load(s: GameState): void {
    this.s = s;
    this.mode = s.winner ? 'finale' : 'play';
    this.modal = null;
    this.revealed = false;
    this.near = -1;
    this.observing = s.human < 0;
    this.paused = false;
    this.skipping = false;
    this.skipped.clear();
    this.overlay.clear();
    this.sun = { from: s.turn, to: s.turn, t0: 0, dur: 1 };
    this.pick({});
    this.toasts = this.ranked(s.log.filter((l) => this.mine(l)).slice(-3).reverse());
    this.toastMore = 0;
    const home = s.human >= 0 ? (capitalOf(s, s.human)?.tile ?? unitsOf(s, s.human)[0]?.tile ?? 0) : MOON.starts.tranq;
    this.cam.scale = this.homeScale();
    this.cam.flyTo(home, 0, { dur: 1 });
    this.cam.tick(1e9);
    this.refresh();
    // 竖屏正中多半压着消息条，挪到空着的那一条里
    if (this.narrow && this.mode === 'play' && s.human >= 0) this.fly(home, true);
  }
  /** 竖着拿的手机：面板横贯全宽，上下叠着放。与 style.css 的断点一致 */
  private get narrow(): boolean {
    return this.cam.w <= 760 && this.cam.h > 480;
  }
  private homeScale(): number {
    return (this.cam.w < 700 || this.cam.h < 480 ? 62 : HEX) / SQRT3;
  }

  // ───────── 行动 ─────────

  private get eye(): number {
    return this.s && !this.revealed ? this.s.human : -1;
  }
  private mine(l: LogEntry): boolean {
    return l.civ === -1 || l.civ === this.s!.human;
  }

  private run(a: Action): boolean {
    const s = this.s!;
    const mark = s.log[s.log.length - 1];
    const r = act(s, s.human, a);
    if (!r.ok) {
      this.deny(r.why);
      return false;
    }
    this.play(r.fx);
    this.news(mark, true);
    if (s.winner) this.finish();
    this.save();
    return true;
  }
  private deny(why: string): void {
    this.audio.play('deny');
    this.toasts = [{ turn: 0, civ: 0, tone: 'bad' as const, text: why, tile: -1 }, ...this.toasts.filter((t) => t.turn > 0)].slice(0, 5);
    this.renderToasts();
  }
  private play(fx: Fx[], fast = false): number {
    return this.overlay.enqueue(fx, performance.now(), this.s!, this.eye, fast, this.prefs.still);
  }

  /** 把 mark 之后的新日志变成提示条 */
  private news(mark: LogEntry | undefined, append: boolean): LogEntry[] {
    const s = this.s!;
    const fresh = s.log.slice(mark ? s.log.lastIndexOf(mark) + 1 : 0).filter((l) => this.mine(l));
    if (!fresh.length && append) return fresh;
    const all = [...fresh].reverse().concat(append ? this.toasts.filter((t) => t.turn > 0) : []);
    const sorted = append ? all : this.ranked(all);
    this.toasts = sorted.slice(0, 5);
    this.toastMore = Math.max(0, sorted.length - 5);
    this.logSounds(fresh);
    return fresh;
  }
  /** 丢城排最前，大事和坏消息排在寻常的前面，同级的照原来的次序 */
  private ranked(list: LogEntry[]): LogEntry[] {
    const s = this.s!;
    const rank = { big: 1, bad: 1, good: 2, info: 3 };
    const lost = new Set(s.cities.filter((c) => c.civ !== s.human).map((c) => c.tile));
    const weigh = (l: LogEntry): number => (l.tone === 'bad' && lost.has(l.tile) ? 0 : rank[l.tone]);
    return list.sort((a, b) => weigh(a) - weigh(b));
  }
  private logSounds(list: LogEntry[]): void {
    const has = (re: RegExp): boolean => list.some((l) => re.test(l.text));
    if (has(/^掌握了/)) this.audio.play('tech');
    if (has(/宣战/)) this.audio.play('war');
    if (has(/缔结昼夜盟约/)) this.audio.play('covenant');
    if (has(/^蓝星遮住了太阳/)) this.audio.play('eclipse');
    if (has(/^所有听石/)) this.audio.play('signal');
    if (has(/奔蓝舟升空/)) this.audio.play('launch');
    if (has(/光环闭合了/)) this.audio.play('ring');
  }
  private fxSound(fx: Fx): void {
    const id = FX_SOUND[fx.k];
    if (!id || !this.s) return;
    if (fx.k === 'move' && fx.civ !== this.s.human) return;
    // 旁观时四家的动静叠在一起太吵，只听镜头里的
    if (this.s.human < 0 && 'tile' in fx) {
      const [x, y] = this.cam.tileToScreen(fx.tile);
      if (x < 0 || y < 0 || x > this.cam.w || y > this.cam.h) return;
    }
    if ((fx.k === 'built' || fx.k === 'grow') && ownerCiv(this.s, fx.tile) !== this.s.human) return;
    // 触地：两记闷响，从地里传来
    if (fx.k === 'lander') setTimeout(() => this.audio.play('found'), this.prefs.still ? 700 : LANDING_MS * TOUCH);
    const at = 'tile' in fx ? fx.tile : 'to' in fx ? fx.to : fx.path[0]!;
    this.audio.play(id, Math.max(-1, Math.min(1, (this.cam.tileToScreen(at)[0] / this.cam.w) * 2 - 1)));
  }

  /** 推进一回合。fast 用于快进。返回动画需要的毫秒数 */
  private step(fast: boolean): { ms: number; fx: Fx[]; fresh: LogEntry[] } {
    const s = this.s!;
    const mark = s.log[s.log.length - 1];
    const cap = s.human >= 0 ? capitalOf(s, s.human) : undefined;
    const wasLit = cap ? isLit(s, cap.tile) : true;
    const now = performance.now();
    const from = this.sunTurn(now);
    const fx = advance(s);
    if (!s.winner && s.human >= 0) fx.push(...runOrders(s, s.human));
    this.skipped.clear();
    const ms = Math.max(this.play(fx, fast), 0);
    this.sun = { from, to: s.turn, t0: now, dur: this.prefs.still ? 1 : fast ? 190 : 850 };
    const fresh = this.news(mark, false);
    this.audio.play('turn');
    if (cap && s.cities.includes(cap)) {
      const lit = isLit(s, cap.tile);
      if (lit !== wasLit && !isEclipse(s.turn) && !isEclipse(s.turn - 1)) this.audio.play(lit ? 'sunrise' : 'sunset');
    }
    this.save();
    return { ms: Math.max(ms, this.sun.dur), fx, fresh };
  }

  private endTurn(): void {
    const s = this.s;
    if (!s || s.winner || this.skipping) return;
    this.overlay.clear();
    this.deselectTargets();
    const { ms, fx } = this.step(false);
    if (s.winner) {
      this.curtain(fx, ms);
      return;
    }
    // 走完的队伍不再占着选择
    const u = unitById(s, this.unit);
    if (!u || !idleUnit(u, this.skipped)) this.unit = -1;
    if (cityById(s, this.city)?.civ !== s.human) this.city = -1;
    this.refresh();
    if (this.prefs.auto && this.unit < 0 && this.city < 0) {
      const step = nextStep(s, this.skipped, this.near);
      if (step.k === 'unit') this.focusUnit(step.id);
    }
  }

  /** 连续过回合，直到昼夜翻转、有坏消息、或需要拿主意 */
  private async skipAhead(): Promise<void> {
    const s = this.s;
    if (!s || s.winner || this.skipping) return;
    const cap = capitalOf(s, s.human);
    if (!cap) return;
    const lit = isLit(s, cap.tile);
    const near = (): number => {
      const v = visibleTo(s, s.human);
      const own = [...citiesOf(s, s.human).map((c) => c.tile), ...unitsOf(s, s.human).map((u) => u.tile)];
      return s.units.filter((u) => v[u.tile] && hostile(s, s.human, u.civ) && isMilitary(u) && own.some((t) => dist(t, u.tile) <= 3)).length;
    };
    this.skipping = true;
    this.pick({});
    let foes = near();
    for (let k = 0; k < 14; k++) {
      this.overlay.clear();
      const { ms, fx, fresh } = this.step(true);
      if (s.winner) {
        this.skipping = false;
        this.curtain(fx, ms);
        return;
      }
      this.refresh();
      const n = near();
      const todo = nextStep(s, new Set(unitsOf(s, s.human).map((u) => u.id)));
      const c = capitalOf(s, s.human);
      if (todo.k !== 'end' || n > foes || fresh.some((l) => l.tone === 'bad' || l.tone === 'big') || !c || isLit(s, c.tile) !== lit) break;
      foes = n;
      await new Promise((r) => setTimeout(r, this.prefs.still ? 60 : 210));
      if (this.s !== s) return;
      // 开了窗口、点了队伍，都是想停下来看看
      if (!this.skipping || this.modal || this.unit >= 0 || this.city >= 0) break;
    }
    this.skipping = false;
    this.refresh();
  }

  /** 胜负已分，等最后的动作演完再拉开终幕。若是来客到了，先把镜头推过去看它落地 */
  private curtain(fx: Fx[], ms: number): void {
    const s = this.s!;
    const guest = fx.find((f) => f.k === 'lander');
    this.pick({});
    if (guest) this.cam.flyTo(guest.tile, performance.now(), { scale: this.homeScale() * 1.2, shiftY: -this.cam.h * 0.1, dur: this.prefs.still ? 1 : 1500 });
    setTimeout(() => {
      // 等待期间可能已经回了标题或另开了一局
      if (this.s === s) this.finish();
    }, guest ? ms + 500 : Math.min(2600, ms + 300));
  }

  private next(): void {
    const s = this.s!;
    if (this.skipping) {
      this.skipping = false;
      return;
    }
    if (s.winner) return;
    const st = nextStep(s, this.skipped, this.near);
    if (st.k === 'offer') this.open({ k: 'diplo' });
    else if (st.k === 'doctrine') this.open({ k: 'doctrine' });
    else if (st.k === 'research') this.open({ k: 'tech', focus: null });
    else if (st.k === 'city') {
      // 抽屉已经开着还按，就把焦点送到第一样能造的东西上：列表滚进视野，键盘也接得下去
      if (this.city === st.id) document.querySelector<HTMLElement>('#city .pick:not([aria-disabled])')?.focus();
      else this.focusCity(st.id);
    }
    else if (st.k === 'unit') this.focusUnit(st.id);
    else this.endTurn();
  }

  private finish(): void {
    const s = this.s!;
    if (!s.winner || this.mode === 'finale') return;
    this.mode = 'finale';
    this.modal = null;
    this.pick({});
    const c = capitalOf(s, s.winner.civ);
    this.globe = { lat: 8, lon: c ? lonOf(c.tile) : 0 };
    this.audio.play(s.human < 0 || s.winner.civ === s.human ? 'victory' : 'defeat');
    // 旁观的局不动玩家自己的存档
    if (s.human >= 0) store.set(SAVE, 'null');
    this.refresh();
  }

  // ───────── 选择 ─────────

  private pick(o: { unit?: number; city?: number; tile?: number }): void {
    if (this.peeking) this.hover = -1;
    this.peeking = this.away = false;
    if ((this.city >= 0 && o.city === undefined) || (this.unit >= 0 && o.unit === undefined)) this.cam.settle(performance.now(), this.prefs.still ? 1 : 420);
    this.unit = o.unit ?? -1;
    if ((o.city ?? -1) !== this.city) this.shelved = new Set(o.city === undefined ? [] : this.toasts);
    this.city = o.city ?? -1;
    this.tile = o.tile ?? -1;
    this.deselectTargets();
    this.refresh();
  }
  private deselectTargets(): void {
    this.aiming = false;
    this.confirmAt = -1;
    this.disbanding = false;
  }
  /** 竖屏上，面板之间至少要给选中的那一格留出这么宽的缝 */
  private get sliver(): number {
    return Math.min(62, this.cam.hexPx) * 0.9;
  }
  /** 上下各被面板占去多少。面板有多高要画出来才量得到，所以先刷新界面再取景 */
  private covered(): { top: number; bottom: number } {
    const box = (q: string): DOMRect => $(q).getBoundingClientRect();
    const { w, h } = this.cam;
    const town = this.city >= 0;
    if (this.narrow) {
      const end = box(town ? '#city' : $('#unit').hidden ? '#dock' : '#unit').top;
      const low = Math.max(...['#menu', '#hint', '#toasts'].map(box).filter((b) => b.height > 0).map((b) => b.bottom));
      // 连一格都放不下，就当消息条不在
      return { top: end - low < this.sliver ? box('#menu').bottom : low, bottom: h - end };
    }
    // 小手机横过来，天象面板一直伸到屏幕正中
    const sky = box('#sky');
    return { top: h < 600 && sky.right > w / 2 - 30 ? sky.bottom : 0, bottom: town || $('#unit').hidden ? 0 : h - box('#unit').top };
  }
  /** 屏幕上这一点是不是压在哪块面板底下 */
  private buried(x: number, y: number): boolean {
    const r = this.cam.hexPx * 0.3;
    return [...document.querySelectorAll('#sky, #menu, #hint, #toasts > *, #tile, #unit, #city, #turn > .next')].some((el) => {
      const b = el.getBoundingClientRect();
      return b.width > 0 && x > b.left - r && x < b.right + r && y > b.top - r && y < b.bottom + r;
    });
  }
  /** 这一格在屏幕上，也没被哪块面板压着 */
  private bare(tile: number): boolean {
    const [x, y] = this.cam.tileToScreen(tile);
    const r = this.cam.hexPx * 0.3;
    return x > r && x < this.cam.w - r && y > r && y < this.cam.h - r && !this.buried(x, y);
  }
  /** 取景：把目标放到没被面板盖住的那一块的正中 */
  private fly(tile: number, force = false): void {
    const { w, h, hexPx } = this.cam;
    const [x, y] = this.cam.tileToScreen(tile);
    const town = this.city >= 0;
    // 竖屏上下都是面板，矮窗口里队伍卡占了小半屏：只在中间剩下的那一条里取景
    const slot = this.narrow || (h < 600 && !town);
    const { top, bottom } = this.covered();
    const mx = Math.min(180, w * 0.2);
    const my = Math.min(170, h * 0.24);
    const left = town && !this.narrow ? 400 : 0;
    const [y0, y1] = slot ? [top + hexPx / 2, h - bottom - hexPx * 0.7] : [my, h - Math.max(my, bottom + hexPx / 2)];
    // 已经在视野中央附近就别乱晃镜头；玩家自己缩放过的，也只平移，不改远近。镜头还在路上时，眼下的位置不作数
    if (!force && !this.cam.moving && x > mx + left && x < w - mx && y > y0 && y < y1 && hexPx > LEGIBLE - 2 && !this.buried(x, y)) return;
    // 小手机横着拿，左下角的格子卡一直伸到屏幕正中：再往右让一让
    const box = $('#tile');
    const past = slot && !this.narrow && !box.hasAttribute('data-aside') ? Math.max(0, box.getBoundingClientRect().right + hexPx / 2 + 8 - w / 2) : 0;
    // 镜头一走，鼠标底下就不再是原来那一格。停稳了再认，见 rehover
    if (this.mouse) this.setHover(-1);
    this.cam.flyTo(tile, performance.now(), {
      shiftX: left ? -196 : -past, shiftY: slot ? (bottom - top) / 2 : 0, loose: town || (slot && this.unit >= 0), dur: this.prefs.still ? 1 : 420, scale: Math.max(this.cam.scale, LEGIBLE / SQRT3),
    });
  }
  /** 刚看的那一格要是压在面板底下，就挪出来 */
  private unbury(tile: number): boolean {
    const [x, y] = this.cam.tileToScreen(tile);
    const under = this.buried(x, y);
    if (under) this.fly(tile, true);
    return under;
  }
  /** 钉住一格，或者放开。钉住的压在面板底下就挪出来：触屏上哪块面板都算；鼠标只看格子卡，不为别的乱晃镜头 */
  private pin(tile: number, off: boolean, touch: boolean): void {
    this.pick({ tile: off ? -1 : tile });
    if (!off && (touch || this.masked(tile))) this.unbury(tile);
  }
  /** 瞄完了，收起格子卡。镜头为它离开过队伍的，回到队伍身边 */
  private unpeek(): void {
    const back = this.away;
    this.away = false;
    this.setHover(-1);
    const u = unitById(this.s!, this.unit);
    if (back && u) this.fly(u.tile);
  }
  private focusUnit(id: number): void {
    const u = unitById(this.s!, id);
    if (!u) return;
    this.near = u.tile;
    this.pick({ unit: id });
    this.audio.play('select');
    this.fly(u.tile);
  }
  private focusCity(id: number): void {
    const c = cityById(this.s!, id);
    if (!c) return;
    this.near = c.tile;
    this.pick({ city: id });
    this.audio.play('select');
    this.fly(c.tile);
  }
  private cycleUnit(d: 1 | -1): void {
    const s = this.s!;
    const list = unitsOf(s, s.human).filter((u) => idleUnit(u, this.skipped));
    if (!list.length) return;
    const i = list.findIndex((u) => u.id === this.unit);
    this.focusUnit(list[(i + d + list.length) % list.length]!.id);
  }
  /** 行动完之后：还能动就留着，走不动了就跳到下一支 */
  private afterUnit(): void {
    const s = this.s!;
    const u = unitById(s, this.unit);
    this.deselectTargets();
    if (u) this.near = u.tile;
    if (u && u.mp > 0 && u.order === 'none') {
      this.refresh();
      return;
    }
    if (!u) this.unit = -1;
    this.refresh();
    if (!this.prefs.auto) return;
    const id = this.unit;
    const { turn } = s;
    setTimeout(() => {
      if (this.s !== s || s.turn !== turn || this.unit !== id || this.city >= 0 || this.modal || s.winner) return;
      const n = nextIdle(s, this.skipped, this.near);
      if (n) this.focusUnit(n.id);
      else this.pick({});
    }, this.prefs.still ? 60 : 420);
  }

  private tap(tile: number, touch: boolean): void {
    const s = this.s;
    if (!s || tile < 0) return;
    this.audio.play('click');
    if (this.mode !== 'play' || s.human < 0) {
      this.pin(tile, this.tile === tile, touch);
      return;
    }
    const u = unitById(s, this.unit);
    if (u && u.civ === s.human) {
      if (this.aiming) {
        this.command_move(u, tile);
        return;
      }
      if (this.hits.has(tile)) {
        // 触屏没有悬停预览：先看战果，再点一次才动手
        if (touch && this.confirmAt !== tile) {
          this.confirmAt = tile;
          this.refresh();
        } else this.attack(u, tile);
        return;
      }
      if (this.reach.has(tile) && !this.ours(tile)) {
        this.command_move(u, tile);
        return;
      }
    }
    // 同一格反复点：队伍 → 城市 → 另一支队伍 → 格子
    const list: { unit?: number; city?: number; tile?: number }[] = [];
    const units = unitsAt(s, tile).filter((x) => x.civ === s.human).sort((a, b) => Number(idleUnit(b, this.skipped)) - Number(idleUnit(a, this.skipped)));
    const c = cityAt(s, tile);
    const cityFirst = c?.civ === s.human && !(units[0] && idleUnit(units[0], this.skipped));
    if (c?.civ === s.human && cityFirst) list.push({ city: c.id });
    for (const x of units) list.push({ unit: x.id });
    if (c?.civ === s.human && !cityFirst) list.push({ city: c.id });
    if (!list.length) {
      this.pin(tile, this.tile === tile && !u, touch);
      return;
    }
    const at = list.findIndex((x) => (x.unit !== undefined && x.unit === this.unit) || (x.city !== undefined && x.city === this.city));
    const n = list[(at + 1) % list.length]!;
    if (n.unit !== undefined) this.focusUnit(n.unit);
    else if (n.city !== undefined) this.focusCity(n.city);
  }

  /** 有自己的城或队伍的格子：点一下是选中它们，不是走过去 */
  private ours(tile: number): boolean {
    const s = this.s!;
    return cityAt(s, tile)?.civ === s.human || unitsAt(s, tile).some((x) => x.civ === s.human);
  }
  private command_move(u: Unit, tile: number): void {
    if (this.hits.has(tile)) {
      this.attack(u, tile);
      return;
    }
    // 这回合走不动了，就改下回合的去处
    if (u.mp <= 0) {
      this.run({ t: 'order', unit: u.id, order: 'goto', to: tile });
      this.deselectTargets();
      this.refresh();
      return;
    }
    if (this.run({ t: 'move', unit: u.id, to: tile })) this.afterUnit();
    else this.refresh();
  }
  private attack(u: Unit, tile: number): void {
    if (this.run({ t: 'attack', unit: u.id, to: tile })) this.afterUnit();
  }
  private context(tile: number): void {
    const s = this.s;
    if (!s || tile < 0 || this.mode !== 'play' || s.human < 0) return;
    const u = unitById(s, this.unit);
    if (!u) {
      this.pick({ tile });
      return;
    }
    const c = cityAt(s, tile);
    const other = c && c.civ !== s.human ? c.civ : unitsAt(s, tile).find((x) => x.civ !== s.human)?.civ;
    if (other !== undefined && visibleTo(s, s.human)[tile] && !hostile(s, s.human, other)) {
      this.deny(`我们与${TRIBE[s.civs[other]!.tribe].name}并未交战。要动手，先去外交里宣战`);
      return;
    }
    this.command_move(u, tile);
  }

  // ───────── 命令 ─────────

  private open(m: Modal | null): void {
    this.modal = m;
    this.sure = false;
    this.asking = '';
    if (m) this.audio.play('select');
    this.render();
    const el = $('#modal');
    // 信条选了不能改：焦点停在窗体上，免得连按回车替玩家选定。研究随时能换，就停在「开始研究」上，全程按回车也走得下去
    const first = m && ((m.k === 'doctrine' && el.querySelector<HTMLElement>('.sheet')) || (m.k === 'tech' && el.querySelector<HTMLElement>('.begin .main:not([aria-disabled])')) || el.querySelector<HTMLElement>('.sheet button:not([aria-disabled])'));
    (m ? first || el : this.canvas).focus({ preventScroll: true });
  }

  private command(cmd: string, arg: string): void {
    const s = this.s;
    const u = s && unitById(s, this.unit);
    const c = s && cityById(s, this.city);
    switch (cmd) {
      // 标题与终局
      case 'pick-tribe':
        this.title.tribe = arg as TribeId;
        this.sure = false;
        return this.render();
      case 'pick-diff':
        this.title.difficulty = Number(arg);
        this.sure = false;
        return this.render();
      case 'new-game':
        // 还有没打完的一局时，先问一句
        if (!this.sure && this.saved()) {
          this.sure = true;
          return this.render();
        }
        return this.begin({ tribe: this.title.tribe, difficulty: this.title.difficulty, seed: (Date.now() ^ (Math.random() * 2 ** 31)) | 0 });
      case 'observe':
        return this.begin({ tribe: null, difficulty: 1, seed: (Date.now() ^ (Math.random() * 2 ** 31)) | 0 });
      case 'continue': {
        const k = this.saved();
        if (k) this.load(k);
        return;
      }
      case 'to-title':
        return this.toTitle();
      case 'restart':
        if (s && s.human < 0) return this.toTitle();
        if (!this.sure) {
          this.sure = true;
          return this.render();
        }
        store.set(SAVE, 'null');
        return this.toTitle();
      case 'reveal':
        this.revealed = true;
        this.mode = 'play';
        return this.refresh();
      // 窗口
      case 'open': {
        const [k, tab] = arg.split(':') as [string, string | undefined];
        if (k === 'codex') return this.open({ k, tab: tab ?? 'how' });
        if (k === 'tech') return this.open({ k, focus: null });
        return this.open({ k } as Modal);
      }
      case 'close-modal':
        return this.open(null);
      case 'mute':
        return this.command('pref', 'mute');
      case 'pref': {
        const k = arg as keyof Prefs;
        this.prefs[k] = !this.prefs[k];
        if (k === 'mute') this.audio.setMuted(this.prefs.mute);
        store.set(PREFS, JSON.stringify(this.prefs));
        return this.refresh();
      }
      case 'hint-ok':
        this.hintSeen.add(arg);
        store.set(SEEN, JSON.stringify([...this.hintSeen]));
        return this.render();
      case 'pause':
        this.paused = !this.paused;
        return this.render();
      case 'close': {
        const c = s && cityById(s, this.city);
        this.pick({});
        // 竖屏的抽屉占了大半屏，收起以后把城放回正中
        if (c && this.narrow) this.fly(c.tile, true);
        return;
      }
      case 'fly': case 'toast': {
        // 消息点过就收起来，大事记里还找得到
        const at = cmd === 'toast' ? this.toasts.findIndex((t) => toastKey(t) === Number(arg)) : -1;
        const tile = cmd === 'fly' ? Number(arg) : at >= 0 ? this.toasts.splice(at, 1)[0]!.tile : -1;
        this.renderToasts();
        if (tile >= 0 && s) {
          this.modal = null;
          this.pick({ tile });
          this.fly(tile, true);
        } else if (s) this.renderCards();
        return;
      }
    }
    if (!s || s.human < 0) return;
    switch (cmd) {
      case 'next': return this.next();
      case 'end-turn': case 'skip': {
        // 按钮收起来的时候，快捷键也不作数：先把那件事定下来
        const { k } = nextStep(s, this.skipped, this.near);
        if (k === 'offer' || k === 'doctrine' || (cmd === 'skip' && k !== 'end' && k !== 'unit')) return this.next();
        return cmd === 'skip' ? void this.skipAhead() : this.endTurn();
      }
      case 'cold': {
        const list = coldUnits(s);
        const at = list.findIndex((x) => x.id === this.unit);
        if (list.length) this.focusUnit(list[(at + 1) % list.length]!.id);
        return;
      }
      case 'goto-capital': {
        const cap = capitalOf(s, s.human);
        if (cap) {
          this.pick({ city: cap.id });
          this.fly(cap.tile, true);
        }
        return;
      }
      case 'tech-focus':
        this.modal = { k: 'tech', focus: arg as TechId };
        return this.render();
      case 'research':
        if (this.run({ t: 'research', tech: arg as TechId })) {
          this.audio.play('select');
          this.modal = null;
        }
        return this.refresh();
      case 'doctrine':
        if (this.run({ t: 'doctrine', id: arg as never })) this.audio.play('doctrine');
        this.modal = pendingDoctrine(s.civs[s.human]!) >= 0 ? { k: 'doctrine' } : null;
        return this.refresh();
      case 'answer': {
        const [from, yes] = arg.split(':');
        this.run({ t: 'answer', from: Number(from), yes: yes === '1' });
        return this.refresh();
      }
      case 'diplo': {
        const [t, civ] = arg.split(':');
        if ((t === 'break' || t === 'war') && this.asking !== arg) {
          this.asking = arg;
          return this.render();
        }
        this.asking = '';
        this.run({ t, civ: Number(civ) } as Action);
        return this.refresh();
      }
      // 城市
      case 'city-step': {
        const list = citiesOf(s, s.human);
        const i = list.findIndex((x) => x.id === this.city);
        return this.focusCity(list[(i + Number(arg) + list.length) % list.length]!.id);
      }
      case 'rename':
        return this.rename();
    }
    if (c) {
      const id = c.id;
      const acts: Record<string, () => Action> = {
        build: () => ({ t: 'build', city: id, item: parseItem(arg) }),
        enqueue: () => ({ t: 'enqueue', city: id, item: parseItem(arg) }),
        dequeue: () => ({ t: 'dequeue', city: id, at: Number(arg) }),
        rush: () => ({ t: 'rush', city: id }),
        focus: () => ({ t: 'focus', city: id, focus: arg as never }),
        vigil: () => ({ t: 'vigil', city: id, on: !c.vigil }),
        launch: () => ({ t: 'launch', city: id }),
      };
      const a = acts[cmd];
      if (a) {
        const ok = this.run(a());
        if (ok) this.audio.play('click');
        this.refresh();
        // 队伍造了一支还能再造，按钮留在原处。焦点不挪开，接着按回车就总在选它；挪到「正在造」那一块，用键盘的人还在抽屉里
        if (ok && cmd === 'build') document.querySelector<HTMLElement>('#city .making')?.focus({ preventScroll: true });
        return;
      }
    }
    if (u) {
      const unit = u.id;
      switch (cmd) {
        case 'found':
          if (this.run({ t: 'found', unit })) {
            const n = s.cities[s.cities.length - 1]!;
            this.focusCity(n.id);
          }
          return;
        case 'aim':
          this.aiming = !this.aiming;
          return this.refresh();
        case 'halt':
          this.run({ t: 'order', unit, order: 'none' });
          return this.refresh();
        case 'attack':
          return this.attack(u, Number(arg));
        case 'cut':
          if (this.run({ t: 'cut', unit })) this.afterUnit();
          return;
        case 'explore': {
          if (!this.run({ t: 'order', unit, order: 'explore' })) return;
          const mark = s.log[s.log.length - 1];
          this.play(runOrders(s, s.human, unit));
          this.news(mark, true);
          this.save();
          // 命令没走成，说清楚为什么
          if (unitById(s, unit)?.order === 'none') {
            const v = visibleTo(s, s.human);
            this.deny(s.units.some((x) => v[x.tile] && hostile(s, s.human, x.civ) && isMilitary(x) && dist(x.tile, u.tile) <= 2)
              ? `敌人就在两格之内，${UNIT[u.type].name}不敢自己走，请你来指路` : '附近能去的地方都走遍了。换个方向走几步，或者让他待命');
          }
          return this.afterUnit();
        }
        case 'fortify': case 'sleep':
          this.audio.play('click');
          if (this.run({ t: 'order', unit, order: cmd })) this.afterUnit();
          return;
        case 'skip-unit':
          this.skipped.add(unit);
          this.unit = -1;
          return this.afterUnit();
        case 'disband':
          if (!this.disbanding) {
            this.disbanding = true;
            return this.refresh();
          }
          if (this.run({ t: 'disband', unit })) this.afterUnit();
      }
    }
  }

  private rename(): void {
    const c = cityById(this.s!, this.city);
    const h = document.querySelector<HTMLElement>('#city h2');
    if (!c || !h || h.querySelector('input')) return;
    const i = document.createElement('input');
    i.value = c.name;
    i.maxLength = 8;
    i.setAttribute('aria-label', '城市名');
    const old = [...h.childNodes];
    h.replaceChildren(i);
    i.focus();
    i.select();
    let done = false;
    const commit = (keep: boolean): void => {
      if (done) return;
      done = true;
      if (keep && i.value.trim() && this.s) this.run({ t: 'rename', city: c.id, name: i.value });
      // 只换回城名这一处，不重建抽屉：正按着的那个按钮才收得到点击
      old.at(-1)!.textContent = c.name;
      h.replaceChildren(...old);
    };
    i.addEventListener('blur', () => commit(true));
    i.addEventListener('keydown', (e) => {
      e.stopPropagation();
      // 输入法还在组词
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter') commit(true);
      if (e.key === 'Escape') commit(false);
    });
  }

  // ───────── 输入 ─────────

  private bind(): void {
    addEventListener('resize', () => this.resize());
    for (const on of ['pointerdown', 'keydown']) document.addEventListener(on, () => this.audio.unlock(), { capture: true });
    // 在窗里拖选文字、到窗外才松手，不算点了外面
    let backdrop = false;
    document.addEventListener('pointerdown', (e) => { backdrop = (e.target as Element).id === 'modal'; }, { capture: true });
    document.addEventListener('click', (e) => {
      const el = (e.target as Element).closest<HTMLElement>('[data-cmd]');
      if (el && e.detail > 0) {
        // 鼠标点过的按钮不留焦点，不然接着按空格、回车就成了重按它。被拦下的那一下也一样
        el.blur();
        const queue = el.dataset.cmd === 'dequeue' && this.s ? cityById(this.s, this.city)?.queue.length : undefined;
        if (this.strayed(e, `${el.dataset.cmd}:${el.dataset.arg ?? ''}`, String(queue ?? (el.closest('#unit') ? this.unit : '')))) return;
      }
      if (!el) {
        if (backdrop && (e.target as Element).id === 'modal' && this.modal && this.modal.k !== 'doctrine' && !this.strayed(e, 'backdrop')) this.open(null);
        return;
      }
      this.hideTip();
      if (el.getAttribute('aria-disabled') === 'true') {
        if (el.dataset.tip) this.deny(el.dataset.tip);
        return;
      }
      // 双击不能一口气穿过「确定吗」
      if (e.detail > 1 && ['new-game', 'restart', 'disband', 'diplo'].includes(el.dataset.cmd!)) return;
      this.command(el.dataset.cmd!, el.dataset.arg ?? '');
    });
    this.bindTips();
    this.bindMap();
    addEventListener('keydown', (e) => this.key(e));
  }

  /** 上一下点在哪、点中了什么、是对谁下的令 */
  private tapped = { key: '', of: '', t: -1e9, x: 0, y: 0 };
  /**
   * 连击的第二下只认第一下点中的那样东西。界面一变，同一处可能已经换成别的按钮：
   * 建造列表少了一行，研究窗关掉露出「快进」，抽屉正好在手指底下弹出来。
   * 按钮还是那个，对象换了也不行：「待命」已经是下一支队伍的，队列里后一项补到了 ✕ 底下。
   * 鼠标连击挪不出几个像素，挪开了就是另点一处：地图缩到最小，隔壁那一格就在二十来个像素外。手指没这么准，放宽些。
   */
  private strayed(e: MouseEvent, key: string, of = ''): boolean {
    const l = this.tapped;
    const soon = e.timeStamp - l.t < 500 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < ((e as PointerEvent).pointerType === 'mouse' ? 7 : 24);
    // 只换了对象的，只拦连击里的第二下：有人就是一下接一下，把队伍挨个跳过
    if (key !== l.key ? e.detail > 1 || soon : of !== l.of && (e.detail === 2 || soon)) return true;
    this.tapped = { key, of, t: e.timeStamp, x: e.clientX, y: e.clientY };
    return false;
  }
  /** 点这一格，是哪支队伍要动手、动身。只是选中、看看的，为空 */
  private doer(tile: number): string {
    return this.aiming || this.hits.has(tile) || (this.reach.has(tile) && !this.ours(tile)) ? `${this.unit}:${this.confirmAt}` : '';
  }

  private bindMap(): void {
    const el = this.canvas;
    const live = new Map<number, { x: number; y: number }>();
    let start = { x: 0, y: 0 };
    let dragged = false;
    let pinch = 0;
    let held = 0;
    /** 长按看过的那一格；以及那之前，选中的队伍露在外面没有 */
    let looked = -1;
    let near = false;
    const tileOf = (e: PointerEvent): number => this.cam.tileAtScreen(e.offsetX, e.offsetY);
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      live.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
      this.mouse = e.pointerType === 'mouse' ? [e.offsetX, e.offsetY] : null;
      if (live.size === 1) {
        start = { x: e.offsetX, y: e.offsetY };
        dragged = false;
        looked = -1;
        clearTimeout(held);
        if (e.pointerType !== 'mouse')
          held = window.setTimeout(() => {
            if (dragged || live.size !== 1) return;
            dragged = true;
            // 触屏没有悬停：长按就是看一眼这一格。正选着队伍的，队伍和指路都留着，连怎么走过去一起画出来
            const t = tileOf(e);
            if (!this.s || t < 0) return;
            looked = t;
            const u = unitById(this.s, this.unit);
            near = !!u && this.bare(u.tile);
            this.peeking = !!u;
            if (this.peeking) this.setHover(t);
            else this.pick({ tile: t });
          }, 480);
      } else {
        // 放上第二根手指就是要缩放，不是看完了
        dragged = true;
        looked = -1;
        this.away = false;
        const [a, b] = [...live.values()] as [{ x: number; y: number }, { x: number; y: number }];
        pinch = Math.hypot(a.x - b.x, a.y - b.y);
      }
    });
    el.addEventListener('pointermove', (e) => {
      const p = live.get(e.pointerId);
      if (e.pointerType === 'mouse') this.mouse = [e.offsetX, e.offsetY];
      if (!p) {
        if (e.pointerType !== 'mouse') return;
        // 带触屏的电脑：刚用手指瞄着一格，又换回了鼠标
        if (this.peeking) this.setHover(-1);
        this.follow(this.mouse!, tileOf(e));
        return;
      }
      if (live.size === 1) {
        const far = Math.hypot(e.offsetX - start.x, e.offsetY - start.y) >= 7;
        if (!dragged && !far) return;
        if (far) {
          looked = -1;
          this.away = false;
        }
        dragged = true;
        this.cam.pan(e.offsetX - p.x, e.offsetY - p.y);
      } else if (live.size === 2) {
        const mid0 = [...live.values()].reduce((m, q) => ({ x: m.x + q.x / 2, y: m.y + q.y / 2 }), { x: 0, y: 0 });
        live.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
        const [a, b] = [...live.values()] as [{ x: number; y: number }, { x: number; y: number }];
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        this.cam.pan(mid.x - mid0.x, mid.y - mid0.y);
        if (pinch > 0) this.cam.zoomAt(mid.x, mid.y, d / pinch);
        pinch = d;
        return;
      }
      live.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    });
    const up = (e: PointerEvent): void => {
      clearTimeout(held);
      const had = live.delete(e.pointerId);
      if (looked >= 0 && this.unbury(looked) && this.peeking && near) this.away = true;
      looked = -1;
      this.rehover();
      if (!had || dragged || e.type === 'pointercancel') return;
      const t = tileOf(e);
      if (e.button === 2) this.context(t);
      else if (e.button === 0 && !this.strayed(e, 'map', this.doer(t))) this.tap(t, e.pointerType !== 'mouse');
    };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    // 触屏一抬手也算离开，瞄着的那一格要留到下次碰屏幕
    el.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse') return;
      this.mouse = null;
      this.setHover(-1);
    });
    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 32 : 1;
      if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) this.cam.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * unit * (e.ctrlKey ? 0.01 : 0.0014)));
      else this.cam.pan(-e.deltaX * unit, 0);
      this.rehover();
    }, { passive: false });
  }

  /** 鼠标走到了地图的 at 这一点，底下是 tile 这一格 */
  private follow(at: readonly [number, number], tile: number): void {
    const { tile: card, unit } = this.home;
    if ((card && covers(card, at)) || (unit && covers(unit, at))) this.setHover(-1);
    // 还是那一格，可说它的卡片盖到鼠标底下来了：重摆一次
    else if (tile === this.hover && this.tile >= 0 && tile !== this.tile && covers($('#tile').getBoundingClientRect(), at)) this.renderCards();
    else this.setHover(tile);
  }
  private setHover(tile: number): void {
    if (tile < 0) this.peeking = false;
    if (tile === this.hover || !this.s) return;
    this.hover = tile;
    this.renderCards();
  }
  /** 鼠标没动，镜头动了：底下已经换了一格。钉住了某格的先不换，免得卡片自己翻篇 */
  private rehover(): void {
    if (this.mouse && this.tile < 0 && !this.cam.moving) this.setHover(this.cam.tileAtScreen(...this.mouse));
  }

  private key(e: KeyboardEvent): void {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    // 按住不放，只有挪镜头和缩放接着走，别的只算按了一下：不然快进停下来又接着跑，几支队伍一起待命，窗口开开关关
    if (e.repeat && !/^(Arrow.+|[-+=])$/.test(k)) {
      if (k === 'Enter' || k === ' ') e.preventDefault();
      return;
    }
    if (k === 'Escape') {
      if (this.modal && this.modal.k !== 'doctrine') this.open(null);
      else if (this.modal) return;
      else if (this.aiming || this.confirmAt >= 0) {
        this.deselectTargets();
        this.refresh();
      } else if (this.unit >= 0 || this.city >= 0 || this.tile >= 0) this.pick({});
      else if (this.mode === 'play') this.open({ k: 'menu' });
      return;
    }
    const onButton = e.target instanceof HTMLButtonElement;
    const opens: Record<string, string> = { t: 'tech', r: 'diplo', v: 'victory', j: 'codex:how' };
    if (this.mode === 'play' && opens[k]) {
      const same = this.modal && opens[k]!.startsWith(this.modal.k);
      if (same) this.open(null);
      else if (this.s!.human >= 0 || k === 'j') this.command('open', opens[k]!);
      return;
    }
    if (k === 'm') return this.command('mute', '');
    if (this.modal || this.mode !== 'play') return;
    const pan = { ArrowLeft: [90, 0], ArrowRight: [-90, 0], ArrowUp: [0, 90], ArrowDown: [0, -90] }[k];
    if (pan) {
      e.preventDefault();
      this.cam.pan(pan[0]!, pan[1]!);
      this.rehover();
      return;
    }
    const map: Record<string, string> = { b: 'found', g: 'aim', e: 'explore', f: 'fortify', z: 'sleep', x: 'cut', n: 'skip', c: 'goto-capital' };
    if (k === 'Enter' && !(onButton && e.target !== document.querySelector('.next'))) {
      e.preventDefault();
      this.command(e.shiftKey ? 'end-turn' : 'next', '');
    } else if (k === ' ') {
      if (onButton) return;
      e.preventDefault();
      if (this.unit >= 0) this.command('skip-unit', '');
      else this.command('next', '');
    } else if (k === '+' || k === '=' || k === '-') {
      this.cam.zoomAt(this.cam.w / 2, this.cam.h / 2, k === '-' ? 0.8 : 1.25);
      this.rehover();
    } else if (k === '.' || k === ',') this.cycleUnit(k === '.' ? 1 : -1);
    else if (k === 'y') this.command('pref', 'yields');
    // 队伍的快捷键只在卡片上有这个按钮时才算数，免得拓荒队按 E 自己走丢
    else if (map[k] && (k === 'n' || k === 'c' || document.querySelector(`#unit:not([hidden]) [data-cmd="${map[k]}"]`))) this.command(map[k]!, '');
  }

  private hideTip(): void {
    $('#tip').hidden = true;
  }
  private bindTips(): void {
    const tip = $('#tip');
    let timer = 0;
    let at: Element | null = null;
    const show = (el: HTMLElement): void => {
      if (!el.isConnected || !el.dataset.tip) return;
      tip.textContent = el.dataset.tip;
      tip.hidden = false;
      const r = el.getBoundingClientRect();
      const b = tip.getBoundingClientRect();
      // 抽屉右边有空地就放到那里，不压住上下几行
      const edge = el.closest('#city')?.getBoundingClientRect().right ?? Infinity;
      if (edge + b.width + 16 < innerWidth) {
        tip.style.transform = `translate(${edge + 8}px,${Math.max(8, Math.min(innerHeight - b.height - 8, r.top + (r.height - b.height) / 2))}px)`;
        return;
      }
      const x = Math.max(8, Math.min(innerWidth - b.width - 8, r.left + r.width / 2 - b.width / 2));
      const above = r.top - b.height - 8;
      tip.style.transform = `translate(${x}px,${above > 8 ? above : r.bottom + 8}px)`;
    };
    // 触屏没有悬停：按住不放出说明，松手不算点；点在没有命令的东西上，也出说明
    let press = 0;
    let told = false;
    let finger = false;
    /** 上一次在地图上抬手的时刻 */
    let lifted = -1e9;
    document.addEventListener('pointerdown', (e) => {
      if (this.peeking && e.target === this.canvas) this.setHover(-1);
      finger = e.pointerType !== 'mouse';
      lifted = -1e9;
      told = false;
      clearTimeout(press);
      if (!finger) return;
      this.hideTip();
      const el = (e.target as Element).closest<HTMLElement>('[data-tip]');
      if (el) press = window.setTimeout(() => {
        told = true;
        show(el);
      }, 450);
    }, { capture: true });
    for (const on of ['pointerup', 'pointercancel'] as const) document.addEventListener(on, (e) => {
      if (e.target === this.canvas) lifted = e.timeStamp;
      clearTimeout(press);
      if (told) setTimeout(() => { told = false; }, 400);
    }, { capture: true });
    // 按着按着变成了滚动：说明跟不上那一行，收起来
    document.addEventListener('scroll', (e) => {
      this.hideTip();
      // 横着翻开了没有，样式要用，见 .tree。窗口重画时会照原处滚回去，也走这里
      if (e.target instanceof Element && e.target.matches('.tree')) e.target.classList.toggle('away', e.target.scrollLeft > 0);
    }, { capture: true, passive: true });
    // 链接和改名的输入框照旧弹系统菜单，好打开新页、粘贴
    document.addEventListener('contextmenu', (e) => { if (finger && !(e.target as Element).closest('a, input')) e.preventDefault(); });
    document.addEventListener('click', (e) => {
      const hit = e.target as Element;
      // 手指按下时还在地图上，抬手时底下可能已经换成了队伍卡的按钮：这一下不归它
      const slip = hit !== this.canvas && e.detail > 0 && e.timeStamp - lifted < 400;
      // 正瞄着一格时碰了地图以外的地方：等这一下点完再收格子卡，不然底下刚露出来的「建城」会接住它。点卡上的说明则不收
      if (!slip && this.peeking && hit !== this.canvas && !hit.closest('#tile [data-tip]')) {
        // 点了卡片再连一下，第二下也别让「建城」接住，见 strayed
        if (hit.closest('#tile')) this.tapped = { key: 'peek', of: '', t: e.timeStamp, x: e.clientX, y: e.clientY };
        setTimeout(() => { if (this.peeking) this.unpeek(); });
      }
      if (slip || told) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const el = hit.closest<HTMLElement>('[data-tip]');
      if (finger && el && !el.closest('[data-cmd]')) show(el);
    }, { capture: true });
    document.addEventListener('pointerover', (e) => {
      const el = e.pointerType === 'mouse' ? (e.target as Element).closest<HTMLElement>('[data-tip]') : null;
      const to = (e.target as Element).closest<HTMLElement>('[data-arg^="link:"]')?.dataset.arg?.slice(5);
      const from = this.s && cityById(this.s, this.city);
      const dest = to && this.s ? cityById(this.s, Number(to)) : undefined;
      this.linkPath = from && dest ? planLink(this.s!, this.s!.civs[from.civ]!, from, dest) : null;
      if (el === at) return;
      at = el;
      clearTimeout(timer);
      tip.hidden = true;
      if (!el) return;
      timer = window.setTimeout(() => show(el), 320);
    });
  }

  // ───────── 刷新 ─────────

  private resize(): void {
    this.dpr = Math.min(2, devicePixelRatio || 1);
    const w = innerWidth;
    const h = innerHeight;
    // 地形是全屏着色，高分屏上降到 1.5 倍足够
    const gd = Math.min(1.5, this.dpr);
    this.glCanvas.width = Math.round(w * gd);
    this.glCanvas.height = Math.round(h * gd);
    this.canvas.width = Math.round(w * this.dpr);
    this.canvas.height = Math.round(h * this.dpr);
    // 选中的队伍、城，或者正看着的那一格，转屏以前看得见的，转过来也得看得见；玩家自己拖开的就不去拉回来
    const at = !this.s || this.mode !== 'play' ? -1 : this.peeking ? this.hover : ((unitById(this.s, this.unit) ?? cityById(this.s, this.city))?.tile ?? this.tile);
    const [x, y] = at < 0 ? [-1, -1] : this.cam.tileToScreen(at);
    const seen = at >= 0 && (this.cam.moving || (x > 0 && x < this.cam.w && y > 0 && y < this.cam.h));
    // 南极的城市要能露到底部面板上方，北极的要能露到时间面板下方
    this.cam.resize(w, h);
    this.cam.over = this.narrow ? { top: h * 0.36, bottom: h * 0.68 } : { top: 150, bottom: 220 };
    this.cam.rest = this.narrow ? { top: h * 0.3, bottom: h * 0.28 } : this.cam.over;
    this.cam.clamp();
    this.drawn = '';
    this.dialKey = '';
    if (document.querySelector('#boot')) return;
    this.render();
    // 本来就露着的不动，免得窗口只改了几个像素，镜头就晃一下
    if (seen && (this.cam.moving || !this.bare(at))) this.fly(at, true);
    else this.rehover();
  }

  /** 状态变了：重算可达范围、格子贴图与全部界面 */
  private refresh(): void {
    const s = this.s;
    if (s) {
      const u = unitById(s, this.unit);
      const mine = !!u && u.civ === s.human && this.mode === 'play' && !s.winner;
      this.reach = mine ? reachable(s, u) : new Set();
      this.hits = mine ? attackable(s, u) : new Set();
      this.paths = mine ? explorePaths(s, u, { fog: true }) : new Map();
      this.nights = s.human >= 0 && this.mode === 'play' ? vigils(s, s.human) : new Map();
      this.paintTiles();
    }
    this.render();
  }

  private paintTiles(): void {
    const s = this.s!;
    const { eye } = this;
    const me = eye >= 0 ? s.civs[eye]! : null;
    const vis = me ? visibleTo(s, eye) : null;
    const d = new Uint8Array(N * 4);
    const u = unitById(s, this.unit);
    this.sites = new Set(u?.type === 'settler' && u.civ === s.human ? suggestSites(s, s.human, u.tile) : []);
    for (let i = 0; i < N; i++) {
      const known = !me || isExplored(me, i);
      d[i * 4] = !known ? 0 : !vis || vis[i] ? 2 : 1;
      d[i * 4 + 1] = known ? ownerCiv(s, i) + 1 : 0;
      d[i * 4 + 2] = (this.reach.has(i) ? MARK.reach : 0) | (this.hits.has(i) ? MARK.attack : 0) | (this.sites.has(i) ? MARK.site : 0);
      d[i * 4 + 3] = TERRAIN_CODE[terrainAt(s, i)]!;
    }
    this.terrain.setTiles(d);
    this.tilesVersion++;
  }

  private render(): void {
    const { s } = this;
    const root = document.documentElement;
    const screen = $('#screen');
    root.dataset.mode = this.mode;
    root.toggleAttribute('data-still', this.prefs.still);
    $('#hud').hidden = this.mode !== 'play';
    // 标题页和终幕同用一块地方，换过来要从头看起。藏起来以后就改不动了，所以赶在前头
    if (screen.dataset.of !== this.mode) {
      screen.dataset.of = this.mode;
      screen.scrollTop = 0;
    }
    screen.hidden = this.mode === 'play';
    if (this.mode === 'title') {
      const k = this.saved();
      put(screen, titleHtml({ ...this.title, sure: this.sure, save: k ? { turn: k.turn, tribe: k.civs[k.human]!.tribe } : null }));
    } else if (this.mode === 'finale') put(screen, finaleHtml(s!));
    if (this.mode === 'play' && s) {
      const cap = s.human >= 0 ? capitalOf(s, s.human) : undefined;
      const lit = cap ? isLit(s, cap.tile) : s.human >= 0 ? isLit(s, unitsOf(s, s.human)[0]?.tile ?? 0) : false;
      root.dataset.sky = lit ? 'day' : cap && !cap.awake ? 'sleep' : 'night';
      this.castShadows(cap?.tile ?? unitsOf(s, Math.max(0, s.human))[0]?.tile ?? 0, lit);
      put($('#stats'), s.human >= 0 ? statsHtml(s) : observerHtml(s));
      root.style.setProperty('--sky-h', `${$('#sky').offsetHeight}px`);
      put($('#menu'), menuHtml(s, this.audio.muted));
      // 胜负已分、终幕还没拉开时先空着，免得多点一下就回了标题
      put($('#turn'), s.winner && !this.revealed ? '' : s.human < 0 || s.winner ? watchHtml(this.paused, !!s.winner) : turnHtml(s, nextStep(s, this.skipped, this.near), this.skipping));
      this.renderToasts();
      this.renderCards();
      this.audio.setScene({ night: this.gloom(cap?.tile ?? unitsOf(s, Math.max(0, s.human))[0]?.tile ?? 0), era: s.human >= 0 ? eraOf(s.civs[s.human]!) : 2, tension: this.tension() });
    } else {
      root.dataset.sky = 'night';
      this.audio.setScene({ night: 1, era: 0, tension: 0 });
    }
    this.renderModal();
    this.readInk();
    this.paintStills(performance.now());
  }

  /** 面板的影子跟着首都的太阳走：早上朝西，傍晚朝东，正午最短 */
  private castShadows(tile: number, lit: boolean): void {
    const st = document.documentElement.style;
    const h = ((((lonOf(tile) - subLon(this.s!.turn) + 180) % 360) + 360) % 360) - 180;
    st.setProperty('--sun-x', lit ? `${((h / 90) * 16).toFixed(1)}px` : '0px');
    st.setProperty('--sun-y', lit ? `${(3 + (Math.abs(h) / 90) * 5).toFixed(1)}px` : '0px');
  }
  /** 声音里的天色：白天 0，深夜 1，晨昏前后各三回合慢慢过渡 */
  private gloom(tile: number): number {
    const s = this.s!;
    if (isEclipse(s.turn)) return isLit(s, tile) ? 0 : 1;
    if (s.terrain[tile] === 'e') return 0;
    return Math.max(0, Math.min(1, (Math.abs(hourAngle(tile, s.turn)) - 60) / 60));
  }
  private tension(): number {
    const s = this.s!;
    if (s.human < 0) return 0;
    const v = visibleTo(s, s.human);
    const own = citiesOf(s, s.human);
    const near = s.units.filter((u) => v[u.tile] && hostile(s, s.human, u.civ) && isMilitary(u) && own.some((c) => dist(c.tile, u.tile) <= 4)).length;
    const war = s.relations[s.human]!.some((r) => r.war);
    return Math.min(1, near * 0.3 + (war ? 0.3 : 0) + (s.civs.some((c) => c.ringOn || c.arkArrives >= 0 || c.capsHeld >= 0) ? 0.4 : 0));
  }

  private renderToasts(): void {
    const tucked = (this.narrow || this.cam.h <= 480) && this.city >= 0;
    put($('#toasts'), toastsHtml(tucked ? this.toasts.filter((t) => !this.shelved.has(t)) : this.toasts, tucked ? 0 : this.toastMore));
    this.crowd();
  }
  /**
   * 小屏上几块面板和队伍卡、主按钮挤到一处时谁让谁。首领的话先让：队伍卡正用着。
   * 消息条先只留一条；还放不下，坏消息和大事压过首领的话，寻常的等队伍调完再看。
   * 坏消息和「办不到」的缘由无论如何要看得见：实在没地方就压在队伍卡上，点一下收走。
   * 竖屏上钉住一格，说明横贯全宽，也照这个次序让出一格宽来，好看见说的是哪里。
   */
  private crowd(): void {
    const root = document.documentElement;
    for (const k of ['data-few', 'data-hush']) root.removeAttribute(k);
    const [list, hint] = [$('#toasts'), $('#hint')];
    if (this.cam.w > 1000 && this.cam.h > 540) return;
    // 两张卡片说的是地图上的某一格，上头要露出一格宽来；主按钮只要不被压着
    const gap = this.narrow ? this.sliver : 0;
    const keep: [string, number][] = [['#unit', gap], ['#turn', 0]];
    if (this.narrow && this.tile >= 0) keep.push(['#tile', gap]);
    const clash = (el: HTMLElement): boolean => {
      const a = el.getBoundingClientRect();
      return a.height > 0 && keep.some(([q, room]) => {
        const b = $(q).getBoundingClientRect();
        return b.height > 0 && a.bottom + room > b.top && a.right > b.left && a.left < b.right;
      });
    };
    if (clash(hint)) hint.hidden = true;
    if (!clash(list)) return;
    root.setAttribute('data-few', '');
    if (!clash(list)) return;
    const tone = this.toasts[0]?.tone;
    if (tone === 'bad' || tone === 'big') hint.hidden = true;
    if (tone !== 'bad' && clash(list)) root.setAttribute('data-hush', '');
  }

  private renderCards(): void {
    const s = this.s!;
    const u = unitById(s, this.unit);
    const c = cityById(s, this.city);
    const drawer = $('#city');
    drawer.hidden = !c;
    if (c && !drawer.querySelector('input')) put(drawer, cityHtml(s, c));
    // 换了一座城，或关掉再开，都从头看起；同一座城里点来点去则不动
    const of = c ? String(c.id) : '';
    if (drawer.dataset.of !== of) {
      drawer.dataset.of = of;
      // 吸顶的东西量不准，先回到顶上再量
      drawer.scrollTop = 0;
      // 窗口矮，要紧的东西露不出来，就一打开停在那里：先看能不能发射，再看城里有没有活干
      const [head, launch, idle, list] = ['header', '.launch', '.making.empty', '.opts'].map((q) => drawer.querySelector<HTMLElement>(q));
      const low = (el: HTMLElement | null | undefined, more: number): boolean => !!el && el.offsetTop + more > drawer.clientHeight;
      const to = launch ? (low(launch, launch.offsetHeight + 8) ? launch : null) : idle && low(list, 230) ? idle : null;
      if (head && to) drawer.scrollTop = to.offsetTop - head.offsetHeight - 4;
    }
    drawer.style.setProperty('--head', `${drawer.querySelector<HTMLElement>('header')?.offsetHeight ?? 0}px`);
    const card = $('#unit');
    card.hidden = !u || this.peeking;
    if (u) {
      const at = this.confirmAt >= 0 ? this.confirmAt : this.hits.has(this.hover) ? this.hover : -1;
      const o = at >= 0 ? odds(s, u, at) : null;
      const foe = at >= 0 ? (cityAt(s, at)?.name ?? UNIT[unitsAt(s, at).find((x) => x.civ !== s.human)?.type ?? 'scout'].name) : '';
      put(card, unitHtml(s, u, { aiming: this.aiming, target: o ? { tile: at, odds: o, name: `「${foe}」`, confirm: this.confirmAt >= 0 } : null, disbanding: this.disbanding, trip: this.paths.get(u.goto)?.turns ?? null }));
      this.paintStills(performance.now());
    }
    // 指着敌人，卡片会多出一行胜算、往上长一截。那一截盖到了鼠标，就让鼠标穿过去，不然一指过去就丢
    const row = card.hidden ? null : card.querySelector('[data-glance]');
    const r = card.getBoundingClientRect();
    const top = row ? r.top + row.getBoundingClientRect().bottom - row.previousElementSibling!.getBoundingClientRect().bottom : r.top;
    const ghost = !!row && !!this.mouse && covers(r, this.mouse) && this.mouse[1] < top;
    card.toggleAttribute('data-ghost', ghost);
    this.home.unit = ghost ? new DOMRect(r.left, top, r.width, r.bottom - top) : null;
    // 首领的话垫在格子卡底下：先摆好它，后面量卡片占哪一块才量得准
    const hint = $('#hint');
    const h = this.mode === 'play' ? currentHint(s, this.hintSeen, { unit: this.unit, city: this.city }) : null;
    hint.hidden = !h || !!c;
    if (h && !c) put(hint, `<canvas data-portrait="${s.civs[s.human]!.tribe}" width="1" height="1"></canvas><div class="panel"><p>${esc(h.text)}</p>${btn('hint-ok', '知道了', { arg: h.id, cls: 'quiet' })}</div>`);
    document.documentElement.style.setProperty('--hint-h', `${hint.offsetHeight}px`);
    const show = this.hover >= 0 ? this.hover : this.tile >= 0 ? this.tile : -1;
    const box = $('#tile');
    box.hidden = show < 0 || (!!c && this.cam.w < 1180);
    if (show >= 0) put(box, tileHtml(s, this.eye, show, this.sites.has(show)));
    // 鼠标指到哪里就冒出来的卡片不接鼠标：不然它挡住指着的那一格，点也点不中。说的正是钉住那格的，才接
    box.toggleAttribute('data-ghost', this.hover >= 0 && show !== this.tile && !this.peeking);
    box.toggleAttribute('data-brief', this.peeking);
    this.dodge(show);
    if (this.tile < 0 || box.hidden) this.home.tile = null;
    else if (show === this.tile) this.home.tile = box.getBoundingClientRect();
    this.crowd();
  }

  /** 格子卡盖着这一格，哪怕只是一角 */
  private masked(tile: number): boolean {
    const [x, y] = this.cam.tileToScreen(tile);
    const r = $('#tile').getBoundingClientRect();
    const [mx, my] = [this.cam.hexPx / 2, this.cam.hexPx / SQRT3];
    return r.width > 0 && x + mx > r.left && x - mx < r.right && y + my > r.top && y - my < r.bottom;
  }
  /**
   * 格子卡要是正好盖住说的那一格，就挪到右边去：底边让过主按钮和队伍卡，上头不碰菜单、消息和首领的话。
   * 竖屏的卡片横贯全宽，矮屏的右边放不下，那就不动，改为挪镜头，见 pin 与 unbury。
   */
  private dodge(tile: number): void {
    const box = $('#tile');
    const was = box.hasAttribute('data-aside');
    box.removeAttribute('data-aside');
    if (box.hidden || tile < 0 || this.narrow) return;
    // 钉住了一格，鼠标一路指过别处时不换边：不然卡片躲来躲去，鼠标永远走不到它上面。除非长高了，盖到鼠标底下
    const passing = this.tile >= 0 && this.hover >= 0 && this.hover !== this.tile;
    const bad = (): boolean => (passing ? !!this.mouse && covers(box.getBoundingClientRect(), this.mouse) : this.masked(tile));
    const top = (q: string): number => $(q).getBoundingClientRect().top;
    const rest = (y: number): void => box.style.setProperty('--up', `${innerHeight - y + 10}px`);
    const hits = (q: string): boolean => {
      const a = box.getBoundingClientRect();
      return [...document.querySelectorAll(q)].some((el) => {
        const b = el.getBoundingClientRect();
        return b.width > 0 && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
      });
    };
    const left = (): boolean => {
      box.removeAttribute('data-aside');
      return !bad();
    };
    const right = (): boolean => {
      box.setAttribute('data-aside', '');
      rest(top('#turn'));
      if (hits('#unit')) rest(top('#unit'));
      return box.getBoundingClientRect().top >= 8 && !hits('#sky, #menu, #hint, #toasts > *, #city, #unit') && !bad();
    };
    const [stay, move] = passing && was ? [right, left] : [left, right];
    if (!stay() && !move()) stay();
  }

  private renderModal(): void {
    const el = $('#modal');
    const { s, modal: m } = this;
    // 窗口开着时，背后的东西键盘也够不着
    for (const id of ['#hud', '#screen', '#overlay']) $(id).inert = !!m;
    el.hidden = !m;
    if (!m) {
      put(el, '');
      return;
    }
    if (m.k === 'codex') put(el, codexHtml(s, m.tab));
    else if (m.k === 'menu') put(el, menuModalHtml(s, this.prefs, this.audio.muted, this.sure, this.kept));
    else if (s && s.human >= 0) {
      if (m.k === 'tech') put(el, techHtml(s, m.focus));
      else if (m.k === 'diplo') put(el, diplomacyHtml(s, this.asking));
      else if (m.k === 'victory') put(el, victoryHtml(s));
      else put(el, doctrineHtml(s));
    }
  }

  // ───────── 每帧 ─────────

  private sunTurn(now: number): number {
    const k = Math.max(0, Math.min(1, (now - this.sun.t0) / this.sun.dur));
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    return this.sun.from + (this.sun.to - this.sun.from) * e;
  }

  private frame = (now: number): void => {
    requestAnimationFrame(this.frame);
    if (document.hidden) return;
    if (this.mode === 'play' && this.s) this.drawMap(now);
    else this.drawGlobe(now);
    this.animatePortraits(now);
    if (this.observing && !this.paused && this.s && !this.s.winner && !this.modal && now - this.sun.t0 > Math.max(this.sun.dur, 900) && !this.overlay.busy) this.watch();
  };

  private watch(): void {
    const s = this.s!;
    const { ms, fx } = this.step(false);
    if (s.winner) this.curtain(fx, ms);
    else this.refresh();
  }

  private drawMap(now: number): void {
    const s = this.s!;
    const moving = this.cam.tick(now);
    // 镜头刚停稳
    if (moving && !this.cam.moving) this.rehover();
    const turn = this.sunTurn(now);
    const turning = turn !== s.turn;
    const k = this.glCanvas.width / this.cam.w;
    const pulse = this.unit >= 0 && !this.prefs.still ? Math.floor(now / 50) : 0;
    const ecl = isEclipse(s.turn) ? (turning ? Math.min(1, turn - Math.floor(turn - 1e-6)) : 1) : isEclipse(s.turn - 1) && turning ? 1 - (turn - (s.turn - 1)) : 0;
    const sel = unitById(s, this.unit)?.tile ?? cityById(s, this.city)?.tile ?? this.tile;
    const key = [this.cam.x, this.cam.y, this.cam.scale, turn, ecl, this.hover, sel, this.tilesVersion, pulse, s.flare, this.prefs.grid, this.glCanvas.width, this.glCanvas.height, this.terrain.lost].join();
    if (key !== this.drawn) {
      this.drawn = key;
      this.terrain.draw({
        x: this.cam.x, y: this.cam.y, scale: this.cam.scale * k, subLon: subLon(turn), eclipse: Math.max(0, ecl), flare: flaring(s) ? 1 : 0,
        hover: this.hover, selected: sel, grid: this.prefs.grid ? 1 : 0, time: now / 1000,
      });
    }
    // 对象层：有动作时满帧，平时三十帧足够
    if (moving || turning || this.overlay.busy || now - this.lastOverlay > (this.prefs.still ? 120 : 32)) {
      this.lastOverlay = now;
      const u = unitById(s, this.unit);
      let path: number[] | null = null;
      let pathCharge = 0;
      let pathFire = '';
      const pathNotes: [string, boolean][] = [];
      const pathTurns: number[] = [];
      // 指着哪里就画到哪里；没指着，就画先前下令要去的地方
      const at = u && this.hover >= 0 && this.hover !== u.tile && !this.hits.has(this.hover) && this.paths.has(this.hover) ? this.hover : u?.order === 'goto' ? u.goto : -1;
      if (u && at >= 0 && this.paths.has(at)) {
        path = [];
        for (let t = at; t >= 0; t = this.paths.get(t)!.prev) {
          path.unshift(t);
          pathTurns.unshift(this.paths.get(t)!.turns);
        }
        pathCharge = chargeAfter(s, u, path, pathTurns);
        pathFire = underFire(s, u, path, pathTurns)?.name ?? '';
        if (at === this.hover) {
          const x = blocker(s, u, at, visibleTo(s, s.human));
          if (x) pathNotes.push([`${UNIT[x.type].name}占着，进不去`, true]);
          else if (!this.aiming && this.ours(at)) pathNotes.push([this.peeking ? '按「前往」再点它' : '按右键走过去', false]);
        }
      }
      this.g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      this.overlay.draw(this.g, this.cam, {
        s, eye: this.eye, turn, selectedUnit: this.unit, selectedCity: this.city, path, pathTurns, pathCharge, pathFire, pathNotes, nights: this.nights, ahead: !!u && u.civ === s.human, linkPreview: this.linkPath, skipped: this.skipped,
        still: this.prefs.still, yields: this.prefs.yields,
      }, now);
    }
    this.paintDial(turn);
  }

  private paintDial(turn: number): void {
    const s = this.s!;
    const el = $<HTMLCanvasElement>('#dial');
    const size = el.clientWidth;
    if (!size) return;
    const px = Math.round(size * this.dpr);
    const key = [turn.toFixed(3), px, this.tilesVersion, this.ink.panel, this.revealed].join();
    if (key === this.dialKey) return;
    this.dialKey = key;
    if (el.width !== px) el.width = el.height = px;
    const g = el.getContext('2d')!;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    drawDial(g, size, s, this.eye, turn, this.ink);
    const d = dateOf(s.turn);
    el.dataset.tip = `蓝星历 ${d.getUTCFullYear()} 年 ${d.getUTCMonth() + 1} 月 ${d.getUTCDate()} 日\n从北极上空往下看：亮的半圈是白天，太阳每回合顺时针走 15°\n圆点是城，外圈是你的光网盖住的经度，下方蓝点是蓝星`;
  }
  private readInk(): void {
    const c = getComputedStyle(document.documentElement);
    const v = (n: string): string => c.getPropertyValue(n).trim();
    this.ink = { panel: v('--panel'), ink: v('--ink'), dim: v('--dim'), line: v('--line'), accent: v('--accent') };
  }

  /** 标题与终局：同一颗球，球面上点亮城市与光路 */
  private drawGlobe(now: number): void {
    const { w, h } = this.cam;
    const k = this.glCanvas.width / w;
    // 断点与 style.css 一致：宽屏在右侧，窄屏的标题页在右上角、终幕在正上方
    const wide = w > 1000;
    const nook = !wide && this.mode === 'title';
    const R = wide ? Math.min(h * 0.43, w * 0.27) : nook ? Math.min(w > 560 ? (Math.min(w, 760) - 290) / 1.92 : Math.min(118, w * 0.3), h * 0.25, 210) : Math.min(w * 0.42, h * 0.24);
    const px = wide ? w * 0.74 : nook ? w / 2 + Math.min(w, 760) / 2 - R * 0.92 : w / 2;
    const py = wide ? h * 0.5 : R + (nook ? 8 : 24);
    const dt = Math.min(0.1, (now - this.spin) / 1000);
    this.spin = now;
    if (this.mode === 'title') {
      const at = MOON.starts[this.title.tribe];
      const e = this.prefs.still ? 1 : 1 - Math.exp(-dt * 3);
      let d = lonOf(at) - this.globe.lon;
      d -= 360 * Math.round(d / 360);
      this.globe.lon += d * e;
      this.globe.lat += (latOf(at) * 0.8 - this.globe.lat) * e;
    } else if (!this.prefs.still) this.globe.lon -= dt * 7;
    const turn = this.mode === 'title' ? 1 + (this.prefs.still ? 0 : (now / 1400) % RULES.lastTurn) : this.s!.turn + (this.prefs.still ? 0 : now / 2600);
    const f: GlobeFrame = { px, py, radius: R, lat: this.globe.lat, lon: this.globe.lon, subLon: subLon(turn), eclipse: 0, time: now / 1000 };
    this.terrain.drawGlobe({ ...f, px: px * k, py: py * k, radius: R * k });
    const { g } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.clearRect(0, 0, w, h);
    if (this.mode === 'title') {
      for (const t of TRIBES) {
        const at = MOON.starts[t];
        const p = projectGlobe(f, latOf(at), lonOf(at));
        if (p.front < 0.06) continue;
        const on = t === this.title.tribe;
        const pulse = on && !this.prefs.still ? 1 + 0.25 * Math.sin(now / 260) : 1;
        g.fillStyle = TRIBE[t].color;
        g.strokeStyle = '#fff';
        g.lineWidth = 2;
        g.beginPath();
        g.arc(p.x, p.y, (on ? 7 : 4) * pulse, 0, 7);
        g.fill();
        g.stroke();
        if (on) {
          g.font = '600 14px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
          g.textAlign = 'left';
          g.textBaseline = 'middle';
          g.lineWidth = 4;
          g.strokeStyle = 'rgba(10,11,15,.8)';
          g.strokeText(TRIBE[t].home, p.x + 15, p.y);
          g.fillStyle = '#fff';
          g.fillText(TRIBE[t].home, p.x + 15, p.y);
        }
      }
      return;
    }
    const s = this.s!;
    g.lineCap = 'round';
    for (const l of s.links) {
      if (l.cutTile >= 0) continue;
      g.strokeStyle = civColor(s, l.civ);
      for (let i = 1; i < l.path.length; i++) {
        const a = projectGlobe(f, latOf(l.path[i - 1]!), lonOf(l.path[i - 1]!));
        const b = projectGlobe(f, latOf(l.path[i]!), lonOf(l.path[i]!));
        if (a.front < 0.02 || b.front < 0.02) continue;
        g.globalAlpha = 0.95;
        g.lineWidth = 3;
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.lineTo(b.x, b.y);
        g.stroke();
      }
    }
    g.globalAlpha = 1;
    for (const c of s.cities) {
      const p = projectGlobe(f, latOf(c.tile), lonOf(c.tile));
      if (p.front < 0.03) continue;
      g.fillStyle = civColor(s, c.civ);
      g.strokeStyle = '#fffdf2';
      g.lineWidth = 1.6;
      g.beginPath();
      g.arc(p.x, p.y, 3 + c.pop * 0.25, 0, 7);
      g.fill();
      g.stroke();
    }
  }

  private portraitAt = 0;
  private animatePortraits(now: number): void {
    if (now - this.portraitAt < (this.prefs.still ? 1000 : 45)) return;
    this.portraitAt = now;
    this.paintStills(now);
  }
  /** 界面里的小画布：首领肖像与队伍立绘 */
  private paintStills(now: number): void {
    const t = this.prefs.still ? 0 : now / 1000;
    for (const el of document.querySelectorAll<HTMLCanvasElement>('canvas[data-portrait],canvas[data-unit]')) {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (!w || !h) continue;
      const pw = Math.round(w * this.dpr);
      const ph = Math.round(h * this.dpr);
      if (el.width !== pw || el.height !== ph) {
        el.width = pw;
        el.height = ph;
      }
      const g = el.getContext('2d')!;
      g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      if (el.dataset.portrait) {
        const tribe = el.dataset.portrait as TribeId;
        drawPortrait(g, w / 2, h, h * 0.96, tribe, TRIBE[tribe].color, t);
      } else if (this.s) {
        const u = unitById(this.s, Number(el.dataset.unit));
        if (u) drawUnit(g, w / 2, h * 0.94, h * 0.84, { type: u.type, color: civColor(this.s, u.civ), sail: isLit(this.s, u.tile) && u.charge > 0 ? 1 : 0, night: isLit(this.s, u.tile) ? 0 : 1, t, frozen: u.charge <= 0, seed: u.id });
      }
    }
  }
}

function observerHtml(s: GameState): string {
  const rows = s.civs.map((c) => `<li style="--c:${TRIBE[c.tribe].color}"><i></i>${TRIBE[c.tribe].name}<b>${c.alive ? `${citiesOf(s, c.id).length} 城　${c.techs.length}/${Object.keys(TECH).length} 科技　光网 ${Math.round(ringStatus(s, c.id).coverage * 100)}%` : '已消亡'}</b></li>`).join('');
  return `<h1>旁观<small>第 ${s.turn} 回合</small></h1><ul class="rivals">${rows}</ul>`;
}
function watchHtml(paused: boolean, over: boolean): string {
  return over
    ? `<button type="button" class="next go" data-cmd="to-title"><strong>再来一局</strong><small>回到开始画面</small></button>`
    : `<button type="button" class="next go" data-cmd="pause"><strong>${paused ? '继续' : '暂停'}</strong><small>四个部族自己过日子</small></button><div class="turn-more">${btn('to-title', '离开', { cls: 'quiet' })}</div>`;
}
