/** 相机：世界坐标中心 + 每世界单位的 CSS 像素数。东西循环，南北留出余量，好让两极不被面板挡住。 */
import { SQRT3, WORLD_H, WORLD_W, cx, cy, tileAt } from '../geo.ts';

export class Camera {
  x = WORLD_W / 2;
  y = WORLD_H / 2;
  scale = 40;
  w = 1;
  h = 1;
  /** 南北两端允许越过地图边缘多少像素：手动拖动能到 over，自动取景只到 rest，免得半屏都是地图外的黑 */
  over = { top: 0, bottom: 0 };
  rest = { top: 0, bottom: 0 };
  private fly: { x0: number; y0: number; s0: number; x1: number; y1: number; s1: number; t0: number; dur: number } | null = null;

  /** 六边形宽度（CSS 像素），界面按它做细节分级 */
  get hexPx(): number {
    return SQRT3 * this.scale;
  }
  /** 正飞往别处 */
  get moving(): boolean {
    return !!this.fly;
  }
  /** 视野最多容纳一整个月面，避免同一座城在屏幕上出现两次 */
  get minScale(): number {
    return Math.max(this.h / WORLD_H, this.w / WORLD_W);
  }
  get maxScale(): number {
    return Math.max(104, this.minScale * 1.5);
  }

  resize(w: number, h: number): void {
    this.w = w;
    this.h = h;
    this.clamp();
  }

  clamp(): void {
    this.scale = Math.min(this.maxScale, Math.max(this.minScale, this.scale));
    this.y = this.within(this.y, this.scale, this.over);
    this.x = ((this.x % WORLD_W) + WORLD_W) % WORLD_W;
  }

  pan(dx: number, dy: number): void {
    this.fly = null;
    this.x -= dx / this.scale;
    this.y -= dy / this.scale;
    this.clamp();
  }

  zoomAt(sx: number, sy: number, k: number): void {
    this.fly = null;
    const [wx, wy] = this.toWorld(sx, sy);
    this.scale = Math.min(this.maxScale, Math.max(this.minScale, this.scale * k));
    this.x = wx - (sx - this.w / 2) / this.scale;
    this.y = wy - (sy - this.h / 2) / this.scale;
    this.clamp();
  }

  toWorld(sx: number, sy: number): [number, number] {
    return [this.x + (sx - this.w / 2) / this.scale, this.y + (sy - this.h / 2) / this.scale];
  }
  tileAtScreen(sx: number, sy: number): number {
    return tileAt(...this.toWorld(sx, sy));
  }

  /** 世界坐标 → 屏幕坐标，取离屏幕中心最近的那份拷贝 */
  toScreen(wx: number, wy: number): [number, number] {
    let dx = wx - this.x;
    dx -= WORLD_W * Math.round(dx / WORLD_W);
    return [this.w / 2 + dx * this.scale, this.h / 2 + (wy - this.y) * this.scale];
  }
  tileToScreen(tile: number): [number, number] {
    return this.toScreen(cx(tile), cy(tile));
  }

  /** 平滑飞到某格；shiftX/shiftY 让目标避开侧栏，loose 表示面板占了大半屏，南北可以一直让到 over */
  flyTo(tile: number, now: number, opt: { scale?: number; dur?: number; shiftX?: number; shiftY?: number; loose?: boolean } = {}): void {
    const s1 = opt.scale ?? this.scale;
    let x1 = cx(tile) + (opt.shiftX ?? 0) / s1;
    const y1 = this.within(cy(tile) + (opt.shiftY ?? 0) / s1, s1, opt.loose ? this.over : this.rest);
    x1 -= WORLD_W * Math.round((x1 - this.x) / WORLD_W);
    this.fly = { x0: this.x, y0: this.y, s0: this.scale, x1, y1, s1, t0: now, dur: opt.dur ?? 420 };
  }

  /** 面板收起后，若极点外的黑露得太多就缓缓收回来 */
  settle(now: number, dur: number): void {
    const y1 = this.within(this.y, this.scale, this.rest);
    if (Math.abs(y1 - this.y) * this.scale > 1) this.fly = { x0: this.x, y0: this.y, s0: this.scale, x1: this.x, y1, s1: this.scale, t0: now, dur };
  }
  private within(y: number, scale: number, edge: { top: number; bottom: number }): number {
    const half = this.h / 2 / scale;
    return Math.min(WORLD_H - half + edge.bottom / scale, Math.max(half - edge.top / scale, y));
  }

  /** 返回是否还在运动 */
  tick(now: number): boolean {
    const f = this.fly;
    if (!f) return false;
    // 帧的时间戳可能比起飞那一刻还早几毫秒，不挡住就会先往反方向抖一下
    const k = Math.max(0, Math.min(1, (now - f.t0) / Math.max(1, f.dur)));
    const e = 1 - (1 - k) ** 3;
    this.x = f.x0 + (f.x1 - f.x0) * e;
    this.y = f.y0 + (f.y1 - f.y0) * e;
    this.scale = f.s0 + (f.s1 - f.s0) * e;
    if (k >= 1) this.fly = null;
    this.clamp();
    return true;
  }
}
