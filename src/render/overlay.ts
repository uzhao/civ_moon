/** 对象层（Canvas 2D）：地名、资源、光路、城市、单位、特效。 */
import { WORLD_H, cx, cy, dcol, within, xOfLon } from '../geo.ts';
import { RESOURCE, TRIBE } from '../content.ts';
import type { City, Fx, GameState, Unit, UnitType } from '../types.ts';
import { WILD } from '../types.ts';
import { MOON } from '../data/moon.ts';
import {
  cityAt, cityMaxHp, eraOf, frozen, growthNeed, hourAngle, housingOf, isEndless, isExplored, isLit, isMilitary, isTubeCity, itemCost, linkLive, maxCharge,
  resourceAt, subLon, tileYield, unitsAt, visibleTo, hasTech, wrapDeg,
} from '../engine/index.ts';
import type { Camera } from './camera.ts';
import { LANDING_MS, drawLanding } from './lander.ts';
import { drawCity, drawResource, drawUnit } from './sprites.ts';

const WILD_COLOR = '#b9b4a6';
/** 太阳在天上的左右位置：-1 贴着西边地平线，0 当头，1 贴着东边地平线 */
const sunSide = (tile: number, turn: number): number => Math.max(-1, Math.min(1, -hourAngle(tile, turn) / 90));
export const civColor = (s: GameState, civ: number): string => (civ === WILD ? WILD_COLOR : TRIBE[s.civs[civ]!.tribe].color);

interface Playing {
  fx: Fx;
  t0: number;
  dur: number;
  started?: boolean;
}
interface Float {
  x: number;
  y: number;
  text: string;
  color: string;
  t0: number;
}

export interface Look {
  s: GameState;
  /** 以谁的视野绘制；-1 全图可见 */
  eye: number;
  /** 平滑推进的回合数，控制太阳 */
  turn: number;
  selectedUnit: number;
  selectedCity: number;
  path: number[] | null;
  pathTurns: number[];
  /** 走到头时体光还剩多少 */
  pathCharge: number;
  /** 路上歇脚时会挨哪座敌城的打；没有则为空 */
  pathFire: string;
  /** 写在终点底下的话：点一下并不会走过去的，该怎么走；进不去的，谁占着（标成要紧的） */
  pathNotes: [string, boolean][];
  /** 自己每座城这一夜逐回合醒不醒得着 */
  nights: ReadonlyMap<number, readonly boolean[]>;
  /** 正在给队伍指路：标出几回合后天黑到哪里、天亮到哪里 */
  ahead: boolean;
  linkPreview: number[] | null;
  skipped: ReadonlySet<number>;
  still: boolean;
  /** 在每格上标出产出 */
  yields: boolean;
}

export class Overlay {
  private playing: Playing[] = [];
  private floats: Float[] = [];
  private sail = new Map<number, number>();
  private last = 0;
  /** 某个效果开始播放时回调，用来配音 */
  onplay: ((fx: Fx) => void) | null = null;

  /** 把一批效果排进时间线，返回总时长（毫秒） */
  enqueue(list: Fx[], now: number, s: GameState, eye: number, fast = false, still = false): number {
    const vis = eye >= 0 ? visibleTo(s, eye) : null;
    const see = (t: number): boolean => !vis || vis[t] === 1;
    let t = now;
    const busy = new Map<number, number>();
    const k = fast || still ? 0.35 : Math.min(1, 26 / Math.max(1, list.filter((f) => f.k !== 'move').length + list.length * 0.3));
    for (const fx of list) {
      let dur = 0;
      let gap = 0;
      switch (fx.k) {
        case 'move': {
          if (!fx.path.some(see)) continue;
          dur = 95 * (fx.path.length - 1) * k + 40;
          const t0 = Math.max(t, busy.get(fx.unit) ?? 0);
          busy.set(fx.unit, t0 + dur);
          this.playing.push({ fx, t0, dur });
          t += 30 * k;
          continue;
        }
        case 'melee': case 'shot':
          if (!see(fx.from) && !see(fx.to)) continue;
          dur = 300 * k;
          gap = 210 * k;
          break;
        case 'die': dur = 500 * k; break;
        case 'meteor': dur = 900; gap = 120; break;
        case 'link': dur = 900; break;
        case 'lander': {
          // 全月球都看得见，不受视野限制；等别的动作都演完再来
          const t0 = Math.max(t, ...this.playing.map((p) => p.t0 + p.dur));
          this.playing.push({ fx, t0, dur: still ? LANDING_MS / 2 : LANDING_MS });
          continue;
        }
        case 'landmark': case 'found': case 'capture': dur = 1100; break;
        default: dur = 600;
      }
      const at = 'tile' in fx ? fx.tile : 'to' in fx ? fx.to : -1;
      if (at >= 0 && !see(at)) continue;
      const start = Math.max(t, ...busy.values());
      this.playing.push({ fx, t0: fx.k === 'die' || fx.k === 'melee' || fx.k === 'shot' ? start : t, dur });
      if (fx.k === 'melee' || fx.k === 'shot') {
        this.floats.push({ x: cx(fx.to), y: cy(fx.to), text: `-${fx.dmg}`, color: '#ffd9cf', t0: start + dur * 0.6 });
        if (fx.k === 'melee' && fx.back > 0) this.floats.push({ x: cx(fx.from), y: cy(fx.from), text: `-${fx.back}`, color: '#ffd9cf', t0: start + dur * 0.6 });
        t = start;
      }
      t += gap;
    }
    return Math.max(0, ...this.playing.map((p) => p.t0 + p.dur - now));
  }
  get busy(): boolean {
    return this.playing.length > 0 || this.floats.length > 0;
  }
  clear(): void {
    this.playing = [];
    this.floats = [];
    this.sail.clear();
  }

  draw(g: CanvasRenderingContext2D, cam: Camera, L: Look, now: number): void {
    const { s } = L;
    const t = L.still ? 0 : now / 1000;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    const vis = L.eye >= 0 ? visibleTo(s, L.eye) : null;
    const me = L.eye >= 0 ? s.civs[L.eye]! : null;
    const known = (i: number): boolean => !me || isExplored(me, i);
    const see = (i: number): boolean => !vis || vis[i] === 1;
    const hx = cam.hexPx;
    const S = cam.scale;
    const pad = S * 2;
    const on = (x: number, y: number): boolean => x > -pad && y > -pad && x < cam.w + pad && y < cam.h + pad;

    g.clearRect(0, 0, cam.w, cam.h);
    g.lineJoin = 'round';
    g.lineCap = 'round';

    // 资源
    if (hx > 40)
      for (let i = 0; i < s.resource.length; i++) {
        const r = resourceAt(s, i);
        if (!r || !known(i) || cityAt(s, i)) continue;
        const [x, y] = cam.tileToScreen(i);
        if (!on(x, y)) continue;
        const tech = RESOURCE[r].tech;
        const usable = !me || hasTech(me, tech);
        g.globalAlpha = see(i) ? 1 : 0.6;
        drawResource(g, x, y + S * 0.52, S * 0.72, r, usable, isLit(s, i) ? 0 : 1);
        g.globalAlpha = 1;
      }

    this.yieldPips(g, cam, L, known, on);
    this.labels(g, cam, L, known, on);
    this.links(g, cam, L, t, known, see);
    if (L.linkPreview) this.trail(g, cam, L.linkPreview, '#ffe9a8', t);
    if (L.path) this.route(g, cam, L);
    this.terminator(g, cam, L);

    // 城市与单位按纬度从北到南画，南边的压住北边的
    const moving = new Map<number, Playing>();
    for (const p of this.playing) if (p.fx.k === 'move' && !moving.has(p.fx.unit) && now < p.t0 + p.dur) moving.set(p.fx.unit, p);
    const things: { y: number; draw: () => void }[] = [];
    for (const c of s.cities) {
      if (!known(c.tile)) continue;
      const [x, y] = cam.tileToScreen(c.tile);
      if (!on(x, y)) continue;
      things.push({ y, draw: () => this.city(g, x, y, S, hx, L, c, t, see(c.tile)) });
    }
    const labelsLater: (() => void)[] = [];
    for (const u of s.units) {
      const m = moving.get(u.id);
      let wx = cx(u.tile);
      let wy = cy(u.tile);
      let facing: 1 | -1 = 1;
      let hop = 0;
      if (m && m.fx.k === 'move') {
        const { path } = m.fx;
        const k = Math.min(0.9999, Math.max(0, (now - m.t0) / m.dur)) * (path.length - 1);
        const a = path[Math.floor(k)]!;
        const b = path[Math.floor(k) + 1]!;
        const f = k - Math.floor(k);
        wx = cx(a) + dcol(a, b) * Math.sqrt(3) * f;
        wy = cy(a) + (cy(b) - cy(a)) * f;
        facing = dcol(a, b) < 0 ? -1 : 1;
        // 六分之一重力：走路是一连串长长的跳跃
        hop = Math.sin(f * Math.PI) * 0.34;
        if (!see(a) && !see(b)) continue;
      } else if (!see(u.tile)) continue;
      let [x, y] = cam.toScreen(wx, wy);
      if (!on(x, y)) continue;
      const mates = m ? [] : unitsAt(s, u.tile);
      const garrison = !m && !!cityAt(s, u.tile);
      if (garrison) {
        x += isMilitary(u) ? S * 0.52 : -S * 0.56;
        y += S * 0.26;
      } else if (mates.length > 1) x += isMilitary(u) ? S * 0.26 : -S * 0.3;
      const target = isLit(s, u.tile) && !frozen(u) ? 1 : 0;
      const cur = this.sail.get(u.id) ?? target;
      const sail = L.still ? target : cur + (target - cur) * Math.min(1, dt * 3.2);
      this.sail.set(u.id, sail);
      things.push({ y: y + 0.1, draw: () => this.unit(g, x, y, garrison ? S * 0.7 : S, hx, L, u, sail, facing, hop, t) });
    }
    things.sort((a, b) => a.y - b.y);
    for (const d of things) d.draw();
    for (const c of s.cities) {
      if (!known(c.tile)) continue;
      const [x, y] = cam.tileToScreen(c.tile);
      if (on(x, y)) labelsLater.push(() => this.plate(g, x, y, S, hx, L, c, see(c.tile)));
    }
    for (const f of labelsLater) f();
    // 到哪里、第几回合、路上有什么凶险，压在城牌上面
    if (L.path) this.arrival(g, cam, L);

    this.effects(g, cam, S, now, s, L.still);
  }

  // ───────── 产出 ─────────

  /** 选中城市时标出它能用的格子，或按玩家要求标出全图 */
  private yieldPips(g: CanvasRenderingContext2D, cam: Camera, L: Look, known: (i: number) => boolean, on: (x: number, y: number) => boolean): void {
    const { s } = L;
    const S = cam.scale;
    if (cam.hexPx < 44) return;
    const city = s.cities.find((c) => c.id === L.selectedCity && (c.civ === L.eye || L.eye < 0));
    if (!city && !L.yields) return;
    const civ = s.civs[city?.civ ?? Math.max(0, L.eye)]!;
    const tiles = city ? within(city.tile, 2).filter((t) => s.owner[t] === city.id) : Array.from(s.resource, (_, i) => i);
    const q = Math.max(2.1, S * 0.062);
    for (const i of tiles) {
      if (!known(i)) continue;
      const [x, y] = cam.tileToScreen(i);
      if (!on(x, y)) continue;
      const v = tileYield(s, civ, i, s.turn);
      const parts = ([['light', '#ffd54a'], ['prod', '#f0a072'], ['water', '#74c8f5'], ['sci', '#c3a9ff']] as const).map(([k, c]) => ({ n: Math.round(v[k]), c })).filter((p) => p.n > 0);
      const w = parts.reduce((a, p) => a + (p.n > 4 ? 4.2 : p.n) * q * 1.9 + q * 0.9, 0) - q * 0.9;
      const working = city?.worked.includes(i);
      if (w > 0) {
        g.fillStyle = 'rgba(12,13,17,.66)';
        pill(g, x - w / 2 - q * 1.3, y - S * 0.42 - q * 1.7, w + q * 2.6, q * 3.4);
        g.fill();
        if (working) {
          g.lineWidth = 1.5;
          g.strokeStyle = '#fffdf2';
          g.stroke();
        }
      }
      let px = x - w / 2 + q * 0.95;
      for (const p of parts) {
        g.fillStyle = p.c;
        const dots = p.n > 4 ? 1 : p.n;
        for (let k = 0; k < dots; k++) {
          g.beginPath();
          g.arc(px + k * q * 1.9, y - S * 0.42, q * 0.82, 0, 7);
          g.fill();
        }
        if (p.n > 4) {
          g.font = `700 ${q * 3.1}px "Noto Sans SC",sans-serif`;
          g.textAlign = 'left';
          g.textBaseline = 'middle';
          g.fillText(String(p.n), px + q * 1.3, y - S * 0.42 + 0.5);
        }
        px += (p.n > 4 ? 4.2 : p.n) * q * 1.9 + q * 0.9;
      }
    }
  }

  // ───────── 地名 ─────────

  private labels(g: CanvasRenderingContext2D, cam: Camera, L: Look, known: (i: number) => boolean, on: (x: number, y: number) => boolean): void {
    const hx = cam.hexPx;
    const me = L.s.human >= 0 ? L.s.civs[L.s.human]! : null;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const m of MOON.landmarks) {
      if (!known(m.tile) || cityAt(L.s, m.tile)) continue;
      const [x, y] = cam.tileToScreen(m.tile);
      if (!on(x, y)) continue;
      const sea = /[海洋湖湾沼]$/.test(m.zh);
      // 还没走到跟前的带一颗星，提醒去看看有智可得
      const fresh = !!me && !me.landmarks.includes(m.id);
      // 拉远时只留海名，坑名会和城市名挤在一起
      if (!sea && hx < 46) {
        if (fresh) star(g, x, y - cam.scale * 0.5, Math.max(4, hx * 0.13));
        continue;
      }
      const px = Math.max(12, Math.min(sea ? 24 : 15, hx * (sea ? 0.27 : 0.19)));
      g.font = `${sea ? 500 : 400} ${px}px "Noto Serif SC","Songti SC","SimSun",serif`;
      const text = sea ? m.zh.split('').join('\u2009\u2009') : m.zh;
      // 海名写在格子正中；格里有资源时往上让一让，免得压住图标
      const oy = sea ? (hx > 40 && resourceAt(L.s, m.tile) ? -cam.scale * 0.3 : 0) : -cam.scale * 0.66;
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(12,13,17,.55)';
      g.strokeText(text, x, y + oy);
      g.fillStyle = sea ? 'rgba(232,236,244,.88)' : 'rgba(244,242,236,.9)';
      g.fillText(text, x, y + oy);
      if (fresh) star(g, x - g.measureText(text).width / 2 - px * 0.65, y + oy, px * 0.44);
      if (hx > 104 || (sea && hx > 62)) {
        g.font = `italic 400 ${Math.max(10, px * 0.58)}px "Noto Serif SC",Georgia,serif`;
        g.fillStyle = 'rgba(232,236,244,.62)';
        g.strokeText(m.en, x, y + oy + px * 0.92);
        g.fillText(m.en, x, y + oy + px * 0.92);
      }
    }
  }

  // ───────── 昼夜线 ─────────

  private terminator(g: CanvasRenderingContext2D, cam: Camera, L: Look): void {
    const sub = subLon(L.turn);
    // 竖线上的签要让开路径终点和选中的队伍，别压住那里的字
    const end = L.path?.[L.path.length - 1];
    const keep = [end, L.s.units.find((u) => u.id === L.selectedUnit)?.tile].filter((t) => t !== undefined).map((t) => cam.tileToScreen(t));
    if (L.ahead && cam.hexPx > 26)
      for (const k of [3, 6])
        for (const off of [90, -90]) {
          const [x] = cam.toScreen(xOfLon(wrapDeg(subLon(L.turn + k) + off)), WORLD_H / 2);
          if (x < 0 || x > cam.w) continue;
          g.save();
          g.setLineDash([1, 13]);
          g.lineCap = 'round';
          g.lineWidth = 2.2;
          g.strokeStyle = off > 0 ? 'rgba(150,185,235,.55)' : 'rgba(255,240,205,.6)';
          g.beginPath();
          g.moveTo(x, 0);
          g.lineTo(x, cam.h);
          g.stroke();
          g.restore();
          const label = `${k} 回合后${off > 0 ? '天黑' : '天亮'}`;
          this.lineTag(g, cam, x, label, 12, 'rgba(16,18,24,.6)', off > 0 ? 'rgba(169,200,240,.9)' : 'rgba(255,238,203,.9)', keep);
        }
    for (const [off, name] of [[90, '昏线'], [-90, '晨线']] as const) {
      const [x] = cam.toScreen(xOfLon(wrapDeg(sub + off)), WORLD_H / 2);
      if (x < 0 || x > cam.w) continue;
      g.save();
      g.setLineDash([2, 9]);
      g.lineWidth = 1.5;
      g.strokeStyle = off > 0 ? 'rgba(150,185,235,.75)' : 'rgba(255,240,205,.85)';
      g.beginPath();
      g.moveTo(x, 0);
      g.lineTo(x, cam.h);
      g.stroke();
      g.restore();
      this.lineTag(g, cam, x, `◂ ${name}`, 13, 'rgba(16,18,24,.78)', off > 0 ? '#a9c8f0' : '#ffeecb', keep);
    }
  }

  /** 竖线上的小签，贴着屏幕边时往里收，不让字被切掉 */
  private lineTag(g: CanvasRenderingContext2D, cam: Camera, x: number, label: string, px: number, back: string, ink: string, keep: [number, number][]): void {
    g.font = `500 ${px}px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const h = px + 9;
    const w = g.measureText(label).width + px;
    const cx = Math.max(w / 2 + 6, Math.min(cam.w - w / 2 - 6, x));
    const free = (v: number): boolean => !keep.some(([kx, ky]) => Math.abs(kx - cx) < w / 2 + 46 && v > ky - 40 && v < ky + 74);
    const y = [0, -90, 90, -180].map((d) => cam.h * 0.5 + d).find(free) ?? cam.h * 0.5;
    g.fillStyle = back;
    pill(g, cx - w / 2, y - h / 2, w, h);
    g.fill();
    g.fillStyle = ink;
    g.fillText(label, cx, y + 0.5);
  }

  // ───────── 光路 ─────────

  private links(g: CanvasRenderingContext2D, cam: Camera, L: Look, t: number, known: (i: number) => boolean, see: (i: number) => boolean): void {
    const { s } = L;
    const w = Math.max(1.6, cam.scale * 0.055);
    for (const l of s.links) {
      if (!l.path.some(known)) continue;
      const live = linkLive(s, l);
      const c = civColor(s, l.civ);
      const ring = s.civs[l.civ]!.ringOn;
      this.each(cam, l.path, (x0, y0, x1, y1, a, b, i) => {
        if (!known(a) || !known(b)) return;
        const dim = see(a) || see(b) ? 1 : 0.5;
        g.globalAlpha = dim * (live ? 1 : 0.55);
        g.lineWidth = w * 3;
        g.strokeStyle = 'rgba(10,11,15,.55)';
        g.setLineDash(live ? [] : [w * 2, w * 3]);
        line(g, x0, y0, x1, y1);
        g.lineWidth = w * 1.5;
        g.strokeStyle = live ? c : '#7d7f86';
        line(g, x0, y0, x1, y1);
        g.setLineDash([]);
        if (live) {
          // 光脉冲沿线流动
          const k = (t * 0.9 + i * 0.37 + l.id * 0.21) % 1;
          g.lineWidth = w * 0.8;
          g.strokeStyle = ring ? '#fffdf2' : 'rgba(255,252,238,.85)';
          line(g, x0, y0, x1, y1);
          const px = x0 + (x1 - x0) * k;
          const py = y0 + (y1 - y0) * k;
          g.fillStyle = '#fffef6';
          g.beginPath();
          g.arc(px, py, w * (ring ? 2.6 : 1.7), 0, 7);
          g.fill();
        }
        g.globalAlpha = 1;
      });
      if (l.cutTile >= 0 && known(l.cutTile)) {
        const [x, y] = cam.tileToScreen(l.cutTile);
        const r = cam.scale * 0.24;
        g.lineWidth = w * 1.6;
        g.strokeStyle = '#ff6a4a';
        line(g, x - r, y - r, x + r, y + r);
        line(g, x - r, y + r, x + r, y - r);
      }
    }
  }

  /** 逐段回调路径的屏幕坐标，跨越东西接缝时取相邻拷贝 */
  private each(cam: Camera, path: number[], f: (x0: number, y0: number, x1: number, y1: number, a: number, b: number, i: number) => void): void {
    for (let i = 1; i < path.length; i++) {
      const a = path[i - 1]!;
      const b = path[i]!;
      const [x0, y0] = cam.tileToScreen(a);
      const x1 = x0 + dcol(a, b) * Math.sqrt(3) * cam.scale;
      const y1 = y0 + (cy(b) - cy(a)) * cam.scale;
      const m = cam.scale * 3;
      if (Math.max(x0, x1) < -m || Math.min(x0, x1) > cam.w + m || Math.max(y0, y1) < -m || Math.min(y0, y1) > cam.h + m) continue;
      f(x0, y0, x1, y1, a, b, i);
    }
  }

  private trail(g: CanvasRenderingContext2D, cam: Camera, path: number[], color: string, t: number): void {
    g.save();
    g.setLineDash([6, 7]);
    g.lineDashOffset = -t * 22;
    g.lineWidth = 3;
    g.strokeStyle = color;
    this.each(cam, path, (x0, y0, x1, y1) => line(g, x0, y0, x1, y1));
    g.restore();
  }

  private route(g: CanvasRenderingContext2D, cam: Camera, L: Look): void {
    const path = L.path!;
    g.save();
    g.lineWidth = 6;
    g.strokeStyle = 'rgba(12,13,17,.45)';
    this.each(cam, path, (x0, y0, x1, y1) => line(g, x0, y0, x1, y1));
    g.setLineDash([1, 8]);
    g.lineWidth = 4;
    // 走到那一格时天是亮是黑，路就是黄是蓝
    this.each(cam, path, (x0, y0, x1, y1, _a, b, i) => {
      g.strokeStyle = isLit(L.s, b, L.s.turn + L.pathTurns[i]!) ? '#ffe9a0' : '#8fb4f2';
      line(g, x0, y0, x1, y1);
    });
    g.restore();
  }
  private arrival(g: CanvasRenderingContext2D, cam: Camera, L: Look): void {
    const path = L.path!;
    const end = path[path.length - 1]!;
    const n = L.pathTurns[path.length - 1] ?? 0;
    const [x, y] = cam.tileToScreen(end);
    const lit = isLit(L.s, end, L.s.turn + n);
    g.fillStyle = lit ? '#fff3c4' : '#c9dbfa';
    g.beginPath();
    g.arc(x, y, 12, 0, 7);
    g.fill();
    g.fillStyle = '#17181c';
    g.font = '700 13px "Noto Sans SC",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(n + 1), x, y + 0.5);
    // 摸黑赶路的，先说清楚到时还剩几格体光；要从敌城底下过的，也说一声
    const notes: [string, boolean][] = [];
    if (!lit) notes.push([L.pathCharge <= 0 ? '半路就冻僵' : `到时体光 ${L.pathCharge}`, L.pathCharge <= 2]);
    if (L.pathFire) notes.push([`会挨「${L.pathFire}」打`, true]);
    notes.push(...L.pathNotes);
    g.font = '600 12px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
    notes.forEach(([label, bad], i) => {
      const w = g.measureText(label).width + 14;
      const top = y + 16 + i * 24;
      g.fillStyle = bad ? 'rgba(104,30,20,.94)' : 'rgba(16,18,24,.86)';
      pill(g, x - w / 2, top, w, 21);
      g.fill();
      g.fillStyle = bad ? '#ffd3c8' : '#dbe6fb';
      g.fillText(label, x, top + 11);
    });
  }

  // ───────── 城市 ─────────

  private city(g: CanvasRenderingContext2D, x: number, y: number, S: number, hx: number, L: Look, c: City, t: number, seen: boolean): void {
    const { s } = L;
    const lit = isLit(s, c.tile);
    g.globalAlpha = seen ? 1 : 0.7;
    if (!lit && c.awake && hx > 26) {
      // 醒着的城在夜里是一团暖光
      const r = S * (1.1 + c.pop * 0.05);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,226,170,.42)');
      gr.addColorStop(1, 'rgba(255,226,170,0)');
      g.globalCompositeOperation = 'lighter';
      g.fillStyle = gr;
      g.fillRect(x - r, y - r, r * 2, r * 2);
      g.globalCompositeOperation = 'source-over';
    }
    drawCity(g, x, y + S * 0.36, S * 1.78, {
      pop: c.pop, era: eraOf(s.civs[c.civ]!), color: civColor(s, c.civ), night: lit ? 0 : 1, awake: c.awake, capital: c.capitalOf === c.civ,
      tube: isTubeCity(s, c), walls: c.buildings.includes('walls'), wonders: s.wonders.filter((w) => c.buildings.includes(w.id)).length,
      concealed: c.concealed, t, seed: c.id, sun: sunSide(c.tile, L.turn),
    });
    g.globalAlpha = 1;
  }

  private plate(g: CanvasRenderingContext2D, x: number, y: number, S: number, hx: number, L: Look, c: City, seen: boolean): void {
    const { s } = L;
    const mine = c.civ === L.eye || L.eye < 0;
    const col = civColor(s, c.civ);
    const h = hx < 46 ? 17 : 21;
    const fs = hx < 46 ? 11.5 : 13;
    const py = y - S * 0.86 - h;
    g.font = `600 ${fs}px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
    g.textBaseline = 'middle';
    g.textAlign = 'left';
    const name = c.name;
    const nw = g.measureText(name).width;
    const sleep = !c.awake;
    const w = h + nw + 12 + (sleep ? 16 : 0);
    const x0 = x - w / 2;
    g.globalAlpha = seen ? 1 : 0.8;
    g.fillStyle = 'rgba(14,16,21,.88)';
    pill(g, x0, py, w, h);
    g.fill();
    if (L.selectedCity === c.id) {
      g.lineWidth = 2;
      g.strokeStyle = '#fdfbf2';
      g.stroke();
    }
    g.fillStyle = col;
    pill(g, x0, py, h, h);
    g.fill();
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.fillText(String(c.pop), x0 + h / 2, py + h / 2 + 0.5);
    g.textAlign = 'left';
    g.fillStyle = sleep ? '#93a0b4' : '#f4f2ec';
    g.fillText(name, x0 + h + 5, py + h / 2 + 0.5);
    if (sleep) {
      g.font = `700 ${fs - 1}px "Noto Sans SC",sans-serif`;
      g.fillStyle = '#93a0b4';
      g.fillText('z', x0 + h + nw + 9, py + h / 2 + 1);
      g.font = `700 ${fs - 4}px "Noto Sans SC",sans-serif`;
      g.fillText('z', x0 + h + nw + 16, py + h / 2 - 3);
    }
    let by = py + h + 2;
    // 这一夜逐回合醒不醒得着：黄的醒，暗的睡
    const night = mine && hx > 30 ? L.nights.get(c.id) : undefined;
    if (night) {
      const nw = Math.max(w - 8, night.length * 4);
      const nx = x - nw / 2;
      const q = nw / night.length;
      g.fillStyle = 'rgba(14,16,21,.88)';
      g.fillRect(nx - 1, by, nw + 1, 6);
      night.forEach((up, i) => {
        g.fillStyle = up ? '#ffd45e' : '#46536a';
        g.fillRect(nx + i * q, by + 1, q - 1, 4);
      });
      by += 7;
    }
    const bar = (k: number, color: string): void => {
      g.fillStyle = 'rgba(14,16,21,.8)';
      g.fillRect(x0 + 4, by, w - 8, 4);
      g.fillStyle = color;
      g.fillRect(x0 + 4.5, by + 0.5, (w - 9) * Math.max(0, Math.min(1, k)), 3);
      by += 5;
    };
    if (c.hp < cityMaxHp(c) - 0.5) bar(c.hp / cityMaxHp(c), c.hp > 50 ? '#7fce8a' : '#ff7a55');
    if (mine && hx > 52) {
      if (c.pop < housingOf(s, c)) bar(c.water / growthNeed(c.pop), '#7cc4e8');
      if (c.item && !isEndless(c.item)) bar(c.stock / Math.max(1, itemCost(s, c, c.item)), '#e9b98a');
    }
    g.globalAlpha = 1;
  }

  // ───────── 单位 ─────────

  private unit(g: CanvasRenderingContext2D, x: number, y: number, S: number, hx: number, L: Look, u: Unit, sail: number, facing: 1 | -1, hop: number, t: number): void {
    const { s } = L;
    const col = civColor(s, u.civ);
    const mine = u.civ === L.eye;
    const ready = mine && u.mp > 0 && u.order === 'none' && !L.skipped.has(u.id);
    const base = y + S * 0.56;
    const size = S * 1.16;
    // 底座：部族色椭圆，远处也能认出是谁的人
    g.beginPath();
    g.ellipse(x, base, S * 0.36, S * 0.135, 0, 0, 7);
    g.fillStyle = 'rgba(10,11,15,.5)';
    g.fill();
    g.beginPath();
    g.ellipse(x, base, S * 0.31, S * 0.105, 0, 0, 7);
    g.fillStyle = col;
    g.fill();
    if (ready || L.selectedUnit === u.id) {
      g.lineWidth = L.selectedUnit === u.id ? 2.5 : 1.5;
      g.strokeStyle = '#fffdf4';
      g.globalAlpha = L.selectedUnit === u.id ? 1 : 0.55 + 0.35 * Math.sin(t * 3 + u.id);
      g.stroke();
      g.globalAlpha = 1;
    }
    const night = isLit(s, u.tile) ? 0 : 1;
    drawUnit(g, x, base - hop * S, size, { type: u.type, color: col, sail, night, t: t + u.id * 1.7, frozen: frozen(u), facing, seed: u.id, sun: sunSide(u.tile, L.turn) });

    if (hx < 34) return;
    const w = S * 0.72;
    const bx = x - w / 2;
    let by = base + S * 0.13;
    const bar = (k: number, color: string, h: number): void => {
      g.fillStyle = 'rgba(14,16,21,.82)';
      g.fillRect(bx - 0.5, by - 0.5, w + 1, h + 1);
      g.fillStyle = color;
      g.fillRect(bx, by, w * Math.max(0, Math.min(1, k)), h);
      by += h + 1.5;
    };
    if (u.hp < 100) bar(u.hp / 100, u.hp > 50 ? '#86d191' : '#ff7a55', 3);
    // 体光只在黑暗中有意义，平时不显示以免杂乱
    if (u.civ !== WILD && (mine || L.eye < 0) && u.charge < maxCharge(s, u)) bar(u.charge / maxCharge(s, u), u.charge <= 2 ? '#ff9a5c' : '#ffe08a', 3);
    // 正在剪光路的，不论是谁家的都标出来，好让人赶得上去拦
    const cut = u.order === 'cut';
    if (cut || (mine && (u.order === 'fortify' || u.order === 'sleep'))) {
      const r = cut ? 11 : 8;
      g.font = `700 ${r + 3}px "Noto Sans SC",sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillStyle = cut ? '#c23a1c' : 'rgba(14,16,21,.8)';
      g.beginPath();
      g.arc(x + S * 0.34, y - S * 0.42, r, 0, 7);
      g.fill();
      g.fillStyle = cut ? '#fff' : '#e8e4d8';
      g.fillText(cut ? '剪' : u.order === 'fortify' ? '守' : 'z', x + S * 0.34, y - S * 0.41);
    }
  }

  // ───────── 特效 ─────────

  private effects(g: CanvasRenderingContext2D, cam: Camera, S: number, now: number, s: GameState, still: boolean): void {
    this.playing = this.playing.filter((p) => now < p.t0 + p.dur);
    for (const p of this.playing) {
      const k = (now - p.t0) / p.dur;
      if (k < 0) continue;
      const f = p.fx;
      if (!p.started) {
        p.started = true;
        this.onplay?.(f);
      }
      if (f.k === 'shot' || f.k === 'melee') {
        const [x0, y0] = cam.tileToScreen(f.from);
        const x1 = x0 + dcol(f.from, f.to) * Math.sqrt(3) * S;
        const y1 = y0 + (cy(f.to) - cy(f.from)) * S;
        if (f.k === 'shot') shot(g, x0, y0 - S * 0.3, x1, y1, k, S, f.type);
        else {
          g.globalAlpha = 1 - k;
          g.strokeStyle = '#fff6e0';
          g.lineWidth = S * 0.09;
          g.beginPath();
          g.arc(x1, y1, S * (0.25 + k * 0.5), 0.4 + k, 2.2 + k);
          g.stroke();
          g.globalAlpha = 1;
        }
        if (k > 0.6) burst(g, x1, y1, S, (k - 0.6) / 0.4, '#ffd7a0');
        continue;
      }
      if (f.k === 'move') continue;
      if (f.k === 'link') {
        this.trail(g, cam, f.path.slice(0, Math.max(2, Math.ceil(k * f.path.length))), '#fffbe0', now / 1000);
        continue;
      }
      const [x, y] = cam.tileToScreen(f.tile);
      if (f.k === 'lander') {
        // 落点已经有城，就落在城门外
        drawLanding(g, x + (cityAt(s, f.tile) ? S * 1.5 : 0), y + S * 0.4, S, k, still);
      } else if (f.k === 'die') {
        g.globalAlpha = 1 - k;
        drawUnit(g, x, y + S * 0.56 - k * S * 0.9, S * 1.16, { type: f.type, color: civColor(s, f.civ), sail: 0, night: 1, t: 0 });
        g.globalAlpha = 1;
      } else if (f.k === 'meteor') {
        const q = Math.min(1, k * 2);
        g.strokeStyle = '#fff3d2';
        g.lineWidth = S * 0.1;
        if (q < 1) line(g, x + (1 - q) * S * 6, y - (1 - q) * S * 9, x + (1 - q) * S * 5, y - (1 - q) * S * 7.5);
        else burst(g, x, y, S * 2, (k - 0.5) * 2, '#ffe2b0');
      } else if (f.k === 'cut') burst(g, x, y, S, k, '#ff7a55');
      else if (f.k === 'landmark' || f.k === 'found' || f.k === 'capture' || f.k === 'grow' || f.k === 'built') {
        g.globalAlpha = (1 - k) * 0.8;
        g.lineWidth = S * 0.07;
        g.strokeStyle = f.k === 'capture' ? '#ff9a6a' : '#fff8df';
        g.beginPath();
        g.arc(x, y, S * (0.4 + k * 1.3), 0, 7);
        g.stroke();
        g.globalAlpha = 1;
      }
    }
    this.floats = this.floats.filter((f) => now < f.t0 + 900);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    for (const f of this.floats) {
      const k = (now - f.t0) / 900;
      if (k < 0) continue;
      const [x, y] = cam.toScreen(f.x, f.y);
      g.globalAlpha = 1 - k * k;
      g.font = '800 17px "Noto Sans SC",sans-serif';
      g.lineWidth = 4;
      g.strokeStyle = 'rgba(12,13,17,.85)';
      g.strokeText(f.text, x, y - S * 0.6 - k * 26);
      g.fillStyle = f.color;
      g.fillText(f.text, x, y - S * 0.6 - k * 26);
      g.globalAlpha = 1;
    }
  }
}

// ───────── 小工具 ─────────

/** 四角星，标着还没去看过的地标 */
function star(g: CanvasRenderingContext2D, x: number, y: number, r: number): void {
  g.beginPath();
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4;
    const q = k % 2 ? r * 0.36 : r;
    if (k) g.lineTo(x + Math.sin(a) * q, y - Math.cos(a) * q);
    else g.moveTo(x, y - q);
  }
  g.closePath();
  g.lineWidth = 3;
  g.strokeStyle = 'rgba(12,13,17,.7)';
  g.stroke();
  g.fillStyle = '#cdbcff';
  g.fill();
}

function line(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number): void {
  g.beginPath();
  g.moveTo(x0, y0);
  g.lineTo(x1, y1);
  g.stroke();
}
export function pill(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  g.beginPath();
  g.roundRect(x, y, w, h, h / 2);
}
function burst(g: CanvasRenderingContext2D, x: number, y: number, S: number, k: number, color: string): void {
  g.globalAlpha = Math.max(0, 1 - k);
  g.strokeStyle = color;
  g.lineWidth = S * 0.06;
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2 + 0.3;
    const r0 = S * (0.12 + k * 0.45);
    const r1 = S * (0.25 + k * 0.75);
    line(g, x + Math.cos(a) * r0, y + Math.sin(a) * r0, x + Math.cos(a) * r1, y + Math.sin(a) * r1);
  }
  g.globalAlpha = 1;
}
/** 没有空气，弹道是干净的抛物线；镜阵是一束光 */
function shot(g: CanvasRenderingContext2D, x0: number, y0: number, x1: number, y1: number, k: number, S: number, type: UnitType | 'city'): void {
  if (type === 'mirrorarray') {
    g.globalAlpha = Math.sin(k * Math.PI);
    g.strokeStyle = '#fffbe6';
    g.lineWidth = S * 0.16;
    line(g, x0, y0, x1, y1);
    g.globalAlpha = 1;
    return;
  }
  const flat = type === 'railgun';
  const q = Math.min(1, k * 1.5);
  const px = x0 + (x1 - x0) * q;
  const py = y0 + (y1 - y0) * q - (flat ? 0 : Math.sin(q * Math.PI) * S * 1.4);
  g.fillStyle = flat ? '#cfe6ff' : '#e9e2d2';
  g.strokeStyle = 'rgba(12,13,17,.8)';
  g.lineWidth = 1.5;
  g.beginPath();
  g.arc(px, py, S * 0.1, 0, 7);
  g.fill();
  g.stroke();
}
