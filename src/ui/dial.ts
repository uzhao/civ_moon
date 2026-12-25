/**
 * 晷盘：从北极上空俯视月球。
 * 半明半暗的环是昼夜，绕着走的是太阳，正下方永远不动的是蓝星，
 * 最外圈是光网覆盖的经度，自己架的用本族色，借盟友的用淡色——它合拢的那一刻就是"日不落"。
 */
import { W, lonOf } from '../geo.ts';
import type { GameState } from '../types.ts';
import { cityById, hourOf, isEclipse, isLit, ringStatus, subLon } from '../engine/index.ts';
import { civColor } from '../render/overlay.ts';

export interface DialInk {
  panel: string;
  ink: string;
  dim: string;
  line: string;
  accent: string;
}

export function drawDial(g: CanvasRenderingContext2D, size: number, s: GameState, eye: number, turn: number, k: DialInk): void {
  const c = size / 2;
  const R = size * 0.355;
  const r = R * 0.64;
  const rad = Math.PI / 180;
  const at = (lon: number, q: number): [number, number] => [c + q * Math.sin(lon * rad), c + q * Math.cos(lon * rad)];
  const sub = subLon(turn);
  g.clearRect(0, 0, size, size);
  g.lineCap = 'butt';

  // 昼夜环
  g.lineWidth = R - r;
  const mid = (R + r) / 2;
  g.strokeStyle = '#262b36';
  g.beginPath();
  g.arc(c, c, mid, 0, 7);
  g.stroke();
  const ecl = isEclipse(Math.round(turn)) && Math.abs(turn - Math.round(turn)) < 0.3;
  g.strokeStyle = ecl ? '#b5533a' : '#f0e3bd';
  g.beginPath();
  g.arc(c, c, mid, -sub * rad, (180 - sub) * rad);
  g.stroke();
  g.lineWidth = 1;
  g.strokeStyle = k.ink;
  g.globalAlpha = 0.35;
  for (const q of [r, R]) {
    g.beginPath();
    g.arc(c, c, q, 0, 7);
    g.stroke();
  }
  g.globalAlpha = 1;

  // 光环进度：48 段经度
  if (eye >= 0) {
    const ring = ringStatus(s, eye);
    const any = ring.coverage > 1.5 / W;
    const col = civColor(s, eye);
    for (let i = 0; i < W; i++) {
      const lon = (i / W) * 360 - 180;
      const own = ring.cols[i] === 1;
      const on = ring.cols[i]! > 0 && any;
      const a0 = (90 - lon - 360 / W) * rad;
      g.lineWidth = on ? size * 0.036 : 1.5;
      g.strokeStyle = on ? col : k.dim;
      g.globalAlpha = own ? 1 : 0.4;
      g.beginPath();
      g.arc(c, c, R + size * 0.045, a0 + 0.018, a0 + (360 / W) * rad - 0.018);
      g.stroke();
    }
    g.globalAlpha = 1;
  }

  // 城市
  const me = eye >= 0 ? s.civs[eye]! : null;
  for (const city of [...s.cities].sort((a, b) => Number(a.civ === eye) - Number(b.civ === eye))) {
    if (me && city.civ !== eye && !((me.explored[city.tile >> 5]! >>> (city.tile & 31)) & 1)) continue;
    const [x, y] = at(lonOf(city.tile), mid);
    const q = (city.civ === eye ? 0.034 : 0.022) * size;
    g.beginPath();
    g.arc(x, y, q, 0, 7);
    g.fillStyle = city.awake || isLit(s, city.tile) ? civColor(s, city.civ) : '#59616f';
    g.fill();
    g.lineWidth = city.civ === eye ? 1.6 : 1;
    g.strokeStyle = city.civ === eye ? '#fff' : 'rgba(255,255,255,.55)';
    g.stroke();
  }

  // 蓝星
  const [ex, ey] = at(0, R + size * 0.105);
  g.fillStyle = '#3f86d8';
  g.beginPath();
  g.arc(ex, ey, size * 0.026, 0, 7);
  g.fill();

  // 太阳
  const [sx, sy] = at(sub, R + size * 0.105);
  g.strokeStyle = ecl ? '#d0583a' : '#e39a16';
  g.fillStyle = g.strokeStyle;
  g.lineWidth = 1.6;
  g.beginPath();
  g.arc(sx, sy, size * 0.027, 0, 7);
  g.fill();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    g.beginPath();
    g.moveTo(sx + Math.cos(a) * size * 0.037, sy + Math.sin(a) * size * 0.037);
    g.lineTo(sx + Math.cos(a) * size * 0.05, sy + Math.sin(a) * size * 0.05);
    g.stroke();
  }

  // 月时
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillStyle = k.ink;
  g.font = `400 ${size * 0.235}px "Chakra Petch","ZCOOL QingKe HuangYou","Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
  g.fillText(String(hourOf(Math.round(turn))), c, c - size * 0.022);
  g.font = `500 ${size * 0.085}px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif`;
  g.fillStyle = k.dim;
  g.fillText('月时', c, c + size * 0.125);
}

export { cityById };
