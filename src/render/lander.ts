/**
 * 1969 年的来客。登月舱自东向西飞来，越飞越低，立直，落地。
 *
 * 几处照着真实情形画：
 * - 当时静海的太阳只比东边地平线高十来度，所以影子又长又斜，远远落在西边，随着高度下降一路迎过来，触地那一刻才接上脚；
 * - 真空里没有滚滚烟尘，月尘贴着地面笔直地向外飞，发动机一停就立刻散尽；
 * - 喷流在真空里几乎看不见，只在喷口下面留一点光。
 */
type G = CanvasRenderingContext2D;

/** 整段动画的毫秒数，与落地发生在其中的哪个时刻 */
export const LANDING_MS = 5200;
export const TOUCH = 0.72;
const INK = '#14161c';
const FOIL = '#dcb465';
const STRUT = '#cdb988';
const HULL = '#bcc2ca';
const IRON = '#6f7a89';

/** 局部单位：高 100，原点在脚垫中心。[路径, 颜色, 线宽]，有线宽的是杆件 */
const PARTS: readonly (readonly [d: string, fill: string, w?: number])[] = [
  ['M-27 -42L-59 -5M27 -42L59 -5', STRUT, 3.4],
  ['M-25 -26L-46 -19M25 -26L46 -19', STRUT, 2.4],
  ['M-71 -5H-48L-52 0H-67ZM48 -5H71L67 0H52Z', FOIL],
  ['M-6 -25H6L12 -9H-12Z', IRON],
  ['M-31 -47H31L36 -41V-29L31 -23H-31L-36 -29V-41Z', FOIL],
  ['M-39 -77H-27V-64H-39ZM27 -77H39V-64H27Z', IRON],
  ['M-19 -47L-29 -57V-79L-17 -93H17L29 -79V-57L19 -47Z', HULL],
  ['M-9 -93H9L7 -100H-7Z', IRON],
  ['M22 -88L33 -99', STRUT, 2.4],
  ['M25 -105C31 -113 44 -106 43 -94C36 -92 28 -97 25 -105Z', '#eef0f3'],
];
/** 不带外轮廓的细部 */
const MARKS: readonly (readonly [d: string, fill: string])[] = [
  ['M-31 -47H-6V-23H-31L-36 -29V-41Z', 'rgba(14,17,30,.24)'],
  ['M-19 -47L-29 -57V-79L-17 -93H-6V-47Z', 'rgba(14,17,30,.22)'],
  ['M-20 -83L-6 -79L-16 -69ZM20 -83L6 -79L16 -69Z', INK],
  ['M-7 -63H7V-49H-7Z', IRON],
];

const ease = (v: number): number => {
  const x = Math.max(0, Math.min(1, v));
  return x * x * (3 - 2 * x);
};

function lander(g: G, x: number, y: number, size: number, tilt: number): void {
  const u = size / 100;
  g.save();
  g.translate(x, y);
  g.scale(u, u);
  // 绕机身中部倾斜
  g.translate(0, -48);
  g.rotate(tilt);
  g.translate(0, 48);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  const o = 3.4;
  g.strokeStyle = INK;
  for (const [d, , w] of PARTS) {
    g.lineWidth = (w ?? 0) + o * 2;
    g.stroke(new Path2D(d));
  }
  for (const [d, fill, w] of PARTS) {
    const p = new Path2D(d);
    if (w) {
      g.lineWidth = w;
      g.strokeStyle = fill;
      g.stroke(p);
    } else {
      g.fillStyle = fill;
      g.fill(p);
      g.lineWidth = 1.6;
      g.strokeStyle = INK;
      g.stroke(p);
    }
  }
  for (const [d, fill] of MARKS) {
    g.fillStyle = fill;
    g.fill(new Path2D(d));
  }
  g.restore();
}

/**
 * 画出整段降落中的一帧。(x, y) 是落点的屏幕坐标，S 是每世界单位的像素数，k 为进度 0..1。
 * still 为减少动态效果时使用：直接画落稳后的样子。
 */
export function drawLanding(g: G, x: number, y: number, S: number, k: number, still: boolean): void {
  const size = S * 1.7;
  const q = still ? 1 : Math.min(1, k / TOUCH);
  const rest = 1 - q;
  const high = rest * rest * S * 6.4;
  const east = rest ** 1.7 * S * 6.2;
  const tilt = ease(rest * 1.3) * 0.62;
  g.save();
  g.globalAlpha = still ? 1 : Math.min(1, k * 9);

  // 影子：太阳低悬在东边，离地越高，影子就越往西
  const near = Math.max(0.25, 1 - rest * 1.4);
  const sx = x + east - high * 1.5;
  g.fillStyle = `rgba(8,9,13,${(0.5 * near).toFixed(3)})`;
  g.beginPath();
  g.moveTo(sx + size * 0.5, y + size * 0.05);
  g.lineTo(sx - size * 1.9, y + size * 0.13);
  g.lineTo(sx - size * 1.95, y - size * 0.02);
  g.lineTo(sx + size * 0.4, y - size * 0.07);
  g.closePath();
  g.fill();

  const burning = !still && q < 1;
  if (burning && high < S * 1.5) {
    // 月尘贴地四散：没有空气托着，只有笔直的细线
    const v = 1 - high / (S * 1.5);
    g.strokeStyle = 'rgba(236,230,214,.7)';
    g.lineWidth = Math.max(1, S * 0.03);
    g.beginPath();
    for (let i = 0; i < 26; i++) {
      const a = (i / 26) * Math.PI * 2 + (i % 3) * 0.07;
      const run = (k * 46 + i * 0.618) % 1;
      const r0 = S * (0.35 + run * 2.1) * (0.5 + v * 0.5);
      const r1 = r0 + S * (0.2 + 0.5 * v);
      g.moveTo(x + east + Math.cos(a) * r0, y + Math.sin(a) * r0 * 0.34);
      g.lineTo(x + east + Math.cos(a) * r1, y + Math.sin(a) * r1 * 0.34);
    }
    g.globalAlpha *= v;
    g.stroke();
    g.globalAlpha = Math.min(1, k * 9);
  }
  if (burning) {
    // 喷口下的一点光，随倾角偏向西侧
    const bx = x + east - Math.sin(tilt) * size * 0.4;
    const by = y - high - size * 0.48 + Math.cos(tilt) * size * 0.42;
    const r = size * (0.34 + 0.03 * Math.sin(k * 240));
    const glow = g.createRadialGradient(bx, by, 0, bx, by, r);
    glow.addColorStop(0, 'rgba(255,246,220,.95)');
    glow.addColorStop(0.35, 'rgba(255,214,150,.45)');
    glow.addColorStop(1, 'rgba(255,190,120,0)');
    g.fillStyle = glow;
    g.fillRect(bx - r, by - r, r * 2, r * 2);
  }
  // 触地时腿上的缓冲柱压缩一下
  const dip = q < 1 || still ? 0 : Math.sin(Math.min(1, (k - TOUCH) / 0.05) * Math.PI) * size * 0.035;
  lander(g, x + east, y - high + dip, size, tilt);

  const told = still ? 1 : ease((k - TOUCH - 0.05) / 0.06);
  if (told > 0) {
    g.globalAlpha = told;
    const text = '1969 年 7 月 20 日，静海';
    g.font = '600 15px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    const w = g.measureText(text).width + 28;
    const ty = y + size * 0.36;
    g.fillStyle = 'rgba(14,16,21,.9)';
    g.beginPath();
    g.roundRect(x - w / 2, ty - 15, w, 30, 15);
    g.fill();
    g.fillStyle = '#f7f2e4';
    g.fillText(text, x, ty + 0.5);
  }
  g.restore();
}
