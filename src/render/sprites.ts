/**
 * 角色与场景精灵：全部是无状态的 Canvas 2D 绘制函数，同样的参数永远画出同样的像素，
 * 离屏缓存由渲染器负责。
 *
 * 画法约定
 * - 每个图形先折算到"局部单位"：高（或宽）恒为 100，原点在脚底/地面中心，y 向上为负。
 * - 先把所有实体的粗轮廓铺一遍，再依次填色并补细内线。于是外轮廓连成一整条、
 *   比内线粗，小尺寸下剪影干净，也不必关心部件之间的接缝。
 * - 明暗只有两阶加一道高光，不用渐变。
 */
import type { Resource, TribeId, UnitType } from '../types.ts';

// ───────────────────────── 颜色 ─────────────────────────

type RGB = readonly [number, number, number];

function rgb(s: string): RGB {
  let h = s.trim().replace('#', '');
  if (h.length === 3) h = h.replace(/./g, '$&$&');
  const v = Number.parseInt(h.slice(0, 6), 16);
  return Number.isNaN(v) ? [150, 154, 160] : [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
const mix = (a: RGB, b: RGB, t: number): RGB => [
  a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t,
];
const css = (c: RGB, a = 1): string => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a})`;

const INK: RGB = [20, 22, 28];
const WHITE: RGB = [255, 255, 255];
const FACE: RGB = [238, 234, 222];
const SHELL_LIP: RGB = [172, 177, 184];
const SHELL: RGB = [112, 119, 130];
const SHELL_TOP: RGB = [78, 85, 98];
const LIMB: RGB = [138, 144, 153];
const EYE: RGB = [12, 14, 20];
const CLOTH: RGB = [196, 172, 130];
const ROPE: RGB = [230, 214, 176];
const WOOD: RGB = [156, 130, 98];
const STONE: RGB = [204, 206, 210];
const GOURD: RGB = [212, 220, 124];
const GOURD_RIPE: RGB = [166, 204, 120];
const IRON: RGB = [92, 102, 116];
const IRON_LIT: RGB = [182, 194, 206];
const PLATE: RGB = [150, 157, 168];
const COPPER: RGB = [204, 144, 84];
const BRASS: RGB = [222, 182, 104];
const TITAN: RGB = [150, 156, 170];
const TITAN_LIT: RGB = [214, 219, 228];
const TITAN_DARK: RGB = [88, 95, 112];
const GLASS: RGB = [214, 236, 246];
/** 无帆者的苍白皮肤、破布与眼光 */
const PALE: RGB = [212, 208, 216];
const RAG: RGB = [88, 76, 94];
const PITY: RGB = [252, 243, 192];
/** 荧光斑：从尾到头由青绿渐至浅黄 */
const GLOW_A: RGB = [66, 226, 190];
const GLOW_B: RGB = [240, 244, 160];
const WARM: RGB = [255, 233, 184];
const SHADE = 'rgba(14,17,30,0.22)';
const SHEEN = 'rgba(255,255,255,0.38)';
/** 部族色在黑夜里的自亮比例：收帆之后仍要一眼认得出是谁 */
const TRIBE_LIT = 0.78;

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
const smooth = (v: number): number => { const x = clamp01(v); return x * x * (3 - 2 * x); };
const f1 = (v: number): string => (Math.round(v * 10) / 10).toString();
const f2n = (v: number): number => Math.round(v * 100) / 100;
const f2 = (v: number): string => f2n(v).toString();
const pt = (x: number, y: number): string => `${f1(x)} ${f1(y)}`;

// ───────────────────────── 画布 ─────────────────────────

/** 离屏画布的上下文同样可用 */
export type Canvas2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * 绘制范围 [左, 上, 右, 下]，单位为 size 的百分之一，原点在落点。
 * 已含描边、影子、动画与左右翻转的余量，渲染器开离屏缓存时可直接拿来定尺寸。
 */
export type Box = readonly [left: number, top: number, right: number, bottom: number];
export const UNIT_BOX: Box = [-106, -114, 106, 12];
export const CITY_BOX: Box = [-92, -76, 92, 34];
export const RESOURCE_BOX: Box = [-56, -68, 56, 32];
export const PORTRAIT_BOX: Box = [-52, -108, 52, 0];

let scratch: OffscreenCanvasRenderingContext2D | null = null;
/** 一块擦干净的草稿画布，反复使用、只增不减；只在一次绘制之内有效，不携带任何状态 */
function blank(w: number, h: number): OffscreenCanvasRenderingContext2D {
  scratch ??= new OffscreenCanvas(w, h).getContext('2d')!;
  const { canvas } = scratch;
  if (canvas.width < w) canvas.width = w;
  if (canvas.height < h) canvas.height = h;
  scratch.resetTransform();
  scratch.clearRect(0, 0, canvas.width, canvas.height);
  return scratch;
}

// ───────────────────────── 画板：显示列表 ─────────────────────────

type Mat = readonly [number, number, number, number, number, number];
/** 裁剪在某个实体内部的色块 */
type Over = readonly [d: string, fill: string];

interface Item {
  m: Mat;
  /** 该变换的平均缩放，用来让描边粗细不随分组缩放改变 */
  k: number;
  p: Path2D;
  /** 0 为面；大于 0 为粗线条（四肢、杆件） */
  w: number;
  fill: string;
  /** 0 垫底（影子） 1 实体（带轮廓） 2 标记（不带轮廓） */
  z: 0 | 1 | 2;
  over: { p: Path2D; fill: string }[];
}

class Board {
  private readonly c: Canvas2D;
  readonly night: number;
  /** 细节等级：0 小于 36px，1 小于 58px，2 小于 104px，3 更大 */
  readonly lod: 0 | 1 | 2 | 3;
  /** 一个像素折合多少局部单位 */
  readonly px: number;
  readonly outer: number;
  readonly inner: number;
  /** 外轮廓与内线的颜色 */
  readonly rim: string;
  readonly ink: string;
  /** 冻僵时混入冰色 */
  ice = 0;
  private readonly items: Item[] = [];
  private m: Mat = [1, 0, 0, 1, 0, 0];
  private k = 1;

  constructor(c: Canvas2D, size: number, night: number, weight = 1) {
    this.c = c;
    this.night = clamp01(night);
    this.px = 100 / size;
    this.lod = size < 36 ? 0 : size < 58 ? 1 : size < 104 ? 2 : 3;
    this.outer = (0.75 + size * 0.0115) * this.px * weight * (1 + 0.3 * this.night);
    this.inner = (0.35 + size * 0.008) * this.px * weight;
    this.rim = css(mix(INK, [150, 176, 206], this.night * 0.9));
    this.ink = css(mix(INK, [12, 17, 30], this.night));
  }

  /** 按昼夜调色；lit 为自发光比例，1 表示不受黑夜影响 */
  tone(c: RGB, lit = 0, a = 1): string {
    const dark: RGB = [c[0] * 0.47, c[1] * 0.55, c[2] * 0.72];
    let r = mix(c, dark, this.night * (1 - lit));
    if (this.ice > 0) r = mix(r, mix([196, 228, 244], [120, 156, 190], this.night), this.ice);
    return css(r, a);
  }

  group(x: number, y: number, rot: number, sx: number, sy: number, fn: () => void): void {
    const { m, k } = this;
    const cos = Math.cos(rot), sin = Math.sin(rot);
    const [a, b, c, d, e, f] = m;
    const n0 = cos * sx, n1 = sin * sx, n2 = -sin * sy, n3 = cos * sy;
    this.m = [a * n0 + c * n1, b * n0 + d * n1, a * n2 + c * n3, b * n2 + d * n3, a * x + c * y + e, b * x + d * y + f];
    this.k = k * Math.sqrt(Math.abs(sx * sy));
    fn();
    this.m = m;
    this.k = k;
  }

  private put(d: string, fill: string, w: number, z: 0 | 1 | 2, over: readonly Over[]): void {
    this.items.push({
      m: this.m, k: this.k, p: new Path2D(d), w, fill, z,
      over: over.map(([od, of]) => ({ p: new Path2D(od), fill: of })),
    });
  }
  /** 实体面，可带若干裁剪在内部的色块 */
  solid(d: string, fill: string, ...over: Over[]): void { this.put(d, fill, 0, 1, over); }
  /** 实体粗线：四肢、杆、绳 */
  limb(d: string, w: number, fill: string): void { this.put(d, fill, w, 1, []); }
  /** 内部色块，无轮廓 */
  mark(d: string, fill: string, ...over: Over[]): void { this.put(d, fill, 0, 2, over); }
  /** 内部线条；宽度不小于 0.7 像素 */
  line(d: string, w: number, stroke: string): void { this.put(d, stroke, Math.max(w, (0.7 * this.px) / this.k), 2, []); }
  /** 影子等垫在轮廓之下的东西 */
  under(d: string, fill: string): void { this.put(d, fill, 0, 0, []); }
  /** 落笔。目标画布半透明时先不透明地画到草稿画布上再整体贴过去，免得部件彼此透出来 */
  flush(box: Box): void {
    const { c } = this;
    const m = c.getTransform();
    if (c.globalAlpha > 0.996) { this.paint(c, m); return; }
    /** 绘制范围在画布某一轴上的像素区间 */
    const span = (p: number, q: number, o: number): [number, number] => {
      const u = [p * box[0], p * box[2]], v = [q * box[1], q * box[3]];
      return [Math.floor(o + Math.min(...u) + Math.min(...v)), Math.ceil(o + Math.max(...u) + Math.max(...v))];
    };
    const [l, r] = span(m.a, m.c, m.e), [t, d] = span(m.b, m.d, m.f);
    const x0 = Math.max(0, l), y0 = Math.max(0, t);
    const w = Math.min(c.canvas.width, r) - x0, h = Math.min(c.canvas.height, d) - y0;
    if (w <= 0 || h <= 0) return;
    const g = blank(w, h);
    this.paint(g, new DOMMatrix([m.a, m.b, m.c, m.d, m.e - x0, m.f - y0]));
    c.save();
    c.resetTransform();
    c.drawImage(g.canvas, 0, 0, w, h, x0, y0, w, h);
    c.restore();
  }

  private paint(c: Canvas2D, base: DOMMatrix): void {
    const { items } = this;
    let last: Mat | null = null;
    /** 同组部件共用一个矩阵对象，换组时才重设变换 */
    const use = (m: Mat): void => {
      if (m === last) return;
      last = m;
      const [a, b, d, e, f, g] = m;
      c.setTransform(
        base.a * a + base.c * b, base.b * a + base.d * b, base.a * d + base.c * e, base.b * d + base.d * e,
        base.a * f + base.c * g + base.e, base.b * f + base.d * g + base.f,
      );
    };
    c.lineJoin = 'round';
    c.lineCap = 'round';
    for (const it of items) if (it.z === 0) { use(it.m); c.fillStyle = it.fill; c.fill(it.p); }
    // 第一遍：连成一体的粗外轮廓
    c.strokeStyle = this.rim;
    for (const it of items) {
      if (it.z !== 1) continue;
      use(it.m);
      c.lineWidth = it.w + (2 * this.outer) / it.k;
      c.stroke(it.p);
    }
    // 第二遍：细内线与填色
    for (const it of items) {
      if (it.z === 0) continue;
      use(it.m);
      if (it.z === 1) {
        c.strokeStyle = this.ink;
        c.lineWidth = it.w + (2 * this.inner) / it.k;
        c.stroke(it.p);
      }
      if (it.w > 0) {
        c.strokeStyle = it.fill;
        c.lineWidth = it.w;
        c.stroke(it.p);
        continue;
      }
      c.fillStyle = it.fill;
      c.fill(it.p);
      if (it.over.length === 0) continue;
      c.save();
      c.clip(it.p);
      for (const o of it.over) { c.fillStyle = o.fill; c.fill(o.p); }
      c.restore();
    }
    c.setTransform(base);
    items.length = 0;
  }
}

// ───────────────────────── 路径小工具 ─────────────────────────

const disc = (x: number, y: number, r: number): string => oval(x, y, r, r);
const oval = (x: number, y: number, a: number, b: number): string =>
  `M${pt(x - a, y)}A${f1(a)} ${f1(b)} 0 1 1 ${pt(x + a, y)}A${f1(a)} ${f1(b)} 0 1 1 ${pt(x - a, y)}Z`;
/** 圆角矩形 */
function slab(x: number, y: number, w: number, h: number, r: number): string {
  const q = Math.min(r, w / 2, h / 2);
  return `M${pt(x + q, y)}L${pt(x + w - q, y)}Q${pt(x + w, y)} ${pt(x + w, y + q)}L${pt(x + w, y + h - q)}Q${pt(x + w, y + h)} ${pt(x + w - q, y + h)}`
    + `L${pt(x + q, y + h)}Q${pt(x, y + h)} ${pt(x, y + h - q)}L${pt(x, y + q)}Q${pt(x, y)} ${pt(x + q, y)}Z`;
}
/** 沿二次曲线由粗变细的管子：尾巴 */
function tube(x0: number, y0: number, cx: number, cy: number, x1: number, y1: number, w0: number, w1: number): string {
  const n = 4;
  /** 曲线上 t 处、偏离中线 side 侧的点 */
  const at = (t: number, side: 1 | -1): [number, number] => {
    const s = 1 - t;
    const dx = s * (cx - x0) + t * (x1 - cx), dy = s * (cy - y0) + t * (y1 - cy), l = Math.hypot(dx, dy) || 1;
    const w = (lerp(w0, w1, t) / 2) * side;
    return [s * s * x0 + 2 * s * t * cx + t * t * x1 - (dy / l) * w, s * s * y0 + 2 * s * t * cy + t * t * y1 + (dx / l) * w];
  };
  // 每段用中点处的控制点拟合，外形连续而路径很短
  const run = (side: 1 | -1): string => {
    let d = '';
    for (let i = 0; i < n; i++) {
      const [p, q] = side > 0 ? [i / n, (i + 1) / n] : [1 - i / n, 1 - (i + 1) / n];
      const A = at(p, side), M = at((p + q) / 2, side), B = at(q, side);
      d += `Q${pt(2 * M[0] - (A[0] + B[0]) / 2, 2 * M[1] - (A[1] + B[1]) / 2)} ${pt(...B)}`;
    }
    return d;
  };
  const r = f1(w1 / 2);
  return `M${pt(...at(0, 1))}${run(1)}A${r} ${r} 0 0 0 ${pt(...at(1, -1))}${run(-1)}Z`;
}
/** 水平翻转只由"x y"坐标对组成的路径（不可含圆弧） */
const flip = (d: string): string =>
  d.replace(/(-?[\d.]+) (-?[\d.]+)/g, (_, a: string, c: string) => `${-Number(a)} ${c}`);
/** 从 a 到 b 的弯线，bend 为中点向一侧的偏移 */
function bow(x0: number, y0: number, x1: number, y1: number, bend: number): string {
  const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1;
  return `M${pt(x0, y0)}Q${pt((x0 + x1) / 2 + (dy / l) * bend * 2, (y0 + y1) / 2 - (dx / l) * bend * 2)} ${pt(x1, y1)}`;
}

// ───────────────────────── 小帆人：部件 ─────────────────────────

export interface UnitLook {
  type: UnitType;
  /** 部族主色 hex */
  color: string;
  /** 0 收帆..1 全张 */
  sail: number;
  /** 0 白天..1 黑夜，控制荧光斑与描边明度 */
  night: number;
  /** 秒，用于待机动画 */
  t: number;
  frozen?: boolean;
  facing?: 1 | -1;
  seed?: number;
  /** 太阳方位：-1 西侧地平（左）..0 当头..1 东侧地平（右）。决定受光面与影子朝向，省略时光从左上来 */
  sun?: number;
}

/** 画一个单位时各部件共享的上下文 */
interface Kin {
  b: Board;
  hue: RGB;
  sail: number;
  t: number;
  frozen: boolean;
  /** 0..1 的个体相位，让同屏的人不齐步 */
  phase: number;
  /** 背光侧在局部坐标里的方向 */
  lee: 1 | -1;
  /** 影子拉长的程度 0..1 */
  low: number;
}
/** 冻僵时动画停在原位 */
const wave = (k: Kin, speed: number, amp: number, off = 0): number =>
  k.frozen ? 0 : Math.sin(k.t * speed + k.phase * 6.283 + off) * amp;
/** 背光面的暗部：传入"光从左来"时的形状，自动按太阳方位翻转 */
const lee = (k: Kin, d: string): Over => [k.lee > 0 ? d : flip(d), SHADE];

/**
 * 背帆。六根肋撑五片膜：张开时是一面大扇，收拢时贴着背脊伏成一道低矮的鳍。
 * 坐标以身体中心为原点。
 */
function backSail(k: Kin, o: { r?: number; from?: number; to?: number; x?: number; y?: number } = {}): void {
  const { b, hue } = k;
  const s = smooth(k.sail);
  const ox = o.x ?? -11, oy = o.y ?? 3, R = o.r ?? 53;
  const from = o.from ?? 66, to = o.to ?? 204;
  const n = 5;
  const openR = [0.84, 0.97, 1, 0.97, 0.88, 0.74], foldR = [42, 42, 39, 35.5, 33, 29];
  const tip: [number, number][] = [], mid: [number, number][] = [];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const a = (lerp(96 + 118 * u, from + (to - from) * u + wave(k, 1.3, 1.1, i * 0.7) * s, s) * Math.PI) / 180;
    const r = lerp(foldR[i]!, R * openR[i]!, s);
    const x = ox + Math.cos(a) * r, y = oy - Math.sin(a) * r;
    const bend = (u - 0.5) * 0.3 * s * r;
    tip.push([x, y]);
    mid.push([(ox + x) / 2 - Math.sin(a) * bend, (oy + y) / 2 - Math.cos(a) * bend]);
  }
  const valley = (i: number, f = 1): string => {
    const p = tip[i]!, q = tip[i + 1]!, pull = lerp(0.91, 0.93, s) * f;
    return pt(ox + ((p[0] + q[0]) / 2 - ox) * pull, oy + ((p[1] + q[1]) / 2 - oy) * pull);
  };
  const rib = (i: number): string => `Q${pt(...mid[i]!)} ${pt(...tip[i]!)}`;
  let edge = '';
  for (let i = 0; i < n; i++) edge += `Q${valley(i)} ${pt(...tip[i + 1]!)}`;
  const O = pt(ox, oy);
  const deep = b.tone(mix(hue, INK, 0.26), 0.6);
  const over: Over[] = [];
  for (let i = 0; i < n; i += 2) over.push([`M${O}${rib(i)}Q${valley(i)} ${pt(...tip[i + 1]!)}Q${pt(...mid[i + 1]!)} ${O}Z`, deep]);
  b.solid(`M${O}${rib(0)}${edge}Q${pt(...mid[n]!)} ${O}Z`, b.tone(hue, TRIBE_LIT), ...over);
  // 导线脉络：横向汇流线随尺寸增减，夜里微微自亮
  const wires = b.lod >= 3 ? [0.56, 0.72, 0.88] : b.lod === 2 ? [0.62, 0.84] : b.lod === 1 ? [0.78] : [];
  const lite = b.tone(mix(hue, WHITE, 0.5), 0.8, 0.8);
  for (const f of wires) {
    const q = (i: number): string => pt(ox + (tip[i]![0] - ox) * f, oy + (tip[i]![1] - oy) * f);
    let d = `M${q(0)}`;
    for (let i = 0; i < n; i++) d += `Q${valley(i, f)} ${q(i + 1)}`;
    b.line(d, 0.9, lite);
  }
  let ribs = '';
  for (let i = b.lod === 0 ? 1 : 0; i <= n; i += b.lod === 0 ? 2 : 1) ribs += `M${O}${rib(i)}`;
  b.line(ribs, b.inner * 1.5, b.tone(mix(hue, INK, 0.62)));
}

/** 用来平衡的粗尾巴，带三道节环 */
function tail(k: Kin, x1 = -50, y1 = 33, cx = -30, cy = 44): void {
  const { b } = k;
  const x0 = -10, y0 = 17, w0 = 17, w1 = 5.5, ye = y1 + wave(k, 1.6, 2);
  b.solid(tube(x0, y0, cx, cy, x1, ye, w0, w1), b.tone(SHELL), [tube(x0, y0 + 6, cx, cy + 6, x1, ye + 3, w0 * 0.7, w1 * 0.7), SHADE]);
  if (b.lod < 2) return;
  const ring = (t: number): string => {
    const s = 1 - t;
    const x = s * s * x0 + 2 * s * t * cx + t * t * x1, y = s * s * y0 + 2 * s * t * cy + t * t * ye;
    const dx = s * (cx - x0) + t * (x1 - cx), dy = s * (cy - y0) + t * (ye - cy), l = Math.hypot(dx, dy) || 1;
    const w = lerp(w0, w1, t) / 2, nx = (dy / l) * w, ny = (-dx / l) * w;
    return `M${pt(x - nx, y - ny)}Q${pt(x + (dx / l) * 3, y + (dy / l) * 3)} ${pt(x + nx, y + ny)}`;
  };
  b.line(ring(0.48) + ring(0.66) + ring(0.84), b.inner, b.ink);
}

/** 一条腿：从髋到脚，knee 为膝盖向前（右）的顶出量，tilt 为脚掌转角 */
function leg(k: Kin, x0: number, y0: number, x1: number, y1: number, knee: number, w = 6.6, tilt = 0): void {
  const { b } = k;
  const c = b.tone(LIMB);
  const ax = x1 + Math.sin(tilt) * 5, ay = y1 - Math.cos(tilt) * 5;
  b.limb(`M${pt(x0, y0)}Q${pt((x0 + x1) / 2 + knee * 2, (y0 + y1) / 2 - 2)} ${pt(ax, ay)}`, w, c);
  b.group(x1, y1, tilt, 1, 1, () => b.solid('M-5.500 0C-7 -5 -4 -8.500 1 -8C6.500 -7.500 12 -4.500 12 -1.500C12 -0.300 11 0 10 0Z', c));
}

/** 一条胳膊：bend 为负时肘部朝外（近侧手臂） */
function arm(k: Kin, x0: number, y0: number, x1: number, y1: number, bend: number, w = 5.4): void {
  const c = k.b.tone(LIMB);
  k.b.limb(bow(x0, y0, x1, y1, bend), w, c);
  hand(k, x1, y1, w * 0.82);
}
const hand = (k: Kin, x: number, y: number, r = 4.4): void => k.b.solid(disc(x, y, r), k.b.tone(LIMB));

type Mood = 'calm' | 'aim' | 'push' | 'stern' | 'drowsy' | 'bright' | 'lens';

/** 一对大黑眼睛与小嘴。两眼的同色部件合成一条路径 */
function eyes(k: Kin, mood: Mood): void {
  const { b } = k;
  const blink = k.frozen || (k.t > 0 && (k.t * 0.23 + k.phase) % 1 > 0.965);
  const grow = b.lod === 0 ? 1.12 : 1;
  let ball = '', gleam = '', glint = '', lid = '', lash = '', crease = '';
  const one = (x: number, y: number, rx0: number, ry0: number, out: 1 | -1): void => {
    const rx = rx0 * grow, ry = ry0 * grow;
    if (blink) { lash += `M${pt(x - rx, y + 1)}Q${pt(x, y + 5)} ${pt(x + rx, y + 1)}`; return; }
    // 坚毅的眼神：上缘被斜斜削掉一刀
    ball += mood === 'stern'
      ? `M${pt(x - out * rx * 0.9, y - ry * 0.44)}L${pt(x + out * rx * 0.5, y - ry * 0.87)}A${f1(rx)} ${f1(ry)} 0 1 ${out > 0 ? 1 : 0} ${pt(x - out * rx * 0.9, y - ry * 0.44)}Z`
      : oval(x, y, rx, ry);
    if (mood === 'drowsy') {
      // 沉沉的眼皮
      lid += `M${pt(x - rx - 0.8, y + 0.4)}A${f1(rx + 0.8)} ${f1(ry + 0.8)} 0 0 1 ${pt(x + rx + 0.8, y + 0.4)}Z`;
      lash += `M${pt(x - rx - 1.2, y + 0.4)}Q${pt(x, y + 2.4)} ${pt(x + rx + 1.2, y + 0.4)}`;
      crease += `M${pt(x - rx * 0.8, y - ry * 0.62)}Q${pt(x, y - ry * 1.02)} ${pt(x + rx * 0.8, y - ry * 0.62)}`;
      glint += oval(x + rx * 0.25, y + ry * 0.4, rx * 0.22, ry * 0.16);
      return;
    }
    if (mood === 'bright') gleam += spark(x + rx * 0.24, y - ry * 0.3, rx * 0.72);
    gleam += oval(x + rx * 0.3, y - ry * (mood === 'stern' ? 0.1 : 0.34), rx * 0.4, ry * 0.36);
    if (b.lod >= 3 || mood === 'lens') glint += disc(x - rx * 0.32, y + ry * 0.46, rx * 0.17);
  };
  one(-6.5, -1, 5.7, mood === 'push' ? 5.4 : 7.3, -1);
  if (mood === 'lens') one(14.6, -1.8, 7.8, 8.8, 1);
  else if (mood !== 'aim') one(15.6, -1.8, 5.1, mood === 'push' ? 5 : 6.8, 1);
  if (ball) b.mark(ball, css(EYE));
  if (lid) b.mark(lid, b.tone(mix(FACE, SHELL, 0.12)));
  if (lash) b.line(lash, b.inner * (blink ? 1.8 : 1.5), b.ink);
  if (crease) b.line(crease, b.inner * 0.7, b.tone(mix(FACE, INK, 0.45)));
  if (gleam) b.mark(gleam, css(WHITE, 0.97));
  if (glint) b.mark(glint, css(WHITE, 0.75));
  if (b.lod < 2) return;
  if (mood === 'bright') b.line('M1.500 8Q5.500 12.500 9.800 7.600', b.inner * 1.3, b.ink);
  else if (mood === 'drowsy') b.mark(oval(5.4, 9.6, 1.5, 1.2), b.ink);
  else b.line('M3.500 8.500Q5.500 10.300 7.500 8.700', b.inner * 1.1, b.ink);
}

const EGG = 'M0 -28C15 -28 25 -13 25 4C25 19 14 28 0 28C-14 28 -25 19 -25 4C-25 -13 -15 -28 0 -28Z';
/** 头甲的三层：唇甲、中甲、顶甲 */
const CAP = 'M-29 1C-32 -20 -16 -34 2 -34C20 -34 32 -21 30 -3C29.500 1 26 1 25 -2C22 -12 15 -16 6 -16C-4 -16 -14 -11 -19 1C-21 6 -28 6 -29 1Z';
/** 小尺寸用的唇甲：脸露得更开，只剩一道接缝 */
const CAP_SMALL = 'M-29.500 0C-32 -20 -16 -34 2 -34C20 -34 32 -21 30.500 -4.500C30 -1.500 28 -1.500 27 -4.500C23.500 -14.500 16.500 -18.500 6 -18.500C-6 -18.500 -17.500 -12.500 -23 0C-24.500 4 -28.800 4 -29.500 0Z';
const CAP_MID = 'M-31.200 -6C-32 -22 -17 -35.600 2 -35.600C21 -35.600 33.600 -24 32 -9.500C27 -17.500 18 -22 6 -22C-12 -22 -25 -13.500 -31.200 -6Z';
const CAP_TOP = 'M-29 -17.500C-25 -29.500 -12 -37.200 2 -37.200C15 -37.200 26 -31.500 30 -20C23 -26 15 -28.600 5 -28.600C-8 -28.600 -20 -24 -29 -17.500Z';

/** 蛋形身体、背甲叠片、触角、三层头甲、脸与荧光斑 */
function torso(k: Kin, o: { mood?: Mood; cap?: readonly [lip: RGB, mid: RGB, top: RGB]; sash?: boolean; horns?: boolean; plates?: boolean } = {}): void {
  const { b, hue } = k;
  const [lip, midc, top] = o.cap ?? [SHELL_LIP, SHELL, SHELL_TOP];
  // 小尺寸合并层次、把脸露得更开，免得接缝糊成条纹
  const tiny = b.lod < 2;
  // 触角
  if (o.horns !== false) {
    const l = -11 + wave(k, 2.3, 1.2, 1), r = 17 + wave(k, 2.3, 1.2, -1);
    b.limb(`M-3 -30Q-4 -39 ${pt(l, -43)}M9 -30Q10 -39 ${pt(r, -43)}`, 2.6, b.tone(SHELL_TOP));
    b.solid(disc(l, -43.5, 3) + disc(r, -43.5, 3), b.tone(mix(SHELL_LIP, GLOW_B, k.frozen ? 0 : b.night * 0.8), k.frozen ? 0 : b.night * 0.9));
  }
  // 蛋形身体，腰间一道部族色的带子
  const over: Over[] = [];
  if (o.sash !== false) over.push(['M-27 11C-12 20 13 20 27 10L27 18.500C13 27.500 -12 27.500 -27 19.500Z', b.tone(hue, TRIBE_LIT)]);
  b.solid(EGG, b.tone(FACE, 0.15), ...over, lee(k, 'M7 -40C27 -24 23 12 -4 30L40 40L40 -40Z'));
  // 背甲叠片
  if (o.plates !== false) {
    if (tiny) b.solid('M-22 -4C-33 5 -31 24 -22 27C-15 28.500 -11 28 -9 26C-15 19 -17.500 8 -18 -4Z', b.tone(midc));
    else {
      b.solid('M-21 13C-31 16 -30 25 -21 27C-14 28.500 -8 28 -4 26C-9 23 -11 18 -11 13Z', b.tone(midc));
      b.solid(`M-22 -5C-33 3 -32 ${f1(15 + wave(k, 2, 0.4))} -23 18.500C-17 20 -11 19 -8 16.500C-13 11 -15.500 3 -16.500 -5Z`, b.tone(midc));
    }
  }
  // 头甲：三层硬壳由下往上叠压、逐层变深，边缘在轮廓上错开一点，像鲎与穿山甲的节
  const flank = lee(k, 'M17 -44C31 -28 27 -8 22 6L46 6L46 -44Z');
  b.solid(tiny ? CAP_SMALL : CAP, b.tone(tiny ? mix(lip, midc, 0.45) : lip), flank);
  if (!tiny) b.solid(CAP_MID, b.tone(midc), flank);
  const sheen = 'M-20.500 -25C-15 -32 -6 -34.800 2 -34.600C-6 -32.600 -12 -29 -16.500 -23.500C-20 -21.500 -22.500 -22.500 -20.500 -25Z';
  b.solid(tiny ? CAP_MID : CAP_TOP, b.tone(tiny ? mix(midc, top, 0.7) : top), flank, [k.lee > 0 ? sheen : flip(sheen), `rgba(255,255,255,${f2(0.4 - 0.2 * b.night)})`]);
  if (k.frozen) {
    const frost = css(mix([244, 251, 255], [168, 200, 226], b.night));
    b.solid('M-21 -28C-16 -42 18 -43 24.500 -28C22 -23 17 -29 14 -25C11 -20 6 -28 2 -25C-2 -22 -5 -28 -9 -25C-13 -21 -18 -22 -21 -28Z', frost);
    b.solid('M-26 3L-20 3L-23.500 14ZM25 -1L30 -1L27.500 9ZM-19 1L-15.500 -3L-17.500 6Z', frost);
  }
  eyes(k, o.mood ?? 'calm');
  spots(k);
}

/** 夜里头甲与背甲上亮起的一排荧光斑：大尺寸沿唇甲，小尺寸挪到深色的顶甲上才看得清 */
const SPOTS: readonly (readonly [number, number])[] = [[-20, 22.5], [-23, 11], [-25, 0.5], [-20.5, -8.5], [-11.5, -15.8], [0, -18.9], [11, -18.6], [20.5, -14.6], [27, -7]];
const SPOTS_SMALL: readonly (readonly [number, number])[] = [[-23, 21], [-25, 12], [-26, -11], [-19, -20], [-9, -26], [2, -28], [13, -26.5], [22.5, -21], [28.5, -13]];
function spots(k: Kin): void {
  const { b } = k;
  if (b.night < 0.05 || k.frozen) return;
  const all = b.lod < 2 ? SPOTS_SMALL : SPOTS;
  const use = b.lod === 0 ? [1, 3, 5, 7] : [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const r = Math.max(1.7, 0.85 * b.px);
  // 光晕合成一条路径；斑点按颜色分三段，由尾向头依次明灭
  const ring = (i: number, q: number): string => disc(all[i]![0], all[i]![1], r * q);
  b.mark(use.map((i) => ring(i, 2.4)).join(''), css(mix(GLOW_A, GLOW_B, 0.4), 0.2 * b.night));
  for (let g = 0; g < 3; g++) {
    const d = use.filter((i) => Math.floor(i / 3) === g).map((i) => ring(i, 1)).join('');
    if (d) b.mark(d, css(mix(GLOW_A, GLOW_B, g / 2), b.night * (0.84 + wave(k, 1.8, 0.16, -g * 1.6))));
  }
}

/** 脚下的影子：太阳越低拖得越长 */
function footShadow(k: Kin, x: number, rx: number, ry = 5.5, a = 0.34): void {
  k.b.under(oval(x + k.lee * rx * 0.45 * k.low, 0.5, rx * (1 + 0.4 * k.low), ry), `rgba(6,8,16,${f2(a)})`);
}

// ───────────────────────── 十种单位 ─────────────────────────

type Painter = (k: Kin) => void;

/** 拓荒队：比人还大的行囊、卷席和三颗气囊果，拄杖 */
const drawSettler: Painter = (k) => {
  const { b, hue } = k;
  const bob = wave(k, 2, 0.6);
  const me = (fn: () => void): void => b.group(15, -44 + bob, 0.1, 0.82, 0.82, fn);
  footShadow(k, -6, 42);
  me(() => backSail(k, { r: 50, from: 58, to: 128, x: -16, y: -18 }));
  const gourd = (x: number, y: number, r: number, c: RGB): void => b.solid(disc(x, y, r), b.tone(c, 0.15),
    [`M${pt(x - r, y + r * 0.35)}Q${pt(x, y + r * 0.95)} ${pt(x + r, y + r * 0.35)}L${pt(x + r, y + r)}L${pt(x - r, y + r)}Z`, SHADE],
    [disc(x - r * 0.32, y - r * 0.38, r * 0.28), SHEEN]);
  b.group(0, bob * 1.5, 0, 1, 1, () => {
    gourd(-53, -58, 10, GOURD);
    b.solid('M0 -74C-24 -84 -44 -74 -49 -52C-53 -32 -49 -15 -31 -12C-16 -10 -4 -14 2 -20Z', b.tone(CLOTH),
      ['M-60 -34C-44 -20 -20 -22 6 -34L6 0L-60 0Z', SHADE],
      ['M-60 -48C-40 -40 -20 -42 6 -52L6 -44C-20 -34 -40 -32 -60 -40Z', b.tone(hue, TRIBE_LIT)]);
    b.solid(slab(-48, -90, 48, 14, 7), b.tone(mix(CLOTH, WHITE, 0.4)), ['M-50 -82L2 -82L2 -70L-50 -70Z', SHADE]);
    if (b.lod >= 1) b.line('M-36 -90L-36 -76M-13 -90L-13 -76', 2.4, b.tone(mix(CLOTH, INK, 0.45)));
    gourd(-46, -24, 11.5, GOURD_RIPE);
    gourd(-29, -15, 8, GOURD);
  });
  me(() => {
    leg(k, -8, 24, -14, 53.5 - bob, -2);
    leg(k, 9, 24, 15, 53.5 - bob, 3);
    torso(k);
    b.limb('M-12.500 7Q-8.500 14 -13 23M22.500 5Q20 13 22 19', 3.2, b.tone(mix(WOOD, INK, 0.25)));
    arm(k, 20, 7, 32, 4, 4);
  });
  b.limb('M42 -62L44 -1', 3.2, b.tone(WOOD));
  me(() => hand(k, 33, 4.5, 4.8));
};

/** 斥候：两条特别长的腿，举着望远筒 */
const drawScout: Painter = (k) => {
  const { b } = k;
  const bob = wave(k, 1.6, 0.5);
  const me = (fn: () => void): void => b.group(-3, -65 + bob, -0.06, 0.74, 0.74, fn);
  footShadow(k, 1, 25);
  me(() => { backSail(k, { r: 50 }); tail(k, -48, 18, -32, 38); });
  leg(k, -9, -46 + bob, -18, 0, -4, 5.6);
  leg(k, 4, -46 + bob, 16, 0, 7, 5.6);
  me(() => torso(k, { mood: 'aim' }));
  b.group(11, -68 + bob, -0.2 + wave(k, 0.7, 0.05), 1, 1, () => {
    b.solid('M-2 -3.800L16 -4.800L16 4.800L-2 3.800Z', b.tone(mix(WOOD, INK, 0.55)));
    b.solid('M14 -6.200L36 -8.200L36 8.200L14 6.200Z', b.tone(mix(WOOD, INK, 0.3)), ['M14 1.500L36 1.500L36 9L14 9Z', SHADE]);
    b.solid('M33 -9.800L39 -9.800L39 9.800L33 9.800Z', b.tone(BRASS));
    b.solid(oval(39.5, 0, 2.8, 8.8), b.tone(GLASS, 0.4), ['M36 -10L43 -10L38 2L36 2Z', SHEEN]);
  });
  me(() => { arm(k, 22, 8, 39, 1, 6); arm(k, -16, 9, -11, 23, -8); });
};

/** 掷石手：把投石索抡过头顶 */
const drawSlinger: Painter = (k) => {
  const { b } = k;
  const me = (fn: () => void): void => b.group(-7, -49, -0.05, 0.88, 0.88, fn);
  const spin = k.frozen ? 0.5 : k.t * 7 + k.phase * 6.283;
  const hx = 31, hy = -82, rx = 27, ry = 8.5;
  const on = (a: number): string => pt(hx + Math.cos(a) * rx, hy - 4 + Math.sin(a) * ry);
  const arc = (from: number): string => `M${on(spin + from)}A${rx} ${ry} 0 ${from < -Math.PI ? 1 : 0} 1 ${on(spin - 0.2)}`;
  footShadow(k, -4, 28);
  me(() => {
    backSail(k, { from: 90, to: 208 });
    tail(k);
    leg(k, -9, 23, -17, 55.5, -3);
    leg(k, 9, 23, 19, 55.5, 4);
    torso(k);
    arm(k, -16, 9, -5, 22, -3);
    b.solid(disc(-1, 20, 5.2), b.tone(STONE), ['M-8 22L6 22L6 28L-8 28Z', SHADE]);
  });
  arm(k, 15, -42, hx, hy, 4);
  if (!k.frozen) {
    b.line(arc(-5.2), 1.5, b.tone(WHITE, 0.5, 0.4));
    b.line(arc(-2), 3, b.tone(WHITE, 0.5, 0.75));
  }
  b.limb(`M${pt(hx, hy)}L${on(spin)}`, 1.6, b.tone(ROPE));
  hand(k, hx, hy, 4.6);
  b.group(hx + Math.cos(spin) * rx, hy - 4 + Math.sin(spin) * ry, 0, 1, 1, () =>
    b.solid(disc(0, 0, 6), b.tone(STONE), ['M-8 1.500L8 1.500L8 8L-8 8Z', SHADE]));
};

/** 陨铁卫：头盔与拄地的陨铁大盾，盾面是铁陨石特有的维斯台登纹 */
const drawIronguard: Painter = (k) => {
  const { b, hue } = k;
  footShadow(k, 4, 36);
  b.group(-9, -49, -0.03, 0.9, 0.9, () => {
    backSail(k, { from: 104, to: 210, r: 52 });
    tail(k);
    leg(k, -9, 23, -14, 54.5, -2, 7.6);
    leg(k, 9, 23, 13, 54.5, 2, 7.6);
    torso(k, { cap: [IRON_LIT, mix(IRON, IRON_LIT, 0.4), IRON], mood: 'stern', horns: false });
    b.solid('M-26 -22C-25 -42 -4 -52.500 14 -47.500C23 -45 28.500 -39 29.500 -31L22 -26C17 -34 9 -37.200 0 -36.800C-10 -36 -18 -30 -21 -19Z', b.tone(hue, TRIBE_LIT), lee(k, 'M4 -60L40 -60L40 -20L4 -20Z'));
    if (b.lod >= 1) b.line('M-23 -31L-16 -27M-15 -41L-9 -34.500M-4 -46.500L-2 -37.500M8 -47.500L7 -36.500M20 -43L15.500 -33.500', b.inner, b.tone(mix(hue, INK, 0.62)));
    arm(k, -16, 9, -17, 26, -4, 6);
  });
  b.group(30, -36, 0.07, 1, 1, () => {
    const face = 'M-15 -30.500L15 -30.500C18.500 -30.500 20 -28.500 20 -26L20 4C20 15 9 25 0 30.500C-9 25 -20 15 -20 4L-20 -26C-20 -28.500 -18.500 -30.500 -15 -30.500Z';
    b.solid('M-17 -36L17 -36C23 -36 25.500 -32.500 25.500 -28L25.500 4C25.500 18 12 30 0 36.500C-12 30 -25.500 18 -25.500 4L-25.500 -28C-25.500 -32.500 -23 -36 -17 -36Z', b.tone(IRON_LIT), [face, b.tone(IRON)], lee(k, 'M0 -40L30 -40L30 40L0 40Z'));
    if (b.lod >= 2) b.line('M-17 -22L6 -6M-19 -6L14 17M-6 -29L19 -12M-15 11L12 -28M-6 23L19 -13M-19 -14L-9 -29M8 20L-18 2', 0.9, b.tone(IRON_LIT, 0, 0.42));
    b.mark(disc(0, -4, 10.5), b.tone(hue, TRIBE_LIT));
    b.mark('M0 3L-7.500 -6.500C-4 -11 4 -11 7.500 -6.500Z', b.tone(mix(hue, WHITE, 0.78), 0.6));
  });
};

/** 跃击兵：弓步腾空，短矛前指，影子留在地上 */
const drawLeaper: Painter = (k) => {
  const { b } = k;
  const hop = wave(k, 2.6, 2.2);
  const me = (fn: () => void): void => b.group(-6, -64 - hop, 0.24, 0.82, 0.82, fn);
  footShadow(k, -4, 19 - hop * 0.8, 4, 0.3);
  if (b.lod >= 1) b.under('M-36 -1C-40 -6 -34 -9 -31 -6C-28 -10 -22 -7 -24 -2ZM16 -1C16 -5 21 -6 22 -3C26 -5 29 -1 26 0Z', b.tone([222, 218, 210], 0, 0.6));
  me(() => {
    backSail(k, { from: 92, to: 214, r: 52 });
    tail(k, -52, 14, -30, 34);
    leg(k, -8, 22, -36, 48, -7, 6.4, 0.8);
    leg(k, 9, 20, 29, 43, 10, 6.4, -0.3);
    torso(k);
  });
  b.group(17, -48 - hop, 0.16, 1, 1, () => {
    b.limb('M-34 0L24 0', 3.2, b.tone(WOOD));
    b.solid('M22 -6.500L45 0L22 6.500C25 2 25 -2 22 -6.500Z', b.tone(IRON_LIT), ['M20 0L46 0L46 8L20 8Z', SHADE]);
  });
  me(() => { arm(k, 20, 8, 33, 13, -4); arm(k, -16, 9, -3, 19, -3); });
};

/** 镜阵：弓着身子推一面凹面镜；白天把光聚成一点，夜里只映着几颗星 */
const drawMirror: Painter = (k) => {
  const { b, t } = k;
  const day = k.frozen ? 0 : 1 - b.night;
  const me = (fn: () => void): void => b.group(-29, -38, 0.14, 0.74, 0.74, fn);
  footShadow(k, -4, 48);
  me(() => {
    backSail(k, { r: 56 });
    tail(k, -40, 36);
    leg(k, -8, 23, -22, 50, 0);
    leg(k, 9, 23, 14, 52, 5);
    torso(k, { mood: 'push' });
  });
  b.group(20, -46, -0.06, 1, 1, () => {
    const frame = b.tone(mix(WOOD, INK, 0.35));
    b.limb('M-6 0L-10 41M2 0L14 41M-16 41L18 41', 4, frame);
    b.solid(disc(-13, 41.5, 5.5) + disc(15, 41.5, 5.5), b.tone(SHELL_TOP));
    b.solid('M4 -39C-16 -36 -19 -14 -19 0C-19 14 -16 36 4 39Z', frame, ['M-24 4L8 4L8 44L-24 44Z', SHADE]);
    b.solid(oval(4, 0, 15, 39), b.tone(BRASS));
    b.solid(oval(5, 0, 11.5, 34.5), css(mix([250, 252, 255], [58, 74, 102], b.night)),
      ['M-8 -40C6 -30 8 -8 -2 40L-20 40L-20 -40Z', css(mix([170, 200, 222], [40, 52, 78], b.night))],
      ['M6 -30C13 -24 15 -10 14 2C12 -8 10 -18 4 -26Z', css(WHITE, 0.25 + 0.75 * day)]);
    if (b.lod >= 2) b.line('M-5 -16L15.500 -16M-6.500 0L16.500 0M-5 16L15.500 16M5 -34L5 34', 0.7, css(mix([120, 150, 176], [92, 112, 146], b.night), 0.7));
    if (b.night > 0.4 && b.lod >= 1) {
      const r = Math.max(1.1, 0.6 * b.px);
      b.mark(disc(4, -21, r) + disc(10, 7, r) + disc(3, 22, r), css(WHITE, b.night * 0.9));
    }
    if (day > 0.05) {
      const flick = day * (0.9 + 0.1 * Math.sin(t * 9));
      b.mark('M7 -34C17 -20 17 20 7 34L60 3L60 -3Z', `rgba(255,248,206,${f2(0.34 * flick)})`);
      b.mark('M14 -13C16 -6 16 6 14 13L60 1.500L60 -1.500Z', `rgba(255,253,236,${f2(0.55 * flick)})`);
      b.mark('M60 -10L62 -2.500L70 0L62 2.500L60 10L58 2.500L50 0L58 -2.500Z', `rgba(255,255,246,${f2(day)})`);
    }
  });
  me(() => { arm(k, 20, 6, 42, -4, -3); arm(k, -14, 9, 39, 15, -5); });
};

/** 飞轮车：矮车头前竖着一只大飞轮，骑手坐在后座 */
const drawFlywheel: Painter = (k) => {
  const { b, hue } = k;
  const spin = k.frozen ? 0 : k.t * 5 + k.phase * 6.283;
  const jig = wave(k, 17, 0.35);
  const me = (fn: () => void): void => b.group(-23, -56 + jig, 0.05, 0.64, 0.64, fn);
  footShadow(k, 0, 54, 6);
  me(() => { backSail(k, { r: 60 }); tail(k, -46, 20, -34, 30); torso(k); });
  const hull = 'M-49 -20C-52 -31 -47 -39 -38 -39L-10 -37C-3 -36.500 -1 -30 6 -28L42 -24C50 -23 53 -18 53 -13C53 -9 51 -8 47 -8L-43 -8C-48 -8 -48 -14 -49 -20Z';
  b.solid(hull, b.tone(PLATE), ['M-54 -18L56 -18L56 -4L-54 -4Z', SHADE], ['M-54 -28L10 -24L56 -20L56 -15L-54 -21Z', b.tone(hue, TRIBE_LIT)]);
  b.solid(disc(-34, -8, 8.5) + disc(2, -8, 8.5), b.tone(SHELL_TOP));
  b.mark(disc(-34, -8, 3.2) + disc(2, -8, 3.2), b.tone(SHELL_LIP));
  b.group(30, -29, spin, 1, 1, () => {
    b.solid(disc(0, 0, 25), b.tone(SHELL_TOP));
    let gaps = '';
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const q = (r: number, w: number): string => pt(Math.cos(a + w) * r, Math.sin(a + w) * r);
      gaps += `M${q(8, -0.24)}L${q(18, -0.42)}A18 18 0 0 1 ${q(18, 0.42)}L${q(8, 0.24)}Z`;
    }
    b.mark(gaps, b.tone(IRON_LIT));
  });
  b.limb('M8 -27L30 -29', 5, b.tone(PLATE));
  b.solid(disc(30, -29, 6), b.tone(hue, TRIBE_LIT));
  if (!k.frozen) b.line('M12 -47A25 25 0 0 1 28 -53.500M50 -13A25 25 0 0 1 36 -4.500', 2.2, css(WHITE, 0.6));
  b.limb('M3 -29L1 -53', 3.2, b.tone(SHELL_TOP));
  me(() => arm(k, 19, 9, 37, 5, -4));
};

/** 轨炮：趴在两根长导轨后面瞄准，背帆像鲨鱼鳍 */
const drawRailgun: Painter = (k) => {
  const { b, hue } = k;
  const me = (fn: () => void): void => b.group(-30, -27, 0.05, 0.8, 0.8, fn);
  footShadow(k, -6, 52, 5);
  me(() => {
    backSail(k, { r: 58, from: 62, to: 178 });
    tail(k, -44, 24, -28, 28);
    leg(k, -10, 24, -34, 33, -4, 6.4, 0.1);
    leg(k, 2, 26, -16, 33, 0, 6.4, 0.1);
    torso(k, { mood: 'aim' });
  });
  b.limb('M17 -25L4 -2M17 -25L32 -2M17 -25L18 -4', 4, b.tone(SHELL_TOP));
  b.group(4, -35, -0.26, 1, 1, () => {
    b.solid(slab(-16, -8.500, 21, 17, 4), b.tone(PLATE), ['M-20 0L10 0L10 10L-20 10Z', SHADE], [slab(-13, -5.500, 9, 6, 1.5), b.tone(hue, TRIBE_LIT)]);
    b.mark('M2 -3.500L70 -3.500L70 3.500L2 3.500Z', b.tone([40, 56, 84], 0.3));
    b.line('M4 0L69 0', 2, css([140, 220, 255], k.frozen ? 0.3 : 0.75 + wave(k, 3, 0.25)));
    b.solid(slab(0, -8.500, 72, 5.6, 2), b.tone(IRON_LIT));
    b.solid(slab(0, 2.900, 72, 5.6, 2), b.tone(IRON));
    for (const x of [16, 33, 50]) b.solid(slab(x, -10, 5.500, 20, 1.5), b.tone(COPPER));
    b.solid(slab(-11, -15, 17, 5, 2.5), b.tone(SHELL_TOP));
  });
  me(() => arm(k, 20, 9, 38, 2, 3));
};

/** 钛甲卫：整套钛灰重甲，肩甲和铁拳比脸还大；肩甲与盔顶刷部族色，远处也认得出是谁的人 */
const drawTitan: Painter = (k) => {
  const { b, hue } = k;
  const br = wave(k, 1.4, 0.6);
  const me = (fn: () => void): void => b.group(0, -55 + br, 0, 1.06, 1.06, fn);
  const plate = b.tone(TITAN), dark = b.tone(TITAN_DARK);
  footShadow(k, 0, 44, 7);
  me(() => { backSail(k, { r: 47, from: 62, to: 206 }); tail(k, -46, 36, -28, 44); });
  for (const x of [-16, 16]) {
    b.limb(`M${x * 0.8} -28L${x} -8`, 13, dark);
    b.solid(`M${x - 11} 0C${x - 12} -10 ${x - 7} -15 ${x} -15C${x + 8} -15 ${x + 15} -8 ${x + 15} 0Z`, plate, [`M${x - 14} -5L${x + 18} -5L${x + 18} 4L${x - 14} 4Z`, SHADE]);
  }
  me(() => {
    torso(k, { cap: [TITAN_LIT, TITAN, TITAN_DARK], sash: false, mood: 'stern' });
    b.solid('M-24.500 9C-10 15 14 15 25 8C25 21 15 29 0 29C-15 29 -25 21 -24.500 9Z', plate, lee(k, 'M4 0C16 6 14 24 -2 34L36 34L36 0Z'));
    b.solid('M0 13.500L8 18L4.500 26L-4.500 26L-8 18Z', b.tone(hue, TRIBE_LIT));
    b.solid('M-5 -35.500C-3 -49 10 -51 16 -34.500C9 -37 2 -37 -5 -35.500Z', b.tone(hue, TRIBE_LIT));
  });
  for (const s of [-1, 1] as const) {
    const x = s * 36, y = -48 + br;
    b.limb(`M${x} ${f1(y)}Q${pt(x + s * 9, y + 12)} ${pt(x + s * 4, y + 24)}`, 11, dark);
    b.group(x + s * 4, y + 26, 0, 1, 1, () => b.solid(disc(0, 0, 10), plate, ['M-12 3L12 3L12 12L-12 12Z', SHADE]));
    b.group(x, y, s * 0.16, 1, 1, () => b.solid('M-14.500 1C-16 -16 16 -16 14.500 1C8 6 -8 6 -14.500 1Z', b.tone(hue, TRIBE_LIT), ['M-20 -2L20 -2L20 8L-20 8Z', SHADE], ['M-11 -7C-7 -12 3 -13 8 -9C1 -10 -5 -8 -9 -3Z', SHEEN]));
  }
};

/** 无帆者：背上只剩两道旧疤，佝偻着护住一点偷来的光 */
const drawNightwalker: Painter = (k) => {
  const { b } = k;
  const sway = wave(k, 1.1, 1);
  const skin = b.tone(PALE, 0.45), dim = b.tone(mix(PALE, INK, 0.3), 0.35), cloth = b.tone(RAG, 0.4);
  footShadow(k, -2, 24);
  b.solid(tube(-14, -22, -28, -2, -46, -4 + sway, 9, 2.5), dim);
  for (const [x0, kx, x1] of [[-8, -14, -8], [6, 10, 12]] as const) {
    b.limb(`M${x0} -28Q${kx} -14 ${x1} -4`, 4.4, dim);
    b.solid(`M${x1 - 4} 0C${x1 - 5} -5 ${x1 + 2} -6 ${x1 + 9} -2C${x1 + 10} 0 ${x1 + 8} 0 ${x1 + 7} 0Z`, dim);
  }
  // 破斗篷裹着隆起的背
  b.solid(`M8 -74C-12 -80 -32 -64 -32 -42L${pt(-37 + sway, -20)}L-28 -26L${pt(-23 + sway, -11)}L-15 -22L${pt(-7 + sway, -9)}L0 -22L${pt(9 + sway, -13)}L15 -34C18 -50 16 -66 8 -74Z`, cloth,
    ['M-44 -30C-20 -22 0 -26 24 -40L24 0L-44 0Z', SHADE]);
  // 斗篷破口里露出的两道疤：帆原本该在的地方
  b.solid('M-28 -57C-25 -67 -17 -72 -9 -72C-11 -62 -16 -51 -24 -44C-28 -47 -29 -53 -28 -57Z', skin);
  b.line('M-24 -62L-20.500 -50M-17 -67.500L-15 -56', Math.max(2.2, 0.8 * b.px), b.tone([158, 74, 86], 0.5));
  b.group(14, -62 + sway * 0.5, 0.3, 0.72, 0.72, () => {
    b.limb('M-3 -30Q-6 -41 -15 -36M9 -30Q13 -41 20 -35', 2.8, dim);
    b.solid('M0 -28C15 -28 25 -13 25 2C25 14 14 21 1 21C-13 21 -25 14 -25 2C-25 -13 -15 -28 0 -28Z', skin, ['M-30 10C-12 18 12 18 30 6L30 30L-30 30Z', SHADE]);
    b.solid('M-28 -1C-31 -20 -16 -33 2 -33C20 -33 31 -21 29 -5C26 -13 17 -17 6 -17C-6 -17 -20 -11 -28 -1Z', dim);
    // 大而发光的眼睛，外眼角耷拉着
    for (const [x, y, s] of [[-7, 0, -1], [16, -1, 1]] as const) {
      const out = y - 1.2, inn = y - 6.4, lid = `L${pt(x + 12, s > 0 ? out : inn)}`;
      b.mark(disc(x, y, 12.5), css(PITY, 0.16 + 0.12 * b.night));
      b.solid(oval(x, y, 8, 8.8), css(PITY), [oval(x + 2, y + 3, 2.8, 3.4), css([60, 48, 66])],
        [`M${pt(x - 12, s > 0 ? inn : out)}${lid}L${pt(x + 12, y - 12)}L${pt(x - 12, y - 12)}Z`, dim]);
      if (b.lod >= 1) b.line(`M${pt(x - 7.6, s > 0 ? inn + 0.9 : out - 0.9)}L${pt(x + 7.6, s > 0 ? out - 0.9 : inn + 0.9)}`, b.inner, b.ink);
    }
  });
  // 两只长手捧着偷来的光
  const gx = 32, gy = -28 + sway;
  b.limb(`M-6 -46Q-2 -14 ${pt(gx - 5, gy + 8)}`, 4, skin);
  b.limb(`M14 -44Q42 -46 ${pt(gx + 8, gy + 7)}`, 4, skin);
  b.mark(disc(gx, gy, 12), css(WARM, 0.2));
  b.solid(`M${pt(gx - 8, gy + 4)}Q${pt(gx, gy + 9)} ${pt(gx + 9, gy + 3)}Q${pt(gx + 10, gy + 11)} ${pt(gx + 1, gy + 12)}Q${pt(gx - 9, gy + 12)} ${pt(gx - 8, gy + 4)}Z`, skin);
  b.mark(disc(gx, gy, 4.8), css(WARM));
  b.mark(disc(gx, gy, 2.3), css(WHITE));
};

const PAINT: Record<UnitType, Painter> = {
  settler: drawSettler, scout: drawScout, slinger: drawSlinger, ironguard: drawIronguard, leaper: drawLeaper,
  mirrorarray: drawMirror, flywheelcar: drawFlywheel, railgun: drawRailgun, titanguard: drawTitan, nightwalker: drawNightwalker,
};

/** (x, y) 为脚底中心，size 为角色总高（像素） */
export function drawUnit(ctx: Canvas2D, x: number, y: number, size: number, look: UnitLook): void {
  const b = new Board(ctx, size, look.night);
  const frozen = look.frozen ?? false, facing = look.facing ?? 1, sun = look.sun ?? -0.4;
  if (frozen) b.ice = 0.5;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale((size / 100) * facing, size / 100);
  PAINT[look.type]({
    b, hue: rgb(look.color), sail: look.sail, t: frozen ? 0 : look.t, frozen,
    phase: ((look.seed ?? 0) * 0.61803) % 1,
    lee: (sun > 0 ? -1 : 1) * facing > 0 ? 1 : -1,
    low: Math.min(1, Math.abs(sun)) * (1 - b.night),
  });
  b.flush(UNIT_BOX);
  ctx.restore();
}

// ───────────────────────── 城市 ─────────────────────────

export interface CityLook {
  pop: number;
  /** 0..4 */
  era: number;
  color: string;
  night: number;
  awake: boolean;
  capital: boolean;
  /** 熔岩管城市 */
  tube: boolean;
  walls: boolean;
  wonders: number;
  concealed: boolean;
  t: number;
  seed: number;
  /** 太阳方位，含义同 UnitLook.sun */
  sun?: number;
}

interface Town {
  b: Board;
  hue: RGB;
  era: number;
  /** 灯火强度 0..1：夜里且醒着 */
  lit: number;
  /** 日照强度 0..1 */
  day: number;
  t: number;
  seed: number;
  lee: 1 | -1;
  low: number;
  shadow: string[];
}
/** 各纪的墙体色：毛石、烧结砖、金属灰、浅合金、象牙白 */
const WALL: readonly RGB[] = [[186, 178, 164], [206, 188, 156], [184, 191, 198], [212, 218, 223], [240, 238, 230]];
const PV: RGB = [40, 66, 122];
const EMBER: RGB = [255, 138, 72];
const FILAMENT: RGB = [255, 176, 92];
const SKYGLASS: RGB = [132, 190, 226];

/** 以 seed 与序号取一个 0..1 的定值 */
function dice(seed: number, i: number): number {
  const v = Math.sin(seed * 127.1 + i * 311.7 + 17.3) * 43758.5453;
  return v - Math.floor(v);
}

/** 背光半边：x 为中轴，a 为半宽 */
const dusk = (w: Town, x: number, a: number, top: number, bottom: number): Over => {
  const s = w.lee;
  return [`M${pt(x + s * a * 0.12, top)}Q${pt(x + s * a * 0.62, (top + bottom) / 2)} ${pt(x + s * a * 0.2, bottom)}L${pt(x + s * a * 1.6, bottom)}L${pt(x + s * a * 1.6, top)}Z`, SHADE];
};
/** 往背光侧放倒的地面影子；全城合并成一条路径，重叠处不会加深 */
function cast(w: Town, x: number, y: number, a: number, h: number): void {
  const s = w.lee, L = h * (0.45 + 0.85 * w.low), drop = L * 0.2, r = Math.min(a * 0.55, 6);
  if (L < a * 1.2) { w.shadow.push(oval(x + s * L * 0.6, y + a * 0.05, a + L * 0.5, a * 0.3)); return; }
  const P = (dx: number, dy: number): string => pt(x + s * dx, y + dy);
  w.shadow.push(`M${P(-a * 0.8, -a * 0.12)}L${P(a * 0.4, -a * 0.3)}L${P(L, drop - r)}Q${P(L + r * 1.5, drop + r * 0.1)} ${P(L - r * 0.4, drop + r)}L${P(-a * 0.2, a * 0.36)}Z`);
}
/** 门窗：白天是暗孔，夜里醒着时发暖白光 */
const pane = (w: Town): string => css(mix(w.b.night > 0.5 ? [26, 33, 48] : [52, 58, 70], WARM, w.lit));
function windows(w: Town, d: string, x: number, y: number, r: number): void {
  w.b.mark(d, pane(w));
  if (w.lit > 0.05 && w.b.lod >= 1) w.b.mark(disc(x, y, r), css(WARM, 0.16 * w.lit));
}

function dome(w: Town, x: number, y: number, W: number, h: number, c: RGB, band = false): void {
  const { b } = w, a = W / 2;
  cast(w, x, y, a, h);
  const over: Over[] = [dusk(w, x, a, y - h * 1.2, y + W * 0.2)];
  if (band) over.unshift([`M${pt(x - a * 1.2, y - h * 0.46)}Q${pt(x, y - h * 0.2)} ${pt(x + a * 1.2, y - h * 0.46)}L${pt(x + a * 1.2, y - h * 0.7)}Q${pt(x, y - h * 0.44)} ${pt(x - a * 1.2, y - h * 0.7)}Z`, b.tone(w.hue, TRIBE_LIT)]);
  b.solid(`M${pt(x - a, y)}C${pt(x - a * 1.04, y - h * 1.32)} ${pt(x + a * 1.04, y - h * 1.32)} ${pt(x + a, y)}Q${pt(x, y + W * 0.15)} ${pt(x - a, y)}Z`, b.tone(c), ...over);
  if (b.lod >= 2 && !band) b.line(`M${pt(x - a * 0.92, y - h * 0.38)}Q${pt(x, y - h * 0.2)} ${pt(x + a * 0.92, y - h * 0.38)}M${pt(x - a * 0.66, y - h * 0.72)}Q${pt(x, y - h * 0.58)} ${pt(x + a * 0.66, y - h * 0.72)}`, b.inner * 0.7, b.tone(mix(c, INK, 0.45), 0, 0.8));
  const dw = Math.min(W * 0.15, 2.8), dy = y + W * 0.06, dh = h * 0.4;
  windows(w, `M${pt(x - dw, dy)}L${pt(x - dw, dy - dh * 0.5)}Q${pt(x - dw, dy - dh)} ${pt(x, dy - dh)}Q${pt(x + dw, dy - dh)} ${pt(x + dw, dy - dh * 0.5)}L${pt(x + dw, dy)}Z`, x, dy - dh * 0.4, W * 0.36);
}

/** 圆柱塔楼：平顶，环形窗带 */
function drum(w: Town, x: number, y: number, W: number, h: number, c: RGB, rows: number, band = false): void {
  const { b } = w, a = W / 2, k = W * 0.15;
  cast(w, x, y, a, h);
  const over: Over[] = [dusk(w, x, a, y - h - k, y + k * 2)];
  if (band) over.unshift([`M${pt(x - a - 1, y - h + 1.5)}Q${pt(x, y - h + 1.5 + k * 1.8)} ${pt(x + a + 1, y - h + 1.5)}L${pt(x + a + 1, y - h + 5)}Q${pt(x, y - h + 5 + k * 1.8)} ${pt(x - a - 1, y - h + 5)}Z`, b.tone(w.hue, TRIBE_LIT)]);
  b.solid(`M${pt(x - a, y - h)}L${pt(x - a, y)}Q${pt(x, y + k * 2)} ${pt(x + a, y)}L${pt(x + a, y - h)}Z`, b.tone(c), ...over);
  b.solid(oval(x, y - h, a, k), b.tone(mix(c, WHITE, 0.45)));
  let d = '';
  const n = W > 13 ? 3 : 2, ww = W > 13 ? 2 : 1.8;
  for (let r = 0; r < rows; r++)
    for (let i = 0; i < n; i++) {
      const u = (i + 0.5) / n * 2 - 1, wx = x + u * a * 0.8, wy = y - h + (band ? 9 : 5.5) + r * 5.6 + k * (1 - u * u);
      if (wy + 3 > y) continue;
      if (w.lit > 0 && dice(w.seed + x, r * 7 + i) > 0.86) continue;
      d += `M${pt(wx - ww / 2, wy)}l${ww} 0l0 3l${-ww} 0Z`;
    }
  if (d) windows(w, d, x, y - h * 0.5, a * 0.9);
}

/** 半圆筒舱：横卧的拱顶 */
function vault(w: Town, x: number, y: number, W: number, h: number, c: RGB): void {
  const { b } = w, a = W / 2;
  cast(w, x, y, a, h);
  b.solid(`M${pt(x - a, y)}L${pt(x - a, y - h * 0.35)}Q${pt(x - a, y - h)} ${pt(x - a + h * 0.7, y - h)}L${pt(x + a - h * 0.7, y - h)}Q${pt(x + a, y - h)} ${pt(x + a, y - h * 0.35)}L${pt(x + a, y)}Z`, b.tone(c),
    [`M${pt(x - a, y - h * 0.42)}L${pt(x + a, y - h * 0.42)}L${pt(x + a, y + 2)}L${pt(x - a, y + 2)}Z`, SHADE]);
  let d = '';
  for (let i = 0; i < 3; i++) d += `M${pt(x + (i - 1) * W * 0.27 - 1.2, y - h * 0.36)}l2.400 0l0 2.400l-2.400 0Z`;
  windows(w, d, x, y - h * 0.3, a * 0.8);
}

/** 高塔：流线型尖顶，带玻璃环 */
function spire(w: Town, x: number, y: number, W: number, h: number, c: RGB): void {
  const { b } = w, a = W / 2;
  cast(w, x, y, a, h);
  b.solid(`M${pt(x - a, y)}C${pt(x - a, y - h * 0.62)} ${pt(x - a * 0.52, y - h * 0.86)} ${pt(x, y - h)}C${pt(x + a * 0.52, y - h * 0.86)} ${pt(x + a, y - h * 0.62)} ${pt(x + a, y)}Q${pt(x, y + W * 0.26)} ${pt(x - a, y)}Z`, b.tone(c), dusk(w, x, a, y - h, y + W * 0.3));
  const glass = css(mix(b.night > 0.5 ? [38, 54, 84] : SKYGLASS, WARM, w.lit));
  const n = Math.max(2, Math.round(h / 13));
  let d = '';
  for (let i = 0; i < n; i++) {
    const v = y - h * (0.14 + (0.6 * i) / n), hw = a * (0.84 - 0.36 * (i / n) ** 2);
    d += `M${pt(x - hw, v)}Q${pt(x, v + W * 0.16)} ${pt(x + hw, v)}l0 -2.600Q${pt(x, v - 2.6 + W * 0.16)} ${pt(x - hw, v - 2.6)}Z`;
  }
  b.mark(d, glass);
  if (w.lit > 0.05) b.mark(oval(x, y - h * 0.42, a * 1.5, h * 0.42), css(WARM, 0.12 * w.lit));
}

/** 热石堆：白天晒烫，夜里从石缝里透出余温 */
function cairn(w: Town, x: number, y: number, k = 1): void {
  const { b } = w;
  cast(w, x, y, 6 * k, 8 * k);
  const stone = WALL[0]!;
  const warm = b.night * (0.55 + 0.25 * Math.sin(w.t * 1.2 + x)) * (w.lit > 0 ? 1 : 0.35);
  if (warm > 0.02) b.mark(oval(x, y - 2 * k, 10 * k, 6 * k), css(EMBER, 0.28 * warm));
  for (const [dx, dy, r, t] of [[-4.6, 0, 3.8, 0.1], [4.6, 0.2, 3.7, 0.25], [0, 0.8, 3.9, 0], [-2.3, -4.6, 3.4, 0.2], [2.6, -4.4, 3.2, 0.05], [0.2, -8.4, 2.8, 0]] as const) {
    b.solid(oval(x + dx * k, y + dy * k, r * k, r * 0.8 * k), b.tone(mix(mix(stone, INK, t), EMBER, 0.55 * warm), 0.7 * warm));
  }
}

/** 聚光镜：立在杆上的抛光圆镜，朝向太阳 */
function reflector(w: Town, x: number, y: number, h: number, r: number): void {
  const { b } = w, s = -w.lee;
  cast(w, x, y, r * 0.7, h + r);
  b.limb(`M${pt(x, y)}L${pt(x, y - h)}M${pt(x - 3, y + 0.6)}L${pt(x + 3, y + 0.6)}`, 1.8, b.tone(mix(WOOD, INK, 0.25)));
  b.group(x, y - h, s * 0.42, 1, 1, () => {
    b.solid(oval(0, 0, r, r * 0.94), b.tone(BRASS, 0.3 * w.lit));
    b.mark(oval(0, 0, r * 0.76, r * 0.71), css(mix(mix([64, 80, 108], WARM, w.lit), [250, 252, 255], w.day)));
    b.mark(`M${pt(-r * 0.62, r * 0.2)}Q${pt(-r * 0.1, r * 0.25)} ${pt(r * 0.35, -r * 0.6)}L${pt(-r * 0.8, -r * 0.8)}Z`, css(mix([120, 148, 180], [176, 206, 228], w.day), 0.55 * Math.max(w.day, 0.4)));
  });
  if (w.lit > 0.05) b.mark(disc(x, y - h, r * 1.7), css(WARM, 0.16 * w.lit));
  if (w.day > 0.5 && b.lod >= 1) {
    const g = r * (0.5 + 0.12 * Math.sin(w.t * 2 + x)), cx = x + s * r * 0.3, cy = y - h - r * 0.3;
    b.mark(`M${pt(cx, cy - g)}L${pt(cx + g * 0.18, cy - g * 0.18)}L${pt(cx + g, cy)}L${pt(cx + g * 0.18, cy + g * 0.18)}L${pt(cx, cy + g)}L${pt(cx - g * 0.18, cy + g * 0.18)}L${pt(cx - g, cy)}L${pt(cx - g * 0.18, cy - g * 0.18)}Z`, css(WHITE, w.day));
  }
}

/** 塔架：两腿交叉斜撑 */
function pylon(w: Town, x: number, y: number, h: number, W = 9): void {
  const { b } = w, a = W / 2, t = a * 0.28;
  cast(w, x, y, a * 0.6, h);
  const at = (u: number, s: number): string => pt(x + s * lerp(a, t, u), y - h * u);
  b.limb(`M${at(0, -1)}L${at(1, -1)}M${at(0, 1)}L${at(1, 1)}`, 1.5, b.tone([128, 136, 148]));
  b.line(`M${at(0.04, -1)}L${at(0.4, 1)}L${at(0.7, -1)}L${at(1, 1)}M${at(0.04, 1)}L${at(0.4, -1)}L${at(0.7, 1)}L${at(1, -1)}`, 0.9, b.tone([116, 124, 137]));
}

/** 敞口电子管：不用玻璃泡，灯丝、栅极、屏极直接露在真空里 */
function tubes(w: Town, x: number, y: number): void {
  const { b } = w;
  cast(w, x, y, 9, 9);
  const on = Math.max(w.lit, 0.72 * w.day, 0.06), metal = b.tone([112, 120, 134]);
  b.solid(slab(x - 10.5, y - 2.4, 21, 5, 1.6), metal);
  for (let i = 0; i < 3; i++) {
    const cx = x - 6.6 + i * 6.6, h = i === 1 ? 15 : 12, f = on * (0.88 + 0.12 * Math.sin(w.t * 5 + i * 2 + x));
    if (b.lod >= 1) b.mark(oval(cx, y - h * 0.62, 5.2, h * 0.62), css(FILAMENT, f2n(0.2 * f * (0.4 + 0.6 * b.night))));
    b.solid(slab(cx - 1.7, y - h - 1, 3.4, h - 1, 1.7), b.tone(mix([150, 84, 48], FILAMENT, f), f), [slab(cx - 0.7, y - h, 1.4, h - 3, 0.7), css([255, 236, 190], f2n(f))]);
    b.limb(`M${pt(cx - 2.6, y - h * 0.36)}L${pt(cx + 2.6, y - h * 0.36)}M${pt(cx - 2.6, y - h * 0.68)}L${pt(cx + 2.6, y - h * 0.68)}`, 1, metal);
  }
}

/** 光伏场：一片铺在月壤上的人造背帆 */
function pvfield(w: Town, x: number, y: number, rows = 2): void {
  const { b } = w, s = -w.lee;
  for (let r = 0; r < rows; r++) {
    const oy = y + r * 6.4 - 3.4, ox = x + (r % 2 ? 1.2 : -1.2), a = 8.4, h = 5.2;
    cast(w, ox, oy, 7, 3);
    b.solid(`M${pt(ox - a, oy)}L${pt(ox - a + s * 2, oy - h)}L${pt(ox + a + s * 2, oy - h)}L${pt(ox + a, oy)}Z`, b.tone(PV, 0.15), [`M${pt(ox - a - 2, oy - h)}L${pt(ox + 1, oy - h)}L${pt(ox - a + 2, oy)}L${pt(ox - a - 4, oy)}Z`, `rgba(190,216,255,${f2(0.36 * w.day)})`]);
    if (b.lod >= 1) b.line(`M${pt(ox - a / 3, oy)}L${pt(ox - a / 3 + s * 2, oy - h)}M${pt(ox + a / 3, oy)}L${pt(ox + a / 3 + s * 2, oy - h)}M${pt(ox - a + s, oy - h / 2)}L${pt(ox + a + s, oy - h / 2)}`, 0.7, b.tone([132, 164, 224], 0.2, 0.9));
  }
}

/** 发射塔：细高的桅杆，顶上一盏慢闪的灯 */
function mast(w: Town, x: number, y: number, h: number): void {
  const { b } = w;
  pylon(w, x, y, h * 0.62, 8);
  b.limb(`M${pt(x, y - h * 0.6)}L${pt(x, y - h)}`, 1.5, b.tone([176, 184, 194]));
  b.limb(`M${pt(x - 4.5, y - h * 0.72)}L${pt(x + 4.5, y - h * 0.72)}M${pt(x - 3, y - h * 0.84)}L${pt(x + 3, y - h * 0.84)}`, 1.2, b.tone([176, 184, 194]));
  const on = Math.sin(w.t * 2.4 + x) > 0 ? 1 : 0.35;
  b.solid(disc(x, y - h - 1, 1.9), b.tone(mix([196, 92, 70], [255, 120, 92], w.lit * on), w.lit));
  if (w.lit > 0.05) b.mark(disc(x, y - h - 1, 4.6), css([255, 120, 92], 0.3 * w.lit * on));
}

/** 光环：绕塔悬着的一圈亮环，分前后两半画 */
function halo(w: Town, x: number, y: number, rx: number, back: boolean): void {
  const { b } = w, ry = rx * 0.3;
  const c = css(mix([84, 94, 116], [255, 238, 192], Math.max(w.lit, 0.94 * w.day)));
  const d = back ? `M${pt(x - rx, y)}A${f1(rx)} ${f1(ry)} 0 0 1 ${pt(x + rx, y)}` : `M${pt(x + rx, y)}A${f1(rx)} ${f1(ry)} 0 0 1 ${pt(x - rx, y)}`;
  if (w.lit > 0.05 && !back) b.mark(`${oval(x, y, rx * 1.18, ry * 1.6)}`, css(WARM, 0.14 * w.lit));
  b.limb(d, 2.6, c);
}

/** 部族的扇形帆徽，立在杆顶 */
function crest(w: Town, x: number, y: number, h: number, r: number): void {
  const { b, hue } = w;
  b.limb(`M${pt(x, y)}L${pt(x, y - h)}`, r > 9 ? 2.2 : 1.3, b.tone([206, 200, 186]));
  const cy = y - h, n = 4, a0 = Math.PI * 0.08, a1 = Math.PI * 0.92;
  const at = (i: number, f = 1): [number, number] => { const a = lerp(a0, a1, i / n); return [x + Math.cos(a) * r * f, cy - Math.sin(a) * r * f]; };
  let d = `M${pt(x, cy)}L${pt(...at(0))}`, ribs = '';
  for (let i = 0; i < n; i++) d += `Q${pt(...at(i + 0.5, 0.92))} ${pt(...at(i + 1))}`;
  for (let i = 1; i < n; i++) ribs += `M${pt(x, cy)}L${pt(...at(i))}`;
  const deep = b.tone(mix(hue, INK, 0.26), 0.6);
  const cell = (i: number): Over => [`M${pt(x, cy)}L${pt(...at(i))}L${pt(...at(i + 1))}Z`, deep];
  b.solid(`${d}Z`, b.tone(hue, 0.9), cell(0), cell(2));
  if (r > 9 && b.lod >= 1) b.line(ribs, b.inner, b.tone(mix(hue, INK, 0.62)));
  if (r > 9) b.solid(disc(x, cy, 2.6), b.tone([255, 240, 200], w.lit));
}

/** 烧结墙：back 为后半圈 */
function rampart(w: Town, back: boolean): void {
  const { b } = w, rx = 48, ry = 23, cy = 2, h = back ? 6 : 8;
  const c = WALL[1]!, n = back ? 9 : 11;
  const a = (u: number): number => (back ? Math.PI * (1.03 + 0.94 * u) : Math.PI * (0.03 + 0.94 * u));
  const at = (u: number, dy: number): string => pt(Math.cos(a(u)) * rx, cy + Math.sin(a(u)) * ry + dy);
  const span = (u0: number, u1: number): void => {
    let top = '', low = '';
    const m = 5;
    for (let i = 0; i <= m; i++) { const u = lerp(u0, u1, i / m); top += `${i ? 'L' : 'M'}${at(u, -h)}`; low = `L${at(u, 0)}${low}`; }
    b.solid(`${top}${low}Z`, b.tone(c));
  };
  if (back) span(0, 1);
  else {
    // 正面留一道门
    span(0, 0.44);
    span(0.56, 1);
    windows(w, `M${at(0.46, 0)}L${at(0.46, -h * 0.7)}L${at(0.54, -h * 0.7)}L${at(0.54, 0)}Z`, 0, cy + ry - 3, 7);
  }
  // 垛口
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    if (!back && Math.abs(u - 0.5) < 0.04) continue;
    const [x, y] = [Math.cos(a(u)) * rx, cy + Math.sin(a(u)) * ry];
    b.solid(slab(x - 3, y - h - 2.6, 6, back ? 5 : h + 2.8, 0.8), b.tone(mix(c, WHITE, 0.22)), dusk(w, x, 3, y - h - 3, y + 1));
  }
}

/** 三种奇观的地标：巨镜、巨晷、灯塔 */
function wonder(w: Town, i: number): void {
  const { b } = w;
  const gold = b.tone(BRASS, 0.5);
  if (i === 0) {
    cast(w, -40, -9, 8, 26);
    b.limb('M-45 -8L-40 -24L-35 -8', 2, gold);
    b.solid(disc(-40, -25, 10.5), gold);
    b.mark(disc(-40, -25, 7.8), css(mix(mix([70, 88, 120], WARM, w.lit), [252, 253, 255], w.day)));
    b.mark('M-46 -21Q-40 -21 -35.500 -31.500L-46 -33Z', css([170, 200, 226], 0.55 * Math.max(w.day, 0.5)));
  } else if (i === 1) {
    cast(w, 40, -9, 6, 34);
    b.solid('M33 -8L45 -44L47 -8Z', b.tone([236, 230, 214]), w.lee > 0 ? ['M42 -50L50 -50L50 0L43 0Z', SHADE] : ['M30 -50L43 -50L40 0L30 0Z', SHADE]);
    b.solid(oval(40, -7.5, 11, 3.4), gold);
    b.solid(disc(45, -45, 2.4), gold);
  } else {
    cast(w, -22, -15, 5, 44);
    b.solid('M-27 -14L-25 -46L-19 -46L-17 -14Q-22 -11 -27 -14Z', b.tone([236, 230, 214]), dusk(w, -22, 5, -48, -10), ['M-30 -34L-14 -34L-14 -28L-30 -28Z', b.tone(w.hue, TRIBE_LIT)]);
    if (w.lit > 0.05) b.mark(disc(-22, -51, 11), css(WARM, 0.2 * w.lit));
    b.solid(disc(-22, -51, 4.6), css(mix([88, 98, 120], [255, 248, 216], Math.max(w.lit, 0.9 * w.day))));
  }
}

/** 建筑落位：前几个贴着中心，人口越多越往外铺；越靠近中心越高 */
const PLOTS: readonly (readonly [x: number, y: number, tall: number])[] = [
  [0, -3, 1], [-18, 2, 0.8], [18, 1, 0.8], [-9, 10, 0.55], [10, 11, 0.6], [-30, -5, 0.6], [30, -6, 0.6],
  [-13, -13, 0.85], [14, -14, 0.85], [-25, 12, 0.45], [26, 12, 0.45], [1, 18, 0.4], [-40, 5, 0.4], [40, 5, 0.4],
];
/** 熔岩管城市：地面只有洞口四周的一圈 */
const RIM_PLOTS: readonly (readonly [x: number, y: number, tall: number])[] = [
  [-38, -5, 0.6], [38, -6, 0.6], [-24, -16, 0.7], [26, -17, 0.7], [-40, 9, 0.4], [40, 9, 0.4], [-28, 19, 0.35], [29, 19, 0.35], [1, -21, 0.8],
];

/** 在一块地上按纪元造一座房子；role 决定是民居还是这一纪的标志设备 */
function build(w: Town, i: number, x: number, y: number, tall: number): void {
  const { era, seed } = w;
  const r = dice(seed, i), W = 13 + r * 4;
  // 城郊留着上一纪的老房子
  const old = i > 4 && dice(seed, i + 40) < 0.34 ? 1 : 0;
  const e = Math.max(0, era - old), c = mix(WALL[e]!, dice(seed, i + 9) > 0.5 ? WHITE : INK, 0.07);
  const gear = i % 3 === (seed + 1) % 3 && i > 0;
  if (e === 0) {
    if (i === 3 || (gear && r > 0.4)) cairn(w, x, y, 0.95);
    else dome(w, x, y, W + 3 * tall, 8 + 8 * tall, c);
  } else if (e === 1) {
    if (gear) reflector(w, x, y, 9 + 6 * tall, 5.6);
    else dome(w, x, y, W + 3 * tall, 9 + 9 * tall, c, i % 2 === 1);
  } else if (e === 2) {
    if (gear) { if (i % 2) tubes(w, x, y); else { const h = 18 + 11 * tall; pylon(w, x, y, h); reflector(w, x, y - h, 2, 4.4); } }
    else drum(w, x, y, W - 1, 10 + 12 * tall, c, 3, i % 2 === 1);
  } else if (e === 3) {
    if (gear) { if (y > 3) pvfield(w, x, y); else mast(w, x, y, 28 + 13 * tall); }
    else if (tall > 0.7) drum(w, x, y, W - 1, 13 + 15 * tall, c, 4, i % 2 === 1);
    else vault(w, x, y, W + 5, 9 + 3 * tall, c);
  } else if (gear && y > 8) pvfield(w, x, y);
  else if (tall > 0.7) spire(w, x, y, W - 2, 18 + 17 * tall * (0.7 + 0.3 * r), c);
  else if (r > 0.5) dome(w, x, y, W + 1, 11, c, true);
  else vault(w, x, y, W + 5, 10, c);
}

/** (x, y) 为城市地面中心，size 约等于六边形宽度；含首都帆徽在内总高约 0.7 倍 size */
export function drawCity(ctx: Canvas2D, x: number, y: number, size: number, look: CityLook): void {
  const b = new Board(ctx, size, look.night, 0.72);
  const sun = look.sun ?? -0.5, night = clamp01(look.night);
  const w: Town = {
    b, hue: rgb(look.color), era: Math.max(0, Math.min(4, Math.round(look.era))),
    lit: look.awake ? night : 0, day: 1 - night, t: look.t, seed: Math.abs(Math.round(look.seed)),
    lee: sun > 0 ? -1 : 1, low: Math.min(1, Math.abs(sun)), shadow: [],
  };
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 100, size / 100);
  if (look.concealed) hideout(w, look);
  else town(w, look);
  if (w.shadow.length > 0) b.under(w.shadow.join(''), `rgba(6,8,16,${f2(0.1 + 0.42 * w.day)})`);
  b.flush(CITY_BOX);
  ctx.restore();
}

function town(w: Town, look: CityLook): void {
  const { b } = w;
  const pop = Math.max(1, look.pop);
  // 踩实的地面
  for (const k of [1, 0.84, 0.66]) b.under(oval(0, 3, 49 * k, 23 * k), `rgba(18,20,28,${f2(0.055 + 0.05 * b.night)})`);
  if (w.lit > 0.05) for (const [k, a] of [[1.12, 0.03], [0.98, 0.04], [0.82, 0.05], [0.62, 0.07]] as const) b.under(oval(0, 3, 50 * k, 24 * k), css(WARM, a * w.lit));
  const plots = look.tube ? RIM_PLOTS : PLOTS;
  const count = Math.min(plots.length, look.tube ? 2 + Math.floor(pop * 0.6) : 2 + pop);
  const jobs: { y: number; go: () => void }[] = [];
  plots.slice(0, count).forEach(([px, py, tall], i) => {
    if (!look.tube && i === 0) return;
    if (look.wonders > 0 && (i === 5 || (i === 12))) return;
    if (look.wonders > 1 && (i === 6 || (i === 13))) return;
    jobs.push({ y: py, go: () => build(w, look.tube ? i + 5 : i, px, py, tall) });
  });
  for (let i = 0; i < Math.min(3, look.wonders); i++) jobs.push({ y: [-9, -9, -15][i]!, go: () => wonder(w, i) });
  if (look.tube) jobs.push({ y: -14, go: () => pit(w, look) });
  else jobs.push({ y: -3, go: () => heart(w, look) });
  jobs.sort((p, q) => p.y - q.y);
  if (look.walls) rampart(w, true);
  for (const j of jobs) j.go();
  if (look.walls) rampart(w, false);
  // 冬眠：只剩一点呼吸般的光
  if (!look.awake && b.night > 0.3) {
    const breath = (0.5 + 0.5 * Math.sin(look.t * 1.05 + w.seed)) ** 2;
    const cy = look.tube ? 6 : 1;
    b.mark(disc(0, cy, 9), css(GLOW_A, 0.05 + 0.13 * breath));
    b.mark(disc(0, cy, 2.2), css(mix(GLOW_A, GLOW_B, 0.4), 0.3 + 0.6 * breath));
  }
}

/** 市中心的主楼；首都在它顶上立一面巨大的部族帆徽。总高压在 0.66 倍宽度以内，好让出名牌的位置 */
function heart(w: Town, look: CityLook): void {
  const c = WALL[w.era]!, big = 1 + Math.min(look.pop, 14) * 0.016, cap = look.capital;
  const flag = (h: number): void => (cap ? crest(w, 0, -3 - h, 7.5, 13.5) : crest(w, 0, -3 - h, 4.8, 6.8));
  if (w.era === 0) { dome(w, 0, -3, 28 * big, 19 * big, c); flag(17.5 * big); }
  else if (w.era === 1) { dome(w, 0, -3, 28 * big, 22 * big, c, true); flag(20.5 * big); }
  else if (w.era === 2) { drum(w, 0, -3, 20 * big, 26 * big, c, 4, true); flag(26 * big); }
  else if (w.era === 3) { drum(w, 0, -3, 19 * big, 31 * big, c, 5, true); flag(31 * big); }
  else {
    const h = 36 * big;
    halo(w, 0, -3 - h * 0.66, 19, true);
    spire(w, 0, -3, 17 * big, h, c);
    halo(w, 0, -3 - h * 0.66, 19, false);
    flag(h - 3);
  }
}

/** 熔岩管洞口：一圈亮边、向下盘旋的灯、架在洞上的吊架 */
function pit(w: Town, look: CityLook): void {
  const { b } = w;
  const pop = Math.max(1, look.pop);
  const rock: RGB = [150, 145, 140];
  b.solid('M-33 0C-34 -12 -16 -17 2 -16.500C20 -16 35 -11 34 1C33 13 16 18 -1 17.500C-18 17 -32 12 -33 0Z', b.tone(mix(rock, WHITE, 0.3)), lee({ lee: w.lee } as Kin, 'M6 -20L40 -20L40 20L-4 20C14 10 16 -8 6 -20Z'));
  // 洞壁与洞底
  b.solid('M-28 1C-29 -9 -13 -13 2 -13C17 -12.500 30 -8 29 2C28 11 14 14.500 -1 14C-15 14 -27 10 -28 1Z', b.tone(mix(rock, INK, 0.45)),
    ['M-28 6C-20 -3 20 -4 30 7L30 20L-30 20Z', b.night > 0.5 && w.lit > 0 ? css([74, 52, 40]) : css([16, 17, 24])],
    ['M-22 12C-14 4 14 3 23 13L23 20L-22 20Z', w.lit > 0 ? css(mix([16, 17, 24], [255, 206, 128], 0.75 * w.lit)) : css([8, 9, 14])]);
  // 沿洞壁向下的灯火
  const n = Math.min(12, 4 + pop);
  const dim = look.awake ? 0.45 + 0.55 * w.lit : 0.08;
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1), a = Math.PI * (1.06 + 0.88 * u), k = 1 - 0.16 * (i % 2);
    const lx = Math.cos(a) * 25 * k, ly = 2 + Math.sin(a) * 11 * k + (i % 2) * 3.4;
    if (b.lod >= 1 && dim > 0.2) b.mark(disc(lx, ly, 3), css(WARM, 0.24 * dim));
    b.mark(disc(lx, ly, Math.max(1.1, 0.55 * b.px)), css(mix([60, 56, 54], WARM, dim)));
  }
  // 吊架与吊舱
  b.limb('M-15 -12L0 -36L15 -12', 2.2, b.tone([128, 136, 148]));
  b.limb('M0 -36L0 0', 1.1, b.tone(ROPE));
  b.solid(slab(-4.5, -3, 9, 8, 2), b.tone(w.hue, TRIBE_LIT));
  b.mark(slab(-2.4, -0.8, 4.8, 3.2, 0.8), pane(w));
  if (look.capital) crest(w, 0, -36, 8, 14);
  else crest(w, 0, -36, 4, 7);
}

/** 伪装：半透明的缓丘，颜色大半借自脚下的月壤；不插旗，也不漏一点光 */
function hideout(w: Town, look: CityLook): void {
  const { b } = w;
  const lumps: readonly (readonly [x: number, y: number, r: number])[] = [[0, -1, 19], [-24, 5, 13], [24, 4, 14], [-14, -11, 12], [15, -12, 12], [5, 14, 12], [-37, -4, 9], [38, -5, 9], [-15, 17, 9]];
  const list = lumps.slice(0, Math.min(9, 3 + Math.floor(look.pop / 2))).map(([x, y, r]) => [x, y, r * (0.92 + 0.16 * dice(w.seed, x))] as const);
  for (const [x, y, r] of [...list].sort((p, q) => p[1] - q[1])) {
    const h = r * 0.6;
    cast(w, x, y, r * 0.8, h * 0.8);
    const d = `M${pt(x - r, y)}C${pt(x - r * 0.72, y - h * 1.28)} ${pt(x + r * 0.72, y - h * 1.28)} ${pt(x + r, y)}C${pt(x + r * 0.6, y + r * 0.2)} ${pt(x - r * 0.6, y + r * 0.2)} ${pt(x - r, y)}Z`;
    b.mark(d, css(mix([158, 153, 147], [44, 50, 64], b.night), 0.55), dusk(w, x, r, y - h, y + r * 0.3),
      [`M${pt(x - w.lee * r, y - h * 1.2)}L${pt(x + w.lee * r * 0.2, y - h * 1.2)}Q${pt(x - w.lee * r * 0.5, y - h * 0.7)} ${pt(x - w.lee * r * 0.62, y + r * 0.2)}L${pt(x - w.lee * r * 1.1, y + r * 0.2)}Z`, `rgba(255,253,246,${f2(0.05 + 0.13 * w.day)})`]);
    b.line(d, 0.6, `rgba(20,21,28,${f2(0.34 - 0.1 * b.night)})`);
  }
}

// ───────────────────────── 资源 ─────────────────────────

const ICE: RGB = [206, 238, 250];
const ICE_DEEP: RGB = [126, 190, 222];
const MOSS: RGB = [70, 44, 96];
const MOSS_LIT: RGB = [146, 98, 190];
const ROCK: RGB = [158, 152, 146];
const ILMENITE: RGB = [40, 56, 96];
const KREEP: RGB = [166, 112, 74];

type Ground = (b: Board, night: number) => void;

/** 立着的晶体：受光面、背光面各一块 */
function shard(b: Board, x: number, y: number, W: number, h: number, tilt: number, c: RGB, deep: RGB): void {
  const a = W / 2, tx = x + tilt;
  b.solid(`M${pt(x - a, y)}L${pt(tx - a * 0.8, y - h * 0.72)}L${pt(tx + a * 0.1, y - h)}L${pt(tx + a * 0.86, y - h * 0.64)}L${pt(x + a, y)}L${pt(x + a * 0.1, y + a * 0.36)}Z`, b.tone(c, 0.15),
    [`M${pt(tx + a * 0.1, y - h)}L${pt(tx * 0.6 + x * 0.4 + a * 0.14, y - h * 0.58)}L${pt(x + a * 0.2, y + a)}L${pt(x + a * 2, y + a)}L${pt(tx + a * 2, y - h)}Z`, b.tone(deep, 0.15)],
    [`M${pt(x - a * 0.72, y - h * 0.06)}L${pt(tx - a * 0.52, y - h * 0.66)}L${pt(tx - a * 0.18, y - h * 0.74)}L${pt(x - a * 0.4, y - h * 0.02)}Z`, css(WHITE, 0.5 - 0.25 * b.night)]);
}
/** 圆润的石块，带受光与背光两阶 */
function boulder(b: Board, x: number, y: number, r: number, c: RGB, k = 0.8): void {
  const h = r * k;
  b.solid(`M${pt(x - r, y)}C${pt(x - r * 1.05, y - h * 0.9)} ${pt(x - r * 0.5, y - h * 1.5)} ${pt(x + r * 0.05, y - h * 1.4)}C${pt(x + r * 0.7, y - h * 1.35)} ${pt(x + r * 1.1, y - h * 0.7)} ${pt(x + r, y)}Q${pt(x, y + h * 0.5)} ${pt(x - r, y)}Z`, b.tone(c),
    [`M${pt(x + r * 0.2, y - h * 1.6)}Q${pt(x + r * 0.7, y - h * 0.6)} ${pt(x - r * 0.1, y + h * 0.5)}L${pt(x + r * 1.4, y + h * 0.5)}L${pt(x + r * 1.4, y - h * 1.6)}Z`, SHADE],
    [`M${pt(x - r * 0.72, y - h * 0.7)}Q${pt(x - r * 0.4, y - h * 1.3)} ${pt(x + r * 0.1, y - h * 1.22)}Q${pt(x - r * 0.3, y - h * 1)} ${pt(x - r * 0.52, y - h * 0.5)}Z`, SHEEN]);
}
const spark = (x: number, y: number, r: number): string =>
  `M${pt(x, y - r)}Q${pt(x + r * 0.1, y - r * 0.1)} ${pt(x + r, y)}Q${pt(x + r * 0.1, y + r * 0.1)} ${pt(x, y + r)}Q${pt(x - r * 0.1, y + r * 0.1)} ${pt(x - r, y)}Q${pt(x - r * 0.1, y - r * 0.1)} ${pt(x, y - r)}Z`;

const DEPOSIT: Record<Resource, Ground> = {
  // 水冰：淡蓝冰簇，脚下一圈霜
  i: (b) => {
    b.under(oval(0, 8, 47, 14), b.tone(ICE, 0.1, 0.5));
    shard(b, -17, 0, 22, 42, -8, ICE, ICE_DEEP);
    shard(b, 19, 1, 21, 36, 8, ICE, ICE_DEEP);
    shard(b, 1, 5, 27, 64, 1, mix(ICE, WHITE, 0.35), ICE_DEEP);
    shard(b, -29, 11, 17, 20, -6, mix(ICE, WHITE, 0.3), ICE_DEEP);
    shard(b, 24, 13, 18, 22, 5, mix(ICE, WHITE, 0.3), ICE_DEEP);
  },
  // 晶苔：紫黑的晶状地衣，一丛丛莲座，尖端微亮
  l: (b, night) => {
    b.under(oval(0, 9, 46, 13), css([30, 18, 44], 0.45));
    for (const [cx, cy, r] of [[-20, 2, 27], [21, 1, 25], [2, 13, 29]] as const) {
      const tips: [number, number][] = [];
      for (const a of [168, 12, 138, 42, 90]) {
        const q = (a * Math.PI) / 180, L = r * (a === 90 ? 1.15 : a > 100 || a < 60 ? 0.92 : 1.05);
        const tx = cx + Math.cos(q) * L, ty = cy - Math.sin(q) * L * 0.95, nx = Math.sin(q) * r * 0.3, ny = Math.cos(q) * r * 0.3;
        const mx = (cx + tx) / 2, my = (cy + ty) / 2;
        b.solid(`M${pt(cx, cy + 4)}Q${pt(mx - nx, my - ny)} ${pt(tx, ty)}Q${pt(mx + nx, my + ny)} ${pt(cx, cy + 4)}Z`, b.tone(MOSS, 0.2), [`M${pt(cx, cy + 4)}Q${pt(mx - nx * 1.4, my - ny * 1.4)} ${pt(tx, ty)}L${pt(mx, my)}Z`, b.tone(MOSS_LIT, 0.3)]);
        tips.push([tx, ty]);
      }
      for (const [tx, ty] of tips) b.mark(disc(tx, ty + 2, 2.8), b.tone([222, 172, 255], 0.9));
      if (night > 0.05) b.mark(disc(cx, cy - r * 0.6, r * 0.75), css([190, 120, 255], 0.16 * night));
    }
  },
  // 气囊果：半透明的鼓囊，看得见里面的籽
  a: (b, night) => {
    b.under(oval(2, 12, 44, 11), 'rgba(8,10,18,0.32)');
    b.limb('M-30 14Q-14 20 2 14Q18 8 34 14', 3.6, b.tone([112, 134, 74]));
    for (const [x, y, r] of [[-20, -5, 18], [19, -11, 23], [0, 7, 13]] as const) {
      if (night > 0.05) b.mark(disc(x, y, r * 1.35), css([226, 240, 140], 0.13 * night));
      b.solid(`M${pt(x, y + r * 1.12)}C${pt(x - r * 0.7, y + r * 1.05)} ${pt(x - r * 1.08, y + r * 0.5)} ${pt(x - r, y - r * 0.1)}C${pt(x - r * 0.9, y - r * 1.32)} ${pt(x + r * 0.9, y - r * 1.32)} ${pt(x + r, y - r * 0.1)}C${pt(x + r * 1.08, y + r * 0.5)} ${pt(x + r * 0.7, y + r * 1.05)} ${pt(x, y + r * 1.12)}Z`,
        b.tone(GOURD, 0.45, 0.82),
        [`M${pt(x + r * 0.1, y - r * 1.2)}Q${pt(x + r * 0.9, y)} ${pt(x - r * 0.4, y + r * 1.2)}L${pt(x + r * 1.3, y + r * 1.2)}L${pt(x + r * 1.3, y - r * 1.2)}Z`, 'rgba(60,100,40,0.24)'],
        [oval(x, y + r * 0.32, r * 0.34, r * 0.42), b.tone([120, 150, 62], 0.4, 0.7)],
        [`M${pt(x - r * 0.72, y - r * 0.1)}Q${pt(x - r * 0.62, y - r * 0.8)} ${pt(x - r * 0.05, y - r * 0.86)}Q${pt(x - r * 0.42, y - r * 0.56)} ${pt(x - r * 0.48, y - r * 0.06)}Z`, css(WHITE, 0.78)]);
      if (b.lod >= 1) b.line(`M${pt(x, y - r * 0.98)}Q${pt(x + r * 0.5, y)} ${pt(x, y + r * 1.05)}`, 0.8, b.tone([128, 150, 70], 0.3, 0.7));
    }
  },
  // 地热裂隙：暗红裂缝，几根管虫，往上冒的微光
  v: (b, night) => {
    const heat = 0.75 + 0.25 * night;
    b.under(oval(0, 6, 50, 17), css([255, 92, 48], 0.16 + 0.2 * night));
    b.solid('M-46 7L-31 -5L-15 -2L-3 -14L12 -5L27 -10L46 3L31 11L16 7L3 18L-12 9L-29 13Z', b.tone([58, 30, 32], 0.4),
      ['M-36 6L-28 0L-14 3L-3 -7L11 0L26 -4L37 3L28 6L14 3L2 11L-13 5L-27 8Z', css([226, 66, 40], heat)],
      ['M-22 4L-13 4.500L-2 -1L10 2.500L22 0L13 2.800L1 6L-13 4.800Z', css([255, 190, 104], heat)]);
    for (const [x, y, h, q] of [[-26, -3, 20, -4], [-14, -8, 27, 2], [25, -8, 23, 5]] as const) {
      b.limb(`M${x} ${y}Q${x - q} ${y - h * 0.5} ${x + q} ${y - h}`, 6.4, b.tone([232, 220, 204], 0.2));
      b.solid(`M${x + q - 5} ${y - h + 1}C${x + q - 9} ${y - h - 9} ${x + q - 3} ${y - h - 13} ${x + q} ${y - h - 11}C${x + q + 3} ${y - h - 13} ${x + q + 9} ${y - h - 9} ${x + q + 5} ${y - h + 1}Z`, b.tone([214, 62, 58], 0.45));
    }
    b.line('M3 -20C-4 -28 10 -34 3 -44M14 -16C8 -23 20 -28 14 -36', 3.4, css([255, 206, 170], 0.32 + 0.16 * night));
  },
  // 熔岩管：塌出来的黑洞口
  t: (b) => {
    b.solid('M-46 3C-45 -14 -20 -21 4 -20C30 -19 47 -11 46 4C45 18 20 24 -4 23C-28 22 -47 16 -46 3Z', b.tone(mix(ROCK, WHITE, 0.42)), ['M8 -30L60 -30L60 30L-10 30C22 20 26 -6 8 -30Z', SHADE]);
    b.solid('M-36 4C-36 -9 -14 -14 4 -13.500C24 -13 37 -7 36 5C35 14 16 18 -3 17.500C-22 17 -36 13 -36 4Z', css([13, 14, 20]),
      ['M-40 -20L40 -20L38 8C22 -4 -20 -5 -38 8Z', b.tone(mix(ROCK, INK, 0.38))], ['M-40 -20L-4 -20C-16 -14 -24 -6 -26 8L-44 12Z', SHADE]);
    boulder(b, -33, 17, 9, ROCK);
    boulder(b, 30, 19, 11, ROCK);
    boulder(b, 41, 10, 6, ROCK);
  },
  // 陨铁：砸进月壤的亮灰金属块，满是指印状凹坑
  f: (b, night) => {
    b.under(oval(2, 9, 48, 15), 'rgba(8,10,18,0.34)');
    b.solid('M-39 7L-36 -9L-25 -17L-20 -32L-1 -40L17 -35L24 -22L37 -13L38 6L22 15L-18 16Z', b.tone([166, 177, 190], 0.12),
      ['M17 -40L4 -24L14 -8L6 20L50 20L50 -40Z', b.tone([104, 114, 130])], ['M24 -22L14 -8L6 20L50 20L50 -14Z', b.tone([78, 88, 104])],
      ['M-20 -32L-1 -40L17 -36L4 -24L-14 -20Z', css([240, 246, 252], 0.92 - 0.4 * night)], ['M-25 -17L-14 -20L-22 -2L-39 7L-40 -10Z', css(WHITE, 0.4 - 0.2 * night)]);
    b.mark(oval(-6, -10, 6.5, 5) + oval(-20, 5, 5.500, 4) + oval(-2, 6, 5, 3.800), css([72, 82, 98], 0.6));
    b.mark(oval(26, -7, 4.500, 5) + oval(19, 6, 4, 3), css([40, 48, 62], 0.7));
    boulder(b, 37, 17, 8, [170, 180, 192]);
    b.mark(spark(-12, -31, 12), css(WHITE, 0.95 - 0.5 * night));
  },
  // 冲击玻璃：橙与绿的玻璃珠和碎片
  g: (b, night) => {
    b.under(oval(0, 12, 46, 11), 'rgba(8,10,18,0.32)');
    const bead = (x: number, y: number, r: number, c: RGB): void => b.solid(disc(x, y, r), b.tone(c, 0.3),
      [`M${pt(x - r, y + r * 0.1)}Q${pt(x, y + r * 0.9)} ${pt(x + r, y + r * 0.1)}L${pt(x + r, y + r)}L${pt(x - r, y + r)}Z`, b.tone(mix(c, INK, 0.38), 0.3)],
      [oval(x + r * 0.28, y + r * 0.56, r * 0.34, r * 0.2), b.tone(mix(c, WHITE, 0.6), 0.4)],
      [oval(x - r * 0.34, y - r * 0.42, r * 0.32, r * 0.25), css(WHITE, 0.95 - 0.35 * night)]);
    const orange: RGB = [255, 134, 38], green: RGB = [70, 200, 118];
    b.solid('M10 -6L18 -44L31 -20L33 4L19 8Z', b.tone(green, 0.3), ['M18 -44L22 -18L19 8L40 8L40 -44Z', b.tone(mix(green, INK, 0.4), 0.3)], ['M14 -10L18 -34L19.500 -16L17 0Z', css(WHITE, 0.6 - 0.3 * night)]);
    b.solid('M-34 -2L-29 -31L-17 -14L-17 6Z', b.tone(mix(orange, WHITE, 0.2), 0.3), ['M-29 -31L-25 -10L-24 8L-10 8L-10 -31Z', b.tone(mix(orange, INK, 0.34), 0.3)]);
    bead(-5, -4, 17, orange);
    bead(-26, 11, 10, green);
    bead(16, 12, 11.5, orange);
    bead(34, 13, 7.5, green);
  },
  // 钛铁矿：蓝黑的板状晶体，棱边泛蓝
  T: (b, night) => {
    b.under(oval(2, 10, 47, 13), 'rgba(8,10,18,0.36)');
    const plate = (x: number, y: number, W: number, h: number, q: number): void => {
      const d = W * 0.34;
      b.solid(`M${pt(x - W / 2, y)}L${pt(x - W / 2 + q, y - h)}L${pt(x - W / 2 + q + d, y - h - d * 0.55)}L${pt(x + W / 2 + q + d * 0.5, y - h - d * 0.3)}L${pt(x + W / 2 + d * 0.5, y - d * 0.3)}L${pt(x + W / 2 - d * 0.4, y + d * 0.3)}Z`, b.tone(ILMENITE, 0.2),
        [`M${pt(x - W / 2 + q - 2, y - h)}L${pt(x - W / 2 + q + d, y - h - d)}L${pt(x + W + q, y - h - d)}L${pt(x + W / 2 + q + d * 0.5, y - h - d * 0.3)}L${pt(x + W / 2 + q - d * 0.4, y - h + d * 0.3)}Z`, b.tone([124, 164, 232], 0.25)],
        [`M${pt(x + W / 2 + q - d * 0.4, y - h + d * 0.3)}L${pt(x + W + q, y - h - d)}L${pt(x + W, y + d)}L${pt(x + W / 2 - d * 0.4, y + d * 0.3)}Z`, b.tone([22, 30, 54], 0.2)],
        [`M${pt(x - W * 0.36, y - h * 0.06)}L${pt(x - W * 0.36 + q * 0.9, y - h * 0.86)}L${pt(x - W * 0.2 + q * 0.9, y - h * 0.82)}L${pt(x - W * 0.2, y - h * 0.02)}Z`, b.tone([86, 122, 196], 0.25)]);
    };
    plate(-22, 1, 25, 30, -6);
    plate(20, 0, 24, 36, 7);
    plate(-1, 7, 28, 44, 1);
    plate(25, 13, 19, 14, 3);
    b.mark(spark(-7, -41, 9), css([214, 230, 255], 0.95 - 0.4 * night));
  },
  // 克里普岩：暖棕色的石头，钍让它带着荧光点
  K: (b, night) => {
    b.under(oval(0, 9, 48, 13), 'rgba(8,10,18,0.34)');
    boulder(b, -20, 5, 21, KREEP);
    boulder(b, 22, 4, 20, mix(KREEP, INK, 0.12));
    boulder(b, 1, 13, 24, mix(KREEP, WHITE, 0.08), 0.95);
    const c: RGB = [206, 255, 120];
    for (const [x, y, r] of [[-8, -8, 3.6], [8, -1, 4.2], [-3, 8, 3], [-27, -8, 3.2], [25, -11, 3.6], [32, 1, 2.6], [16, 10, 2.6]] as const) {
      b.mark(disc(x, y, r * 2.2), css(c, 0.16 + 0.24 * night));
      b.mark(disc(x, y, r), css(mix([232, 250, 150], c, night)));
    }
  },
};

/** 还不认识的东西：地上一圈淡淡的虚线和一个问号 */
function unknownMark(b: Board, night: number): void {
  const a = 0.62 - 0.12 * night, dark = `rgba(14,16,24,${f2(0.5 - 0.2 * night)})`, pale = `rgba(244,242,234,${f2(a)})`;
  let ring = '';
  for (let i = 0; i < 10; i++) {
    const p = (i / 10) * Math.PI * 2, q = p + 0.36;
    ring += `M${pt(Math.cos(p) * 40, 2 + Math.sin(p) * 15)}A40 15 0 0 1 ${pt(Math.cos(q) * 40, 2 + Math.sin(q) * 15)}`;
  }
  b.line(ring, 3.4, `rgba(244,242,234,${f2(a * 0.6)})`);
  const hook = 'M-11 -31C-11 -46 12 -46 12 -31C12 -21 0 -21 0 -10';
  b.line(hook, 12, dark);
  b.mark(disc(0, 2, 6), dark);
  b.line(hook, 6.4, pale);
  b.mark(disc(0, 2, 3.8), pale);
}

/** (x, y) 为图标落地处的中心，size 为图标自身宽度（像素），约取六边形宽度的三分之一 */
export function drawResource(ctx: Canvas2D, x: number, y: number, size: number, res: Resource, known: boolean, night: number): void {
  const b = new Board(ctx, size, night);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 100, size / 100);
  if (known) DEPOSIT[res](b, clamp01(night));
  else unknownMark(b, clamp01(night));
  b.flush(RESOURCE_BOX);
  ctx.restore();
}

// ───────────────────────── 部族首领 ─────────────────────────

const GOLD: RGB = [246, 206, 110];
const MOSS_SOFT: RGB = [96, 142, 92];

/** 半身像的本体：放大一号，居中，衣着由各部族自己盖上 */
const BUST = { x: 0, y: -38, s: 1.22 } as const;

/** 逐日部·追影：帆全张，护目镜推在额上，围巾还在跑步的风头里 */
const leaderTranq: Painter = (k) => {
  const { b, hue, t } = k;
  const me = (fn: () => void): void => b.group(BUST.x, BUST.y + wave(k, 2.2, 0.5), 0.03, BUST.s, BUST.s, fn);
  me(() => backSail({ ...k, sail: 1 }, { x: 0, y: 2, r: 49, from: 32, to: 160 }));
  // 飘起的围巾尾
  const f = Math.sin(t * 3.2) * 2;
  b.solid(`M-20 -16C-27 -${f1(24 - f)} -32 -${f1(17 + f)} -41.500 -${f1(29 - f)}L-37.500 -${f1(21 - f)}L-42 -${f1(15 - f)}C-34 -${f1(6 + f)} -28 -${f1(12 - f)} -17 -5Z`, b.tone(mix(hue, INK, 0.2)));
  me(() => {
    torso(k, { mood: 'bright', sash: false, plates: false });
    b.mark(oval(-13.5, 6.8, 3.4, 2) + oval(20, 6, 2.8, 1.9), css([240, 120, 70], 0.4));
    // 护目镜推在额上：静海东岸的橙色火山玻璃磨成，系带绕到脑后
    b.solid('M-31 -9C-24 -21 -9 -26.500 5.500 -26.500C18 -26.500 27.500 -21.500 32 -12L30.500 -7.500C25 -16.500 16.500 -21.300 5.500 -21.300C-7 -21.300 -20 -16 -27.500 -4.500Z', b.tone(SHELL_TOP));
    b.solid('M-27 -11C-26 -26 -11 -35.500 4 -35.500C20 -35.500 31 -27 31.500 -14C31.500 -10.500 28 -10 25.500 -12.500C20.500 -17 15 -19 10 -19.300C6.500 -19.600 6.500 -23.500 3.500 -23.500C0.500 -23.500 0.500 -19.300 -3 -18.800C-9.500 -18 -16 -14.500 -20.500 -9.500C-23 -7 -27 -7.500 -27 -11Z', b.tone([240, 132, 36]),
      ['M-30 -18C-18 -32 22 -34 34 -20L34 -40L-30 -40Z', b.tone([255, 190, 92])],
      ['M-15 -40L-6 -40L-15 -8L-22 -8ZM-2 -40L1 -40L-7 -8L-10 -8ZM19 -40L25 -40L20 -8L14.500 -8Z', css(WHITE, 0.5)]);
  });
  // 围巾与太阳扣
  b.solid('M-31 -15C-14 -6 16 -6 32 -16C38 -10 37 -2 34 4L-33 4C-37 -3 -36 -10 -31 -15Z', b.tone(hue), ['M-40 -3C-16 6 16 6 40 -4L40 10L-40 10Z', SHADE]);
  b.line('M-30 -6C-12 1.500 14 1.500 32 -7', b.inner, b.tone(mix(hue, INK, 0.5)));
  let rays = '';
  for (let i = 0; i < 8; i++) { const a = (i / 8) * Math.PI * 2 + t * 0.3; rays += `M${pt(1 + Math.cos(a) * 5.6, -5 + Math.sin(a) * 5.6)}L${pt(1 + Math.cos(a) * 8, -5 + Math.sin(a) * 8)}`; }
  b.limb(rays, 1.5, b.tone(GOLD));
  b.solid(disc(1, -5, 4.2), b.tone(GOLD));
};

/** 穴居部·深息：半睡半醒，头甲上长了苔，触角尖垂着一盏气囊果灯 */
const leaderProc: Painter = (k) => {
  const { b, hue, t } = k;
  const br = Math.sin(t * 0.9);
  const me = (fn: () => void): void => b.group(BUST.x + 2, BUST.y + 2 - br * 0.5, -0.05, 1.16 * (1 + br * 0.006), 1.16 * (1 + br * 0.012), fn);
  me(() => {
    b.group(8, -3, -0.1, 0.94, 0.98, () => backSail({ ...k, sail: 0.06 }));
    b.limb('M-3 -30Q-3 -39 -12 -41', 2.6, b.tone(SHELL_TOP));
    b.solid(disc(-12.500, -41, 3), b.tone(SHELL_LIP));
    torso(k, { mood: 'drowsy', sash: false, horns: false, plates: false });
    // 背脊与头顶的苔
    b.solid('M-23 -22C-29 -28 -22 -35 -16 -32C-15 -40 -3 -42 1 -36C6 -42 17 -39 17 -32C24 -33 28 -26 24 -21C17 -27 10 -28.500 4 -28.500C-7 -28.500 -16 -26 -23 -22Z', b.tone(MOSS_SOFT), ['M-30 -22C-16 -31 16 -33 30 -21L30 -10L-30 -10Z', SHADE]);
    b.mark(disc(-14, -30, 1.6) + disc(-4, -35, 1.8) + disc(8, -34, 1.6) + disc(17, -28, 1.5), b.tone([176, 214, 140]));
    b.line('M-16 -25Q-14 -21 -16 -17M-3 -29Q-1 -25 -3 -21M14 -28Q16 -24 14.500 -20', 1.6, b.tone(MOSS_SOFT));
  });
  // 坠弯的触角与灯
  const q = Math.sin(t * 1.1) * 1.4;
  const lx = 31 + q;
  b.limb(`M11 -75Q${pt(22, -96)} ${pt(31 + q * 0.4, -80)}`, 3, b.tone(SHELL_TOP));
  b.limb(`M${pt(31 + q * 0.4, -80)}L${pt(lx, -69)}`, 1.3, b.tone(ROPE));
  b.mark(disc(lx, -60, 11.6), css([236, 246, 150], 0.26 + 0.04 * br));
  b.solid(`M${pt(lx, -69.5)}C${pt(lx - 7.4, -68.5)} ${pt(lx - 8.4, -51)} ${pt(lx, -50.5)}C${pt(lx + 8.4, -51)} ${pt(lx + 7.4, -68.5)} ${pt(lx, -69.5)}Z`, css([240, 244, 150]), [oval(lx, -57.8, 3.8, 4.8), css([255, 255, 226])], [oval(lx - 3.2, -62.5, 1.6, 2.7), css(WHITE, 0.9)]);
  // 裹到下巴的厚毯
  b.solid('M-42.500 6C-43 -15 -32 -25 -17 -18C-5 -12.500 9 -12.500 20 -18C33 -25 42.500 -14 42.500 6Z', b.tone(mix(hue, INK, 0.12)), ['M-50 2C-20 -10 24 -10 50 2L50 10L-50 10Z', SHADE]);
  b.solid('M-39 -19C-36 -25 -26 -26 -17 -21C-5 -15.500 9 -15.500 20 -21C28 -26 37 -25 40 -19C39 -13 29 -14 21 -10.500C9 -5 -7 -5 -18 -10.500C-26 -14 -38 -13 -39 -19Z', b.tone(mix(hue, WHITE, 0.28)));
  b.line('M-32 -6L-28 1M-35 -1L-25 -4M30 -7L27 0M24 -4L33 -2', 1.4, b.tone(mix(hue, WHITE, 0.6)));
};

/** 守峰部·长明：冰晶冠、霜白的眉与毛领，手边立着一盏不灭的灯 */
const leaderSouth: Painter = (k) => {
  const { b, hue, t } = k;
  const me = (fn: () => void): void => b.group(BUST.x - 2, BUST.y + 2 + wave(k, 1.4, 0.4), 0, BUST.s, BUST.s, fn);
  me(() => backSail({ ...k, sail: 1 }, { x: 1, y: 2, r: 51, from: 34, to: 158 }));
  me(() => {
    b.limb('M-20 -20Q-27 -26 -28.500 -35M25 -20Q31 -25 32 -33', 2.6, b.tone(SHELL_TOP));
    b.solid(disc(-28.500, -36, 2.9) + disc(32, -34, 2.9), b.tone(SHELL_LIP));
    for (const [x, y, w, h, q] of [[-16, -27, 9, 13, -5], [18.500, -27.500, 9, 13, 5], [-7, -31.500, 10, 16.500, -2.500], [10.500, -31.500, 10, 16.500, 2.500], [2, -33, 11, 19, 0]] as const) shard(b, x, y, w, h, q, ICE, ICE_DEEP);
    torso(k, { mood: 'stern', sash: false, horns: false, plates: false });
    b.solid('M-22.500 -21C-14 -28 -5 -30.500 4 -30.500C13 -30.500 20 -28 26 -22L24.500 -18C18 -23.500 12 -25.500 4 -25.500C-5 -25.500 -13 -23 -20.500 -16.500Z', b.tone([226, 234, 242]), ['M4 -40L40 -40L40 0L4 0Z', SHADE]);
    b.solid(disc(3, -28, 2.8), css([150, 226, 255]));
    // 结霜的眉
    b.solid('M-15.500 -7.500C-13 -13 -5 -13.500 0.500 -8C-4 -9 -10 -8.500 -15.500 -7.500Z', css([248, 252, 255]));
    b.solid('M9.500 -8.500C13 -13.500 19 -13.500 23.500 -8C19 -9.500 14 -9.500 9.500 -8.500Z', css([248, 252, 255]));
  });
  // 提灯杖
  b.limb('M33 6L33 -66', 3, b.tone(WOOD));
  const on = 0.9 + 0.1 * Math.sin(t * 2.6);
  b.mark(disc(33, -75, 11.2), css([255, 236, 170], 0.34 * on));
  b.limb('M26.500 -75A6.500 6.500 0 1 1 39.500 -75A6.500 6.500 0 1 1 26.500 -75', 2, b.tone(BRASS));
  b.mark(spark(33, -75, 8.5), css([255, 252, 232]));
  b.mark(disc(33, -75, 3), css(WHITE));
  // 斗篷与霜毛领
  b.solid('M-42.500 6C-42.500 -9 -33 -17 -20 -17L22 -17C33 -17 42.500 -9 42.500 6Z', b.tone(hue), ['M-50 0C-20 -8 24 -8 50 0L50 10L-50 10Z', SHADE]);
  let puff = '';
  for (const [x, y, r] of [[-31, -14, 7], [-21, -10.500, 7.500], [-10, -8, 7.500], [1, -7, 7.500], [12, -8, 7.500], [22.500, -10.500, 7.500], [32, -14, 7]] as const) puff += disc(x, y, r);
  b.solid(puff, css([246, 249, 252]), ['M-44 -9C-20 1 22 1 44 -9L44 10L-44 10Z', 'rgba(60,100,150,0.2)']);
  b.line('M-26 -7Q-25 -11 -21 -12M-14.500 -4Q-14 -8.500 -10 -9.500M7 -4Q7.500 -8.500 11 -9.500M18 -7Q18.500 -11 22 -12', b.inner * 0.8, css([150, 176, 204]));
  // 从斗篷里伸出来握杖的手
  b.limb('M26 -3Q29 -16 34 -22', 9, b.tone(mix(hue, INK, 0.14)));
  b.solid('M27.500 -26C27 -31 39.500 -32 39.500 -26.500C40 -21 37 -18.500 33 -18.500C29 -18.500 27.800 -21.500 27.500 -26Z', b.tone(LIMB));
  b.line('M31.500 -26.500L39 -27.300M31.800 -23.300L38.800 -23.800', b.inner * 0.9, b.ink);
};

/** 望星部·朔望：一只眼睛藏在放大镜后，帆上缀着星图，胸前一串从朔到望的月相 */
const leaderFar: Painter = (k) => {
  const { b, hue, t } = k;
  const me = (fn: () => void): void => b.group(BUST.x - 1, BUST.y + 1 + wave(k, 1.2, 0.5), -0.03, BUST.s, BUST.s, fn);
  me(() => {
    backSail({ ...k, sail: 1 }, { x: 0, y: 2, r: 49, from: 32, to: 160 });
    // 帆上的星图：连线恰好穿过两根触角尖上的金星
    const stars = [[-31.5, -17, 1.4], [-28, -28, 1.7], [4, -43, 1.8], [30.5, -29, 1.7], [33, -18, 1.3]] as const;
    b.line('M-31.500 -17L-28 -28L-14 -41L4 -43L22 -41L30.500 -29L33 -18', 0.6, css(WHITE, 0.5));
    stars.forEach(([x, y, r], i) => b.mark(spark(x, y, r * (2 + 0.5 * Math.sin(t * 2 + i * 1.7))), css([255, 250, 224])));
    for (const [x0, cx, x1, y1] of [[-3, -5, -14, -41], [9, 12, 22, -41]] as const) {
      b.limb(`M${x0} -30Q${cx} -39 ${x1} ${y1}`, 2.4, b.tone(SHELL_TOP));
      b.solid(spark(x1, y1, 5.6), css(GOLD));
    }
    torso(k, { mood: 'lens', sash: false, horns: false, plates: false });
    // 额环与放大镜
    b.solid('M-27.500 -13C-19 -23.500 -8 -27.500 4.500 -27.500C16 -27.500 25 -23.500 31 -13.500L29.500 -10.500C23.500 -19.500 15.500 -23.500 5 -23.500C-7 -23.500 -17.500 -19.500 -25.500 -9.500Z', b.tone(BRASS));
    b.solid(disc(5, -25.500, 3.2), css([214, 190, 255]));
    b.limb('M24 -18L22 -9', 1.8, b.tone(BRASS));
    b.limb('M3.600 -1.800A11 11 0 1 1 25.600 -1.800A11 11 0 1 1 3.600 -1.800', 2.2, b.tone(BRASS));
    b.mark('M7.200 -4.500C8 -9 11.500 -11 15 -10.800C11.500 -9.500 9.500 -7.500 8.800 -3.800Z', css(WHITE, 0.75));
  });
  // 星斗披风
  b.solid('M-42.500 6C-42.500 -12 -33 -22 -21 -18C-6 -9 10 -9 24 -18C34 -22 42.500 -12 42.500 6Z', b.tone(mix(hue, INK, 0.34)), ['M-50 3C-20 -7 24 -7 50 3L50 10L-50 10Z', SHADE]);
  b.line('M-37 -14C-28 -17 -24 -14 -19 -11C-5 -3 9 -3 22 -11C27 -14 31 -17 38 -14', 1.8, b.tone(mix(hue, WHITE, 0.4)));
  for (const [x, y, r] of [[-35, -6, 2.4], [-28, 0, 1.5], [35, -6, 2.4], [29, 0, 1.6]] as const) b.mark(spark(x, y, r), css([255, 246, 210]));
  // 从朔到望的月相项链
  [[-16.5, -8.8, 0], [-8, -5.7, 0.28], [1, -4.6, 0.5], [10, -5.7, 0.74], [18.5, -8.8, 1]].forEach(([x, y, p]) => {
    const r = 4, lit = css([255, 248, 224]), e = (p! * 2 - 1) * r;
    b.solid(disc(x!, y!, r), css([44, 40, 62]), ...(p! > 0 ? [[p === 1 ? disc(x!, y!, r + 1) : `M${pt(x!, y! - r)}A${r} ${r} 0 0 1 ${pt(x!, y! + r)}A${f1(Math.max(0.1, Math.abs(e)))} ${r} 0 0 ${e > 0 ? 1 : 0} ${pt(x!, y! - r)}Z`, lit] as const] : []));
  });
};

const LEADER: Record<TribeId, Painter> = { tranq: leaderTranq, proc: leaderProc, south: leaderSouth, far: leaderFar };
/** 错开的相位：四张像并排时不要一齐眨眼 */
const BEAT: Record<TribeId, number> = { tranq: 0.1, proc: 0.34, south: 0.58, far: 0.82 };

/** 部族首领半身像。(x, y) 为底边中心，size 为像高（像素），宽 0.9 倍以内 */
export function drawPortrait(ctx: Canvas2D, x: number, y: number, size: number, tribe: TribeId, color: string, t: number): void {
  const b = new Board(ctx, size, 0);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - size, y - size * 1.3, size * 2, size * 1.3);
  ctx.clip();
  ctx.translate(x, y);
  ctx.scale(size / 100, size / 100);
  LEADER[tribe]({ b, hue: rgb(color), sail: 1, t, frozen: false, phase: BEAT[tribe], lee: tribe === 'south' ? -1 : 1, low: 0 });
  b.flush(PORTRAIT_BOX);
  ctx.restore();
}
