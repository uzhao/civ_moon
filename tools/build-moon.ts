/**
 * 真实月球数据管线：把实测数据变成 (1) 游戏格子数据 (2) 渲染贴图。
 *
 *   node tools/build-moon.ts     （即 pnpm data，约半分钟）
 *
 * 输入：data/raw/（缺失时自动从官方地址下载）与 data/sites.json（真实地点清单）。
 * 输出：src/data/moon.json 与 src/assets/ 下的五张贴图。
 * 全程固定随机种子，同样的输入必得同样的输出。
 *
 * ───────── 贴图解码（着色器必读） ─────────
 * 五张贴图都铺在"世界坐标"上：u = x / WORLD_W（东西循环），v = y / WORLD_H（北在上）。
 * 高度以世界单位计（1 单位 = relief.kmPerUnit ≈ 131.3 km，即赤道上的东西向长度），
 * 坡度与地平线都是"地图空间"里的无量纲正切，不含任何垂直夸张。设 t 为采样值（0..1）：
 *
 *   坡度    s = (t * 255 - 128) / 127;   slope = s * abs(s) * relief.slopeMax;
 *           slopeX = dz/dx（向东升高为正）；slopeY = dz/dy（y 轴朝南，向南升高为正）
 *   地平线  horizon = t * t * relief.horizonMax;
 *           horizonE = 向东看的遮挡仰角正切（上午太阳在东，用它）；horizonW = 向西看（下午用它）
 *
 * 垂直夸张系数 k 由着色器决定：法线 normalize(vec3(-k*slopeX, -k*slopeY, 1))（x 东、y 南、z 上）；
 * 受光当且仅当 tan(太阳高度) > k * horizon。可直接调用 src/data/moon.ts 里的 decodeSlope / decodeHorizon。
 */
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import sharp from 'sharp';
import {
  H, N, NEIGHBORS, W, WORLD_H, WORLD_W, cx, cy, dist, idx, latOf, latOfY, lonOf, lonOfX, rowOf, tileAt,
  tileAtLatLon, within, wrap180, yOfLat,
} from '../src/geo.ts';
import { RULES } from '../src/content.ts';
import type { Landmark, MoonData, ResourceSite } from '../src/data/moon.ts';
import type { Resource, Terrain, TribeId } from '../src/types.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const RAW = path.join(ROOT, 'data/raw');
const OUT_JSON = path.join(ROOT, 'src/data/moon.json');
const OUT_ASSETS = path.join(ROOT, 'src/assets');

// ═════════════════════════ 小工具 ═════════════════════════

const RAD = Math.PI / 180;
const MOON_KM = 1737.4;
/** 1 世界单位对应的公里数（赤道东西向） */
const KM_PER_UNIT = (2 * Math.PI * MOON_KM) / WORLD_W;

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstep = (a: number, b: number, v: number): number => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const sum = (a: Iterable<number>): number => {
  let s = 0;
  for (const v of a) s += v;
  return s;
};
const mean = (a: readonly number[]): number => sum(a) / a.length;
const quantile = (a: readonly number[], p: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
};
/** 标准化：减中位数、除以四分位距折算的标准差，抗离群值。 */
function robustZ(a: readonly number[], among: readonly number[]): number[] {
  const m = quantile(among, 0.5);
  const s = (quantile(among, 0.75) - quantile(among, 0.25)) / 1.349;
  return a.map((v) => (v - m) / s);
}

/** 每个阶段各用一条按名字派生的随机流（mulberry32），改动一处不会牵动别处。 */
function stream(name: string): () => number {
  let s = 0x811c9dc5;
  for (const ch of `civ-moon/${name}`) s = Math.imul(s ^ ch.charCodeAt(0), 0x01000193);
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 两点间的球面角距（度） */
function arc(la1: number, lo1: number, la2: number, lo2: number): number {
  const c = Math.sin(la1 * RAD) * Math.sin(la2 * RAD) + Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.cos((lo1 - lo2) * RAD);
  return Math.acos(clamp(c, -1, 1)) / RAD;
}

/**
 * 从 at 一圈圈往外找第一个合格的格子；同一圈里取离真实坐标最近的。找不到返回 -1。
 */
function nearest(at: number, lat: number, lon: number, ok: (t: number) => boolean, max = 5): number {
  for (let d = 0; d <= max; d++) {
    let best = -1;
    let bestArc = Infinity;
    for (const t of within(at, d)) {
      if (dist(at, t) !== d || !ok(t)) continue;
      const a = arc(lat, lon, latOf(t), lonOf(t));
      if (a < bestArc) [best, bestArc] = [t, a];
    }
    if (best >= 0) return best;
  }
  return -1;
}

// ═════════════════════════ 原始数据 ═════════════════════════

const SVS = 'https://assets.science.nasa.gov/content/dam/science/cds/svs/a000000/a004700/a004720/';
const SOURCES = {
  elev: { file: 'ldem_16_uint.tif', url: `${SVS}ldem_16_uint.tif`, magic: /^(II\*\0|MM\0\*)/ },
  color: { file: 'lroc_color_16bit_srgb_4k.tif', url: `${SVS}lroc_color_16bit_srgb_4k.tif`, magic: /^(II\*\0|MM\0\*)/ },
  grs: {
    file: 'lpgrs_high1_elem_abundance_2deg.tab',
    url: 'https://pds-geosciences.wustl.edu/lunar/lp-l-grs-5-elem-abundance-v1/lp_9001/data/lpgrs_high1_elem_abundance_2deg.tab',
    magic: /^\s+0\s/,
  },
  names: {
    file: 'moon_names.zip',
    url: 'https://asc-planetarynames-data.s3.us-west-2.amazonaws.com/MOON_nomenclature_center_pts.zip',
    magic: /^PK/,
  },
} as const;

/** 返回本地路径；文件缺失时先下载到 .part 再改名，避免留下半截文件。 */
async function ensureRaw(key: keyof typeof SOURCES): Promise<string> {
  const { file, url, magic } = SOURCES[key];
  const dst = path.join(RAW, file);
  if (existsSync(dst)) return dst;
  console.log(`downloading ${file} ...`);
  await mkdir(RAW, { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`failed to download ${url}: HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  if (!magic.test(body.toString('latin1', 0, 16))) throw new Error(`unexpected content in ${url}`);
  await writeFile(`${dst}.part`, body);
  await rename(`${dst}.part`, dst);
  return dst;
}

interface Raster { px: Float32Array; w: number; h: number }

/**
 * 读 16 位 TIFF。关键坑：必须先 toColourspace 到 16 位色彩空间，
 * 否则 sharp 会在管线里静默降成 8 位（高程台阶会变成 77 米一级）。
 */
async function readTiff16(file: string, space: 'rgb16' | 'grey16'): Promise<{ px: Uint16Array; w: number; h: number }> {
  const { data, info } = await sharp(file, { limitInputPixels: false })
    .toColourspace(space)
    .raw({ depth: 'ushort' })
    .toBuffer({ resolveWithObject: true });
  const channels = space === 'rgb16' ? 3 : 1;
  if (info.channels !== channels || data.length !== info.width * info.height * channels * 2)
    throw new Error(`unexpected raster layout in ${path.basename(file)}: ${info.channels} channels`);
  return { px: new Uint16Array(data.buffer, data.byteOffset, data.length / 2), w: info.width, h: info.height };
}

export interface Abundance { ti: number; fe: number; th: number }
type Spectrometer = (lat: number, lon: number) => Abundance;

/** 伽马谱仪丰度表：等面积分箱，每 2° 一条纬度带，每带的经度分箱数不同。TiO2、FeO 折成质量百分比，Th 为 ppm。 */
function parseSpectrometer(text: string): Spectrometer {
  const bands = new Map<number, { lat0: number; bins: { lon0: number; v: Abundance }[] }>();
  for (const line of text.split('\n')) {
    const f = line.trim().split(/\s+/).map(Number);
    if (f.length < 15) continue;
    const lat0 = f[1]!;
    let band = bands.get(lat0);
    if (!band) bands.set(lat0, (band = { lat0, bins: [] }));
    // 解混偶尔给出微小的负值，按零计
    band.bins.push({ lon0: f[3]!, v: { ti: Math.max(0, f[11]! * 100), fe: Math.max(0, f[12]! * 100), th: Math.max(0, f[14]!) } });
  }
  const rows = [...bands.values()].sort((a, b) => a.lat0 - b.lat0);
  for (const r of rows) r.bins.sort((a, b) => a.lon0 - b.lon0);
  if (rows.length < 80) throw new Error(`spectrometer table looks truncated: ${rows.length} latitude bands`);
  return (lat, lon) => {
    let k = rows.length - 1;
    while (k > 0 && lat < rows[k]!.lat0) k--;
    const { bins } = rows[k]!;
    return bins[Math.min(bins.length - 1, Math.floor(((wrap180(lon) + 180) / 360) * bins.length))]!.v;
  };
}

export interface IauName { name: string; type: string; lat: number; lon: number; km: number }

/** 从 USGS 地名压缩包里取出属性表（ZIP 内的 dBase III 文件），得到全部 IAU 月面地名。 */
export function parseGazetteer(zip: Buffer): IauName[] {
  // ZIP：从尾部找中央目录，再定位 .dbf 成员
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error('gazetteer is not a zip archive');
  let at = zip.readUInt32LE(end + 16);
  let dbf: Buffer | undefined;
  for (let k = zip.readUInt16LE(end + 10); k > 0; k--) {
    const nameLen = zip.readUInt16LE(at + 28);
    if (zip.toString('utf8', at + 46, at + 46 + nameLen).endsWith('.dbf')) {
      const local = zip.readUInt32LE(at + 42);
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const body = zip.subarray(start, start + zip.readUInt32LE(at + 20));
      dbf = zip.readUInt16LE(at + 10) === 8 ? inflateRawSync(body) : body;
    }
    at += 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  if (!dbf) throw new Error('gazetteer has no .dbf member');
  // dBase：32 字节文件头，随后每字段 32 字节，以 0x0d 结束
  const fields = new Map<string, [number, number]>();
  for (let q = 32, off = 1; dbf[q] !== 0x0d; q += 32) {
    const len = dbf[q + 16]!;
    fields.set(dbf.toString('latin1', q, q + 11).replace(/\0.*$/, ''), [off, len]);
    off += len;
  }
  const rows = dbf.readUInt32LE(4);
  const head = dbf.readUInt16LE(8);
  const size = dbf.readUInt16LE(10);
  const out: IauName[] = [];
  for (let i = 0; i < rows; i++) {
    const get = (f: string): string => {
      const [o, len] = fields.get(f)!;
      return dbf.toString('utf8', head + i * size + o, head + i * size + o + len).trim();
    };
    out.push({ name: get('clean_name'), type: get('type'), lat: +get('center_lat'), lon: wrap180(+get('center_lon')), km: +get('diameter') });
  }
  return out;
}

export interface Raw {
  /** LROC 影像，sRGB 编码值 0..65535，交错 RGB */
  color: { px: Uint16Array; w: number; h: number };
  /** LOLA 高程，公里，相对 1737.4 km 参考球 */
  elev: Raster;
  grs: Spectrometer;
  names: IauName[];
}

export async function loadRaw(): Promise<Raw> {
  const color = await readTiff16(await ensureRaw('color'), 'rgb16');
  const dem = await readTiff16(await ensureRaw('elev'), 'grey16');
  const px = new Float32Array(dem.px.length);
  // 原始单位半米，基准半径 1727.4 km
  for (let i = 0; i < px.length; i++) px[i] = dem.px[i]! * 0.0005 - 10;
  return {
    color,
    elev: { px, w: dem.w, h: dem.h },
    grs: parseSpectrometer(await readFile(await ensureRaw('grs'), 'utf8')),
    names: parseGazetteer(await readFile(await ensureRaw('names'))),
  };
}

// ═════════════════════════ 逐格统计 ═════════════════════════

/** 分析用的经纬度网格：0.25° 一格，行从北到南 */
const GW = 1440;
const GH = 720;
const KM_PER_DEG = (MOON_KM * 2 * Math.PI) / 360;

/** 以公里为半径的方框模糊：高纬处按 1/cos 放宽经度方向，保证各处平滑尺度一致。 */
function blurKm(src: Float32Array, km: number): Float32Array {
  const tmp = new Float32Array(GW * GH);
  const out = new Float32Array(GW * GH);
  const r = km / KM_PER_DEG / (180 / GH);
  for (let y = 0; y < GH; y++) {
    const c = Math.max(0.02, Math.cos((90 - ((y + 0.5) * 180) / GH) * RAD));
    const rx = Math.min(GW / 2 - 1, Math.round(r / c));
    const o = y * GW;
    let s = 0;
    for (let i = -rx; i <= rx; i++) s += src[o + ((i + GW) % GW)]!;
    for (let x = 0; x < GW; x++) {
      tmp[o + x] = s / (2 * rx + 1);
      s += src[o + ((x + rx + 1) % GW)]! - src[o + ((x - rx + GW) % GW)]!;
    }
  }
  const ry = Math.round(r);
  for (let y = 0; y < GH; y++) {
    const y0 = Math.max(0, y - ry);
    const y1 = Math.min(GH - 1, y + ry);
    for (let x = 0; x < GW; x++) {
      let s = 0;
      for (let j = y0; j <= y1; j++) s += tmp[j * GW + x]!;
      out[y * GW + x] = s / (y1 - y0 + 1);
    }
  }
  return out;
}

/**
 * 逐像素判月海：影像暗、且 30 公里尺度上平坦。
 * 亮度门槛随伽马谱仪的 FeO 浮动：铁多的地方（冷海一带的月海偏亮）放宽，
 * 铁少的地方收紧，免得把南极-艾特肯盆地里只是颜色深的老月壳也算进来。
 */
function mareMask(raw: Raw): Uint8Array {
  const { color, elev } = raw;
  const lum = new Float32Array(GW * GH);
  const z = new Float32Array(GW * GH);
  const z2 = new Float32Array(GW * GH);
  const fe = new Float32Array(GW * GH);
  for (let y = 0; y < GH; y++)
    for (let x = 0; x < GW; x++) {
      const i = y * GW + x;
      let s = 0;
      let n = 0;
      for (let j = Math.floor((y * color.h) / GH); j < Math.ceil(((y + 1) * color.h) / GH); j++)
        for (let k = Math.floor((x * color.w) / GW); k < Math.ceil(((x + 1) * color.w) / GW); k++) {
          const p = (j * color.w + k) * 3;
          s += color.px[p]! + color.px[p + 1]! + color.px[p + 2]!;
          n++;
        }
      lum[i] = s / n / 3 / 65535;
      s = 0;
      n = 0;
      for (let j = Math.floor((y * elev.h) / GH); j < Math.ceil(((y + 1) * elev.h) / GH); j++)
        for (let k = Math.floor((x * elev.w) / GW); k < Math.ceil(((x + 1) * elev.w) / GW); k++) {
          s += elev.px[j * elev.w + k]!;
          n++;
        }
      z[i] = s / n;
      z2[i] = (s / n) ** 2;
      fe[i] = raw.grs(90 - ((y + 0.5) * 180) / GH, ((x + 0.5) * 360) / GW - 180).fe;
    }
  const lumS = blurKm(blurKm(lum, 12), 12);
  const feS = blurKm(fe, 60);
  const m = blurKm(z, 30);
  const m2 = blurKm(z2, 30);
  return Uint8Array.from(lumS, (l, i) => {
    const rough = Math.sqrt(Math.max(0, m2[i]! - m[i]! ** 2));
    return l < clamp(0.62 + (feS[i]! - 9) * 0.01, 0.62, 0.69) && rough < 0.42 ? 1 : 0;
  });
}

/** 给月海像素标连通分量（八邻接、东西循环），返回分量号，非月海为 -1。 */
function components(mask: Uint8Array): Int32Array {
  const comp = new Int32Array(GW * GH).fill(-1);
  let next = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || comp[i] !== -1) continue;
    const todo = [i];
    comp[i] = next;
    while (todo.length) {
      const p = todo.pop()!;
      const px = p % GW;
      const py = (p / GW) | 0;
      for (let j = Math.max(0, py - 1); j <= Math.min(GH - 1, py + 1); j++)
        for (let k = -1; k <= 1; k++) {
          const q = j * GW + ((px + k + GW) % GW);
          if (mask[q] && comp[q] === -1) {
            comp[q] = next;
            todo.push(q);
          }
        }
    }
    next++;
  }
  return comp;
}

export interface TileStats {
  /** LOLA 平均高程（公里） */
  elev: number[];
  /** 格内高程 5%~95% 分位差（公里） */
  relief: number[];
  /** 比周围两圈的平均高出多少（公里），坑底为负 */
  tpi: number[];
  /** 平均亮度（sRGB 编码值 0..1） */
  lum: number[];
  /** TiO2 质量百分比 / Th ppm */
  ti: number[];
  th: number[];
  /** 月海像素占比，以及按连通分量拆开的占比 */
  mare: number[];
  mareParts: Map<number, Map<number, number>>;
}

export function sampleTiles(raw: Raw): TileStats {
  const { color, elev } = raw;
  const comp = components(mareMask(raw));
  const zs: number[][] = Array.from({ length: N }, () => []);
  const acc = Array.from({ length: N }, () => ({ lum: 0, ti: 0, th: 0, mare: 0 }));
  const parts = new Map<number, Map<number, number>>();
  const STEP = 1 / 24;
  for (let y = STEP / 2; y < WORLD_H; y += STEP) {
    const lat = latOfY(y);
    const v = (90 - lat) / 180;
    const rowC = Math.min(color.h - 1, Math.floor(v * color.h));
    const rowE = Math.min(elev.h - 1, Math.floor(v * elev.h));
    const rowG = Math.min(GH - 1, Math.floor(v * GH));
    for (let x = STEP / 2; x < WORLD_W; x += STEP) {
      const t = tileAt(x, y);
      if (t < 0) continue;
      const u = x / WORLD_W;
      const o = acc[t]!;
      const c = (rowC * color.w + Math.floor(u * color.w)) * 3;
      o.lum += (color.px[c]! + color.px[c + 1]! + color.px[c + 2]!) / 196605;
      const q = raw.grs(lat, lonOfX(x));
      o.ti += q.ti;
      o.th += q.th;
      zs[t]!.push(elev.px[rowE * elev.w + Math.floor(u * elev.w)]!);
      const k = comp[rowG * GW + Math.floor(u * GW)]!;
      if (k >= 0) {
        o.mare++;
        let p = parts.get(k);
        if (!p) parts.set(k, (p = new Map()));
        p.set(t, (p.get(t) ?? 0) + 1);
      }
    }
  }
  const n = zs.map((z) => z.length);
  for (const p of parts.values()) for (const [t, c] of p) p.set(t, c / n[t]!);
  const avg = (k: keyof (typeof acc)[number]): number[] => acc.map((o, i) => o[k] / n[i]!);
  const z = zs.map(mean);
  return {
    elev: z,
    relief: zs.map((a) => {
      a.sort((p, q) => p - q);
      return a[Math.floor(0.95 * a.length)]! - a[Math.floor(0.05 * a.length)]!;
    }),
    tpi: z.map((v, i) => v - mean(within(i, 2).slice(1).map((j) => z[j]!))),
    lum: avg('lum'),
    ti: avg('ti'),
    th: avg('th'),
    mare: avg('mare'),
    mareParts: parts,
  };
}

// ═════════════════════════ 地形分类 ═════════════════════════

/**
 * 月海落格。一格有两百多公里宽，单看"占比过半"会让背面的小海全部消失，
 * 所以按面积守恒分配：每片连通的月海折合几格，就把占比最高的几格判给它；
 * 再保证 IAU 命名的每一片"海"至少有一格。
 */
function mareTiles(s: TileStats, names: readonly IauName[]): Set<number> {
  const out = new Set<number>();
  s.mare.forEach((f, i) => f >= 0.5 && out.add(i));
  for (const p of s.mareParts.values()) {
    const total = sum(p.values());
    if (total < 0.45) continue;
    const ranked = [...p].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    for (const [t] of ranked.slice(0, Math.max(1, Math.round(total)))) out.add(t);
  }
  for (const f of names) {
    if (!/^(Mare|Oceanus)\b/.test(f.name)) continue;
    const near = within(tileAtLatLon(f.lat, f.lon), 1);
    if (near.some((t) => out.has(t))) continue;
    const best = near.reduce((a, b) => (s.mare[b]! > s.mare[a]! ? b : a));
    if (s.mare[best]! > 0.03) out.add(best);
  }
  return out;
}

const isRange = (f: IauName): boolean => /^Montes\b/.test(f.name) && f.km > 300;
/** 科迪勒拉与鲁克是环绕东方海的同心环，IAU 坐标给的是环心 */
const isRing = (f: IauName): boolean => /^Montes (Cordillera|Rook)\b/.test(f.name);
const isCrater = (f: IauName): boolean => /^Crater\b/.test(f.type) && f.km > 180;

/**
 * IAU 地名给出的先验：山脉所在格为正，大环形山中心格为负。
 * 一格有两百多公里宽，窄山脉和单个大坑在逐格统计里都会被稀释，需要这点提示才认得出来。
 */
function namedRelief(names: readonly IauName[]): Float64Array {
  const out = new Float64Array(N);
  for (const f of names) {
    if (isRing(f)) {
      const deg = f.km / 2 / KM_PER_DEG;
      for (let i = 0; i < N; i++) if (Math.abs(arc(f.lat, f.lon, latOf(i), lonOf(i)) - deg) < 2.6) out[i] = 0.7;
    } else if (isRange(f)) for (const t of within(tileAtLatLon(f.lat, f.lon), 1)) out[t] = 0.6;
  }
  for (const f of names)
    if (isCrater(f)) {
      const deg = (0.3 * f.km) / KM_PER_DEG;
      for (const t of within(tileAtLatLon(f.lat, f.lon), 2))
        if (t === tileAtLatLon(f.lat, f.lon) || arc(f.lat, f.lon, latOf(t), lonOf(t)) < deg) out[t] = -0.8;
    }
  return out;
}

/** 山脊与坑底各占全图格数的目标比例 */
const SHARE_RIDGE = 0.14;
const SHARE_BASIN = 0.11;

/**
 * 高地里再分出山脊与坑底：先各打一个分，再做几轮带邻域一致性的松弛（ICM），
 * 让同类连成山系与盆地而不是椒盐噪声；最后用二分法找偏置，使两类的数量落在目标比例上。
 */
export function classify(s: TileStats, names: readonly IauName[]): Terrain[] {
  const mare = mareTiles(s, names);
  const land = Array.from({ length: N }, (_, i) => i).filter((i) => !mare.has(i));
  const z = (a: readonly number[]): number[] => robustZ(a, land.map((i) => a[i]!));
  const rough = z(s.relief);
  const high = z(s.tpi);
  // 背面高地处处崎岖、正面山脉却只有窄窄一条，只比绝对起伏会让前者连成一大片、后者全部落选，
  // 所以一半看绝对起伏，一半看比周围四圈突出多少
  const stand = z(s.relief.map((v, i) => v - mean(within(i, 4).map((j) => s.relief[j]!))));
  const prior = namedRelief(names);
  const ridge = rough.map((v, i) => 0.45 * v + 0.75 * stand[i]! + 0.4 * high[i]! + prior[i]!);
  // 坑底：明显低于周围两圈，底越平越像
  const basin = high.map((v, i) => -v - 0.12 * rough[i]! - prior[i]!);
  /** 与 n 个同类相邻的奖励：山脊偏爱首尾相连的链，不偏爱实心的团 */
  const CHAIN = [0, 0.45, 0.8, 0.7, 0.4, 0, -0.5];
  const CLUMP = [0, 0.4, 0.7, 0.85, 0.9, 0.9, 0.9];
  const LAND = [0, 0.1, 0.25, 0.4, 0.55, 0.7, 0.8];

  const solve = (tr: number, tb: number): Terrain[] => {
    const lab = Array.from({ length: N }, (_, i): Terrain => {
      if (mare.has(i)) return 'm';
      const r = ridge[i]! - tr;
      const b = basin[i]! - tb;
      return Math.max(r, b) <= 0 ? 'h' : r > b ? 'r' : 'b';
    });
    for (let pass = 0; pass < 8; pass++) {
      let changed = 0;
      for (const i of land) {
        const same = (t: Terrain): number => NEIGHBORS[i]!.filter((j) => lab[j] === t).length;
        const e: [Terrain, number][] = [
          ['h', LAND[same('h')]!],
          ['r', ridge[i]! - tr + CHAIN[same('r')]!],
          ['b', basin[i]! - tb + CLUMP[same('b')]!],
        ];
        const best = e.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
        if (best !== lab[i]) changed++;
        lab[i] = best;
      }
      if (!changed) break;
    }
    return lab;
  };
  const count = (lab: readonly Terrain[], t: Terrain): number => lab.filter((v) => v === t).length;
  let tr = 1;
  let tb = 1;
  for (let round = 0; round < 6; round++) {
    for (let lo = -2, hi = 6, k = 0; k < 14; k++) {
      tr = (lo + hi) / 2;
      if (count(solve(tr, tb), 'r') > SHARE_RIDGE * N) lo = tr;
      else hi = tr;
    }
    for (let lo = -2, hi = 6, k = 0; k < 14; k++) {
      tb = (lo + hi) / 2;
      if (count(solve(tr, tb), 'b') > SHARE_BASIN * N) lo = tb;
      else hi = tb;
    }
  }
  const lab = solve(tr, tb);
  // 残留的孤立山脊并回高地，除非它确实突出；坑本来就是一个个的，孤立的坑底保留
  for (const i of land)
    if (lab[i] === 'r' && ridge[i]! - tr < 0.5 && !NEIGHBORS[i]!.some((j) => lab[j] === 'r')) lab[i] = 'h';
  // 命名的大山脉与大环形山至少保底一格，懂月球的玩家能在图上认出它们
  for (const f of names) {
    const range = isRange(f) && !isRing(f);
    if (!range && !(isCrater(f) && f.km > 220)) continue;
    const at = tileAtLatLon(f.lat, f.lon);
    const [want, score] = range ? (['r', ridge] as const) : (['b', basin] as const);
    if (within(at, 1).some((t) => lab[t] === want || (!range && lab[t] === 'm'))) continue;
    const spot = (range ? within(at, 1) : [at]).filter((t) => lab[t] !== 'm');
    if (spot.length) lab[spot.reduce((a, b) => (score[b]! > score[a]! ? b : a))] = want;
  }
  return lab;
}

// ═════════════════════════ 真实地点清单 ═════════════════════════

const KINDS = ['landmark', 'tube', 'vent', 'iron', 'glass', 'psr', 'peak'] as const;
type Kind = (typeof KINDS)[number];

export interface Site {
  id: string;
  kinds: Kind[];
  en: string;
  zh: string;
  lat: number;
  lon: number;
  fact?: string;
  source?: string;
}

/** 读 data/sites.json 并逐条校验；格式错误直接报错，不带病往下跑。 */
export async function loadSites(file = path.join(ROOT, 'data/sites.json')): Promise<Site[]> {
  const sites = JSON.parse(await readFile(file, 'utf8')) as Site[];
  const seen = new Set<string>();
  for (const s of sites) {
    const bad = (why: string): never => {
      throw new Error(`invalid site ${JSON.stringify(s.id)}: ${why}`);
    };
    if (!/^[a-z0-9][a-z0-9-]*$/.test(s.id)) bad('id must be a lowercase slug');
    if (seen.has(s.id)) bad('duplicate id');
    seen.add(s.id);
    if (!Array.isArray(s.kinds) || !s.kinds.length || !s.kinds.every((k) => KINDS.includes(k))) bad('unknown kind');
    if (!s.en || !s.zh) bad('missing name');
    if (!(Math.abs(s.lat) <= 90) || !(Math.abs(s.lon) <= 180)) bad('coordinates out of range');
  }
  return sites;
}

/** 与 IAU 地名表同名的条目，坐标应当落在该地物范围之内；对不上的只告警，由清单作者裁决。 */
function crossCheck(sites: readonly Site[], names: readonly IauName[]): void {
  const byName = new Map(names.map((n) => [n.name.toLowerCase(), n]));
  let matched = 0;
  for (const s of sites) {
    const n = byName.get(s.en.toLowerCase());
    if (!n) continue;
    matched++;
    const off = arc(s.lat, s.lon, n.lat, n.lon);
    if (off > Math.max(0.5, (0.5 * n.km) / KM_PER_DEG))
      console.warn(`warning: site ${s.id} is ${off.toFixed(1)} deg away from IAU ${n.name} (${n.lat.toFixed(2)}, ${n.lon.toFixed(2)})`);
  }
  console.log(`sites: ${sites.length} loaded, ${matched} matched by name against ${names.length} IAU names`);
  const mute = sites.filter((s) => s.kinds.includes('landmark') && !s.fact).map((s) => s.id);
  if (mute.length) console.warn(`warning: ${mute.length} landmarks have no fact text: ${mute.join(', ')}`);
}

/** 清单里靠前的、同时是地标的优先占位 */
const ofKind = (sites: readonly Site[], k: Kind): Site[] => {
  const l = sites.filter((s) => s.kinds.includes(k));
  return [...l.filter((s) => s.kinds.includes('landmark')), ...l.filter((s) => !s.kinds.includes('landmark'))];
};

// ═════════════════════════ 极区 ═════════════════════════

/** 永夜坑与永昼峰只出现在最靠近两极的三行（纬度约 77° 以外） */
const POLAR_ROWS = 3;
const PSR_RANGE = [6, 9] as const;
const PEAK_RANGE = [4, 6] as const;
/** 沙克尔顿坑：守峰部的家就在旁边，所以无论清单写没写，它都是永夜坑 */
const SHACKLETON = [-89.67, 129.78] as const;

/** 按清单在两极放置永夜坑与永昼峰；清单不足时用高程补齐：最低洼处为坑，最高耸处为峰。 */
function placePolar(lab: Terrain[], s: TileStats, sites: readonly Site[]): void {
  for (const north of [true, false]) {
    const depth = (t: number): number => (north ? rowOf(t) : H - 1 - rowOf(t));
    const cap = Array.from({ length: N }, (_, i) => i).filter((t) => depth(t) < POLAR_ROWS);
    const free = (t: number): boolean => depth(t) < POLAR_ROWS && lab[t] !== 'p' && lab[t] !== 'e';
    const put = (site: Site, t: Terrain, max: number): void => {
      if (site.lat > 0 !== north || cap.filter((i) => lab[i] === t).length >= max) return;
      // 纬度偏低的条目先收进极区三行，再就近找空位
      const at = tileAtLatLon(north ? Math.max(site.lat, 78) : Math.min(site.lat, -78), site.lon);
      const spot = nearest(at, site.lat, site.lon, free, 6);
      if (spot >= 0) lab[spot] = t;
    };
    const fill = (t: Terrain, min: number, score: (i: number) => number, ok: (i: number) => boolean): void => {
      while (cap.filter((i) => lab[i] === t).length < min) {
        const pool = cap.filter((i) => depth(i) < 2 && free(i) && ok(i) && !cap.some((j) => lab[j] === t && dist(i, j) < 2));
        if (!pool.length) return;
        lab[pool.reduce((a, b) => (score(b) > score(a) ? b : a))] = t;
      }
    };
    if (!north) lab[tileAtLatLon(...SHACKLETON)] = 'p';
    for (const site of ofKind(sites, 'psr')) if (arc(site.lat, site.lon, ...SHACKLETON) > 0.35) put(site, 'p', PSR_RANGE[1]);
    fill('p', PSR_RANGE[0], (i) => -s.tpi[i]!, () => true);
    for (const site of ofKind(sites, 'peak')) put(site, 'e', PEAK_RANGE[1]);
    fill('e', PEAK_RANGE[0], (i) => s.tpi[i]!, (i) => within(i, 2).some((j) => lab[j] === 'p'));
  }
}

// ═════════════════════════ 起点 ═════════════════════════

type Starts = Record<TribeId, number>;

/** 起点的参照点：静海西南部；齐奥尔科夫斯基坑中心；马里乌斯丘天窗；沙克尔顿坑 */
const HOME = { tranq: [8, 28], far: [-20.4, 129], proc: [14.09, -56.77], south: SHACKLETON } as const;

/**
 * 起点只取决于地形、熔岩管与两极，先于其余资源确定，于是清单怎么增删都不会把首都挤走。
 * bare 是放置极区之前的地形。
 */
function pickStarts(lab: Terrain[], bare: readonly Terrain[], s: TileStats, tubes: ReadonlySet<number>): Starts {
  // 静海诸部：最近的月海格，但让开阿波罗 11 号的着陆格——最后一回合要在那里迎接来客
  const [la, lo] = HOME.tranq;
  const landing = tileAtLatLon(RULES.landing.lat, RULES.landing.lon);
  const tranq = nearest(tileAtLatLon(la, lo), la, lo, (t) => lab[t] === 'm' && t !== landing && !tubes.has(t));
  if (tranq < 0) throw new Error('no mare tile near the Tranquillitatis start');

  // 望星部住在齐奥尔科夫斯基坑底：这个坑直径 185 公里，恰好撑满一格
  const far = tileAtLatLon(...HOME.far);
  lab[far] = 'b';

  // 穴居部就在熔岩管里醒来：起点直接落在熔岩管格上，首都即可享受熔岩管加成
  const hill = tileAtLatLon(...HOME.proc);
  const tube = nearest(hill, ...HOME.proc, (t) => tubes.has(t), 3);
  const proc = tube >= 0 ? tube : hill;

  // 守峰部：一侧是永昼峰、一侧是永夜坑的普通格子，离沙克尔顿越近越好；
  // 最底下一行只有四个邻格，发展余地小，略微扣分
  const pole = tileAtLatLon(...HOME.south);
  const touches = (t: number, c: Terrain): boolean => NEIGHBORS[t]!.some((j) => lab[j] === c);
  const cost = (t: number): number =>
    dist(t, pole) + (rowOf(t) === H - 1 ? 0.6 : 0) + (lab[t] === 'r' ? 0.3 : 0) - 0.02 * within(t, 2).length;
  const free = (t: number): boolean => rowOf(t) >= H - POLAR_ROWS && lab[t] !== 'p' && lab[t] !== 'e' && !tubes.has(t);
  const open = within(pole, 6).filter((t) => free(t) && touches(t, 'p') && NEIGHBORS[t]!.some((j) => lab[j] === 'e' || free(j)));
  if (!open.length) throw new Error('no buildable tile next to a shadowed crater near Shackleton');
  const ready = open.filter((t) => touches(t, 'e'));
  const south = (ready.length ? ready : open).reduce((a, b) => (cost(b) < cost(a) ? b : a));
  if (!ready.length) {
    // 沙克尔顿坑缘本身就是高光照山脊，在起点旁最突出的邻格补一处峰；峰已够多时撤掉离得最远的那处
    const peaks = Array.from({ length: N }, (_, i) => i).filter((t) => lab[t] === 'e' && rowOf(t) >= H - POLAR_ROWS);
    if (peaks.length >= PEAK_RANGE[1]) {
      const remote = peaks.reduce((a, b) => (dist(b, pole) > dist(a, pole) ? b : a));
      lab[remote] = bare[remote]!;
    }
    lab[NEIGHBORS[south]!.filter(free).reduce((a, b) => (s.tpi[b]! > s.tpi[a]! ? b : a))] = 'e';
  }
  return { tranq, proc, south, far };
}

// ═════════════════════════ 资源 ═════════════════════════

const RES_OF = { tube: 't', vent: 'v', iron: 'f', glass: 'g' } as const;
const MINERAL = 'fgTK';
const WATER = 'il';

const COUNT = { T: 16, K: 12, f: 17, g: 17, l: 45, a: 20 } as const;
const FAR_KREEP = [
  // 康普顿-别利科维奇：背面唯一的硅质火山钍异常
  { lat: 61.1, lon: 99.5, radius: 6, n: 1 },
  // 南极-艾特肯盆地：盆地内的弱钍异常
  { lat: -53, lon: -169, radius: 34, n: 2 },
] as const;

interface Resources { res: (Resource | '.')[]; fromSites: ResourceSite[]; filler: number[]; starts: Starts }

function placeResources(lab: Terrain[], bare: readonly Terrain[], s: TileStats, sites: readonly Site[]): Resources {
  const res = new Array<Resource | '.'>(N).fill('.');
  const fromSites: ResourceSite[] = [];
  const filler: number[] = [];
  const all = Array.from({ length: N }, (_, i) => i);
  const count = (r: Resource): number => res.filter((v) => v === r).length;
  const open = (t: number): boolean => res[t] === '.' && lab[t] !== 'p' && lab[t] !== 'e';
  const clear = (t: number, r: Resource, d: number): boolean => !within(t, d - 1).some((j) => res[j] === r);

  // 1) 清单里的真实地点。稀有的先占位；同格冲突的与次要的，随后挪到最近的空格。
  //    熔岩管最先：穴居部要住在里面，起点得等它落定；起点本格此后留空，资源放在它周围
  const home = new Set<number>();
  const vacant = (t: number): boolean => open(t) && !home.has(t);
  /** 起点两格之内至少留四个空位，给后面的保底资源 */
  const spare = (t: number): boolean =>
    vacant(t) && [...home].every((h) => dist(h, t) > 2 || within(h, 2).filter(vacant).length > 4);
  const settle = (kinds: readonly (keyof typeof RES_OF)[]): void => {
    const put = (site: Site, r: Resource, tile: number): void => {
      res[tile] = r;
      fromSites.push({ tile, res: r, id: site.id, en: site.en, zh: site.zh, fact: site.fact ?? '', source: site.source ?? '', lat: site.lat, lon: site.lon });
    };
    const later: [Site, Resource][] = [];
    for (const kind of kinds)
      for (const site of ofKind(sites, kind)) {
        const t = tileAtLatLon(site.lat, site.lon);
        if (spare(t)) put(site, RES_OF[kind], t);
        else later.push([site, RES_OF[kind]]);
      }
    for (const [site, r] of later) {
      const t = nearest(tileAtLatLon(site.lat, site.lon), site.lat, site.lon, spare, 3);
      if (t >= 0) put(site, r, t);
      else console.warn(`warning: no room for ${r} of site ${site.id}`);
    }
  };
  settle(['tube']);
  const starts = pickStarts(lab, bare, s, new Set(all.filter((t) => res[t] === 't')));
  for (const t of Object.values(starts)) home.add(t);
  settle(['vent', 'iron', 'glass']);

  // 2) 钛铁矿：TiO2 最高的月海；克里普岩：钍最高处
  const greedy = (r: Resource, pool: number[], v: readonly number[], n: number, gap: number): void => {
    const ranked = pool.filter(vacant).sort((a, b) => v[b]! - v[a]! || a - b);
    for (const t of ranked) {
      if (n <= 0) break;
      if (!spare(t) || !clear(t, r, gap)) continue;
      res[t] = r;
      n--;
    }
  };
  greedy('T', all.filter((t) => lab[t] === 'm'), s.ti, COUNT.T, 2);
  greedy('K', all, s.th, COUNT.K, 2);
  for (const f of FAR_KREEP) greedy('K', all.filter((t) => arc(f.lat, f.lon, latOf(t), lonOf(t)) < f.radius), s.th, f.n, 4);

  // 3) 水冰：约五分之四的永夜坑；守峰部跟前的必有
  const rndIce = stream('ice');
  const cold = all.filter((t) => lab[t] === 'p');
  const near = (t: number, r: number): boolean => dist(t, starts.south) <= r;
  for (const t of cold) if (near(t, 2) || rndIce() < 0.8) res[t] = 'i';

  // 4) 起点保底：半径 2 内至少两处水源、一处矿产，望星部另有一处地热裂隙
  const rndHome = stream('home');
  const supply = (at: number, set: string, r: Resource, n: number, real: boolean): void => {
    const ring = within(at, 2);
    while (ring.filter((t) => set.includes(res[t]!)).length < n) {
      const pool = ring.filter(vacant);
      if (!pool.length) throw new Error(`no room for start resources around tile ${at}`);
      // 坑底与平地优先，彼此不挨着
      const score = (t: number): number =>
        (lab[t] === 'b' ? 0.6 : lab[t] === 'r' ? -0.6 : 0) + (clear(t, r, 2) ? 0.8 : 0) + 0.3 * (dist(at, t) === 1 ? 1 : 0) + 0.5 * rndHome();
      const rank = pool.map((t) => [t, score(t)] as const).reduce((a, b) => (b[1] > a[1] ? b : a));
      res[rank[0]] = r;
      if (real) filler.push(rank[0]);
    }
  };
  for (const at of [starts.tranq, starts.proc, starts.south, starts.far]) {
    supply(at, WATER, 'l', 2, false);
    supply(at, MINERAL, at === starts.far ? 'f' : 'g', 1, true);
  }
  supply(starts.far, 'v', 'v', 1, true);

  // 5) 陨铁与冲击玻璃补点（虚构位置，记入 filler）。玻璃只补在比周围明显亮的格子上：
  //    亮斑多半是年轻撞击坑的溅射；陨铁补在离已有矿点最远的高地与坑底
  const glow = s.lum.map((v, i) => v - mean(within(i, 3).map((j) => s.lum[j]!)));
  const bright = quantile(all.filter((t) => lab[t] !== 'm').map((t) => glow[t]!), 0.75);
  const rndFill = stream('filler');
  const spread = (r: Resource, n: number, ok: (t: number) => boolean, log: number[] | null): void => {
    while (count(r) < n) {
      const pool = all.filter((t) => vacant(t) && ok(t));
      const same = all.filter((t) => res[t] === r);
      // 米切尔最佳候选：随机抽一批，留下离同类最远、周围也不拥挤的那个
      let best = -1;
      let bestScore = -Infinity;
      for (let k = 0; k < 40 && pool.length; k++) {
        const t = pool[Math.floor(rndFill() * pool.length)]!;
        const v = Math.min(9, ...same.map((j) => dist(j, t))) - 0.8 * within(t, 2).filter((j) => res[j] !== '.').length;
        if (v > bestScore) [best, bestScore] = [t, v];
      }
      if (best < 0) return;
      res[best] = r;
      log?.push(best);
    }
  };
  spread('g', COUNT.g, (t) => glow[t]! >= bright && lab[t] !== 'm', filler);
  spread('f', COUNT.f, (t) => lab[t] === 'h' || lab[t] === 'b', filler);

  // 6) 虚构生物。先放合理的地方：晶苔长在永夜坑旁、熔岩管口与坑底的阴影里，气囊果长在冒气的裂隙旁
  const rndLife = stream('life');
  const beside = (from: number[], r: Resource, gap: number, limit: number): void => {
    for (const at of from) {
      if (count(r) >= limit) return;
      const pool = NEIGHBORS[at]!.filter((t) => vacant(t) && lab[t] !== 'r' && clear(t, r, gap));
      if (pool.length) res[pool[Math.floor(rndLife() * pool.length)]!] = r;
    }
  };
  const shuffled = (a: number[]): number[] =>
    a.map((t) => [rndLife(), t] as const).sort((p, q) => p[0] - q[0]).map(([, t]) => t);
  beside(shuffled(all.filter((t) => res[t] === 'v')), 'a', 3, 9);
  beside(shuffled(all.filter((t) => res[t] === 't')), 'l', 3, 20);
  beside(shuffled(cold), 'l', 4, 24);
  for (const t of shuffled(all.filter((i) => lab[i] === 'b')))
    if (count('l') < 32 && vacant(t) && clear(t, 'l', 4) && within(t, 1).every((j) => res[j] === '.')) res[t] = 'l';

  // 再补空白：任意 6×6 区域（东西循环）至少要有一处资源
  const SPAN = 6;
  for (;;) {
    const gain = new Map<number, number>();
    for (let r0 = 0; r0 + SPAN <= H; r0++)
      for (let c0 = 0; c0 < W; c0++) {
        const win: number[] = [];
        for (let r = 0; r < SPAN; r++) for (let c = 0; c < SPAN; c++) win.push(idx(c0 + c, r0 + r));
        if (win.some((t) => res[t] !== '.')) continue;
        for (const t of win) if (vacant(t)) gain.set(t, (gain.get(t) ?? 0) + 1);
      }
    if (!gain.size) break;
    // 覆盖最多空窗口的格子里，优先坑底与平地
    const top = Math.max(...gain.values());
    const pool = shuffled([...gain].filter(([, g]) => g >= 0.8 * top).map(([t]) => t));
    const t = pool.find((i) => lab[i] === 'b') ?? pool.find((i) => lab[i] !== 'r') ?? pool[0]!;
    res[t] = count('a') * COUNT.l < count('l') * COUNT.a ? 'a' : 'l';
  }
  spread('l', COUNT.l, (t) => lab[t] !== 'r', null);
  spread('a', COUNT.a, (t) => lab[t] !== 'r', null);

  // 7) 质量投射器离不开钛铁矿，而它们全在正面。首都八格内没有天然的，各在 TiO2 最高的地方补一处（虚构，记入 filler）。
  //    放在最后，免得牵动前面各步的随机数
  for (const at of Object.values(starts)) {
    if (within(at, 8).some((t) => res[t] === 'T' && !filler.includes(t))) continue;
    const pool = within(at, 8).filter((t) => dist(t, at) >= 5 && vacant(t) && lab[t] !== 'p' && lab[t] !== 'e');
    const t = pool.sort((a, b) => s.ti[b]! - s.ti[a]! || a - b)[0];
    if (t === undefined) throw new Error(`no room for ilmenite around tile ${at}`);
    res[t] = 'T';
    filler.push(t);
  }

  fromSites.sort((a, b) => a.tile - b.tile);
  return { res, fromSites, filler: filler.sort((a, b) => a - b), starts };
}

// ═════════════════════════ 地标 ═════════════════════════

/** 地标落在 IAU 坐标所在格；两个地标撞在一格时，后来者让到最近的空格。 */
function placeLandmarks(sites: readonly Site[]): Landmark[] {
  const used = new Set<number>();
  return sites.filter((s) => s.kinds.includes('landmark')).map((s) => {
    const tile = nearest(tileAtLatLon(s.lat, s.lon), s.lat, s.lon, (t) => !used.has(t));
    used.add(tile);
    return { id: s.id, tile, en: s.en, zh: s.zh, fact: s.fact ?? '', source: s.source ?? '', lat: s.lat, lon: s.lon };
  });
}

/** moon.json 里除贴图参数以外的部分 */
export type TileData = Omit<MoonData, 'relief'>;

export function buildTiles(raw: Raw, sites: readonly Site[]): TileData {
  const s = sampleTiles(raw);
  const bare = classify(s, raw.names);
  const lab = [...bare];
  placePolar(lab, s, sites);
  const { res, fromSites, filler, starts } = placeResources(lab, bare, s, sites);
  /** 末尾加 0 是为了消掉 -0：它经 JSON 往返会变成 0，前后就不相等了 */
  const tenths = (a: readonly number[]): number[] => a.map((v) => Math.round(v * 10) + 0);
  return {
    w: W,
    h: H,
    terrain: lab.join(''),
    resource: res.join(''),
    elev: tenths(s.elev),
    tio2: tenths(s.ti),
    th: tenths(s.th),
    landmarks: placeLandmarks(sites),
    starts,
    resourceSites: fromSites,
    filler,
  };
}

// ═════════════════════════ 贴图：重投影 ═════════════════════════

/** 贴图宽度；高度按世界宽高比取整，像素接近正方形 */
const TW = 4096;
const TH = Math.round((TW * WORLD_H) / WORLD_W);
const TN = TW * TH;
const DX = WORLD_W / TW;
const DY = WORLD_H / TH;

/** Mitchell-Netravali 三次核族：(0, 1/2) 为锐利的 Catmull-Rom，(1/3, 1/3) 振铃更小 */
function cubic(x: number, b: number, c: number): number {
  const a = Math.abs(x);
  if (a < 1) return ((12 - 9 * b - 6 * c) * a ** 3 + (-18 + 12 * b + 6 * c) * a * a + (6 - 2 * b)) / 6;
  if (a < 2) return ((-b - 6 * c) * a ** 3 + (6 * b + 30 * c) * a * a + (-12 * b - 48 * c) * a + (8 * b + 24 * c)) / 6;
  return 0;
}

/**
 * 等距圆柱投影 → 世界坐标。横向线性，纵向按 latOfY 非线性；
 * 两个方向各做一次可分离卷积，缩小时核按倍数展宽以抗混叠。
 */
function reproject(src: Raster, b: number, c: number): Float32Array {
  const { px, w: sw, h: sh } = src;
  const taps = (n: number, centre: (i: number) => number, shrink: (i: number) => number): { at: number[]; w: number[] }[] =>
    Array.from({ length: n }, (_, i) => {
      const s = Math.max(1, shrink(i));
      const p = centre(i);
      const at: number[] = [];
      const w: number[] = [];
      for (let k = Math.ceil(p - 2 * s); k <= p + 2 * s; k++) {
        at.push(k);
        w.push(cubic((k - p) / s, b, c));
      }
      const norm = sum(w);
      return { at, w: w.map((v) => v / norm) };
    });
  const cols = taps(TW, (i) => ((i + 0.5) * sw) / TW - 0.5, () => sw / TW);
  const row = (i: number): number => ((90 - latOfY(clamp(i, 0, TH) * DY)) / 180) * sh;
  const rows = taps(TH, (i) => row(i + 0.5) - 0.5, (i) => row(i + 1) - row(i));

  const mid = new Float32Array(TW * sh);
  for (let i = 0; i < TW; i++) {
    const { at, w } = cols[i]!;
    for (let k = 0; k < at.length; k++) {
      const x = ((at[k]! % sw) + sw) % sw;
      const f = w[k]!;
      if (f) for (let y = 0; y < sh; y++) mid[y * TW + i]! += f * px[y * sw + x]!;
    }
  }
  const out = new Float32Array(TN);
  for (let j = 0; j < TH; j++) {
    const { at, w } = rows[j]!;
    for (let k = 0; k < at.length; k++) {
      // 越过极点就折回来（同一条经线，近似即可）
      const y = clamp(at[k]!, 0, sh - 1) * TW;
      const f = w[k]!;
      for (let i = 0; i < TW; i++) out[j * TW + i]! += f * mid[y + i]!;
    }
  }
  return out;
}

/** 三次方框模糊近似高斯；东西循环，南北按边缘延拓。 */
function blurMap(src: Float32Array, sigma: number, passes = 3): Float32Array {
  const r = Math.max(1, Math.round(Math.sqrt((sigma * sigma * 12) / passes + 1) / 2 - 0.5));
  let a = src;
  const n = 2 * r + 1;
  for (let p = 0; p < passes; p++) {
    const h = new Float32Array(TN);
    for (let y = 0; y < TH; y++) {
      const o = y * TW;
      let s = 0;
      for (let i = -r; i <= r; i++) s += a[o + ((i + TW) % TW)]!;
      for (let x = 0; x < TW; x++) {
        h[o + x] = s / n;
        s += a[o + ((x + r + 1) % TW)]! - a[o + ((x - r + TW) % TW)]!;
      }
    }
    const v = new Float32Array(TN);
    const acc = new Float64Array(TW);
    for (let i = -r; i <= r; i++) {
      const o = clamp(i, 0, TH - 1) * TW;
      for (let x = 0; x < TW; x++) acc[x]! += h[o + x]!;
    }
    for (let y = 0; y < TH; y++) {
      const add = clamp(y + r + 1, 0, TH - 1) * TW;
      const sub = clamp(y - r, 0, TH - 1) * TW;
      for (let x = 0; x < TW; x++) {
        v[y * TW + x] = acc[x]! / n;
        acc[x]! += h[add + x]! - h[sub + x]!;
      }
    }
    a = v;
  }
  return a;
}

/** 东西循环的梯度噪声，格距 WORLD_W / nx，取值约 -1..1 */
function noise(name: string, nx: number): (x: number, y: number) => number {
  const rnd = stream(`noise/${name}`);
  const cell = WORLD_W / nx;
  const ny = Math.ceil(WORLD_H / cell) + 3;
  const gx = new Float32Array(nx * ny);
  const gy = new Float32Array(nx * ny);
  for (let i = 0; i < gx.length; i++) {
    const a = rnd() * 2 * Math.PI;
    gx[i] = Math.cos(a);
    gy[i] = Math.sin(a);
  }
  // 各层格点随机错开，免得叠加后显出网格（梯度噪声在格点上恒为零）
  const ox = rnd() * nx;
  const oy = rnd();
  return (x, y) => {
    const u = x / cell + ox;
    const v = y / cell + oy;
    const i = Math.floor(u);
    const j = clamp(Math.floor(v), 0, ny - 2);
    const fu = u - i;
    const fv = v - j;
    const i0 = ((i % nx) + nx) % nx;
    const i1 = (i0 + 1) % nx;
    const dot = (a: number, b: number, dx: number, dy: number): number => gx[b * nx + a]! * dx + gy[b * nx + a]! * dy;
    const su = fu * fu * fu * (fu * (fu * 6 - 15) + 10);
    const sv = fv * fv * fv * (fv * (fv * 6 - 15) + 10);
    const top = lerp(dot(i0, j, fu, fv), dot(i1, j, fu - 1, fv), su);
    const bot = lerp(dot(i0, j + 1, fu, fv - 1), dot(i1, j + 1, fu - 1, fv - 1), su);
    return 1.5 * lerp(top, bot, sv);
  };
}

// ═════════════════════════ 贴图：极区的程序化地形 ═════════════════════════

/**
 * 混合带。等距圆柱投影在高纬把真实地形横向拉长（66° 处约 2.5 倍，78° 处约 5 倍），
 * 彩色影像自 65° 起又换成了低分辨率的插补数据、满是横条纹，所以影像比高程早几度开始淡出。
 */
const BLEND_ELEV = [64, 76] as const;
const BLEND_COLOR = [61, 71] as const;

/** z 为高度（世界单位），a 为反照率的相对偏差 */
interface Canvas { z: Float32Array; a: Float32Array }

interface Crater {
  x: number;
  y: number;
  r: number;
  /** 坑底低于原地面、坑缘高出原地面、中央峰高（世界单位） */
  depth: number;
  rim: number;
  peak: number;
  /** 平底半径占比，0 为碗形 */
  floor: number;
  /** 0 老 … 1 新：决定坑缘锐利程度与溅射的亮度 */
  fresh: number;
  /** 坑底反照率的额外偏差 */
  shade?: number;
}

/** 遍历以 (x, y) 为中心、半径 r 的像素（东西循环），回调给出像素下标与相对位移 */
function eachPixel(x: number, y: number, r: number, f: (i: number, dx: number, dy: number, d: number) => void): void {
  const x0 = Math.floor((x - r) / DX);
  const x1 = Math.ceil((x + r) / DX);
  const y1 = Math.min(TH - 1, Math.ceil((y + r) / DY));
  for (let py = Math.max(0, Math.floor((y - r) / DY)); py <= y1; py++) {
    const dy = (py + 0.5) * DY - y;
    for (let px = x0; px <= x1; px++) {
      const dx = (px + 0.5) * DX - x;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d <= r) f(py * TW + (((px % TW) + TW) % TW), dx, dy, d);
    }
  }
}

/**
 * 在地图空间里打一个坑：先把坑内旧地形抹平到坑缘平均高度（年轻的坑会抹掉古老的），
 * 再叠上碗形或平底剖面；坑缘隆起，坑外按 t^-3 铺一层溅射。
 */
function stampCrater(cv: Canvas, c: Crater, rnd: () => number, patchy: (i: number) => number): void {
  // 轮廓不是正圆：低次谐波管整体歪斜，高次谐波管坑壁的崩塌豁口
  const cosA: number[] = [];
  const sinA: number[] = [];
  for (let k = 2; k <= 12; k++) {
    const amp = (0.034 * (0.3 + 1.2 * rnd())) / k ** 0.6;
    const ph = rnd() * 2 * Math.PI;
    cosA.push(amp * Math.cos(ph));
    sinA.push(amp * Math.sin(ph));
  }
  const rayed = c.fresh > 0.975 && c.r > 0.06;
  const rays = Array.from({ length: 11 }, () => ({ a: rnd() * 2 * Math.PI, w: 0.03 + 0.1 * rnd(), s: 0.4 + 0.6 * rnd() }));
  const reach = rayed ? 6 : 2.4;

  // 坑缘一圈的平均高度与倾斜，坑面随原地形一起倾斜
  let h0 = 0;
  let tx = 0;
  let ty = 0;
  const RING = 16;
  for (let k = 0; k < RING; k++) {
    const a = (k / RING) * 2 * Math.PI;
    const qx = Math.floor((c.x + 1.05 * c.r * Math.cos(a)) / DX);
    const qy = clamp(Math.floor((c.y + 1.05 * c.r * Math.sin(a)) / DY), 0, TH - 1);
    const v = cv.z[qy * TW + (((qx % TW) + TW) % TW)]!;
    h0 += v / RING;
    tx += (2 * v * Math.cos(a)) / RING / (1.05 * c.r);
    ty += (2 * v * Math.sin(a)) / RING / (1.05 * c.r);
  }
  const erase = 0.55 + 0.4 * c.fresh;
  const edge = 1.02 + 0.12 * (1 - c.fresh);
  const glow = c.fresh ** 3;
  // 大坑多半年久，坑壁只剩斑驳的亮色
  const wall = (0.03 + 0.24 * c.fresh ** 2) * (1 - 0.45 * smoothstep(0.12, 0.4, c.r));
  eachPixel(c.x, c.y, reach * c.r, (i, dx, dy, d) => {
    let t = d / c.r;
    if (d > 1e-6) {
      // cos(kθ)、sin(kθ) 递推，省去逐像素的反三角
      const cs = dx / d;
      const sn = dy / d;
      let ck = cs;
      let sk = sn;
      let wob = 0;
      for (let k = 0; k < cosA.length; k++) {
        const nc = ck * cs - sk * sn;
        sk = sk * cs + ck * sn;
        ck = nc;
        wob += ck * cosA[k]! - sk * sinA[k]!;
      }
      t /= 1 + wob;
    }
    let prof: number;
    if (t < 1) {
      const f = t <= c.floor ? 0 : ((t - c.floor) / (1 - c.floor)) ** (c.floor > 0 ? 1.7 : 2.1);
      prof = lerp(-c.depth, c.rim, f) + c.peak * Math.exp(-((t / 0.13) ** 2));
    } else prof = c.rim * t ** -3.2 * (1 - smoothstep(1.7, 2.4, t));
    const w = erase * (1 - smoothstep(0.7, edge, t));
    cv.z[i]! += (h0 + 0.7 * (tx * dx + ty * dy) - cv.z[i]!) * w + prof;

    // 反照率：老坑几乎看不出来；新坑的坑壁与溅射露出未风化的岩石，格外亮
    let a = 0;
    if (t < 1.1) {
      cv.a[i]! *= 1 - 0.7 * erase * (1 - smoothstep(0.8, 1.05, t));
      a += wall * patchy(i) * smoothstep(Math.max(0.45, c.floor), 0.95, t) * (1 - smoothstep(0.98, 1.12, t));
      a += (0.12 * glow - 0.035) * (1 - smoothstep(0.3, 0.8, t));
      if (c.shade) a += c.shade * (1 - smoothstep(0.5, 1.0, t));
    }
    if (rayed) {
      const th = Math.atan2(dy, dx);
      let ray = 0;
      for (const q of rays) ray = Math.max(ray, q.s * Math.exp(-(((wrap180((th - q.a) / RAD) * RAD) / q.w) ** 2)));
      if (t >= 1) a += 0.26 * (1 - smoothstep(2, reach, t)) * (0.7 * Math.exp(-(t - 1) * 1.1) + 0.55 * ray * Math.exp(-(t - 1) * 0.35));
    } else if (t >= 1) a += 0.17 * glow * Math.exp(-(t - 1) * 1.9) * (1 - smoothstep(1.7, 2.4, t));
    cv.a[i]! += a;
  });
}

/** 半径与年龄 → 坑的几何，取自 Pike (1977) 对月球新鲜坑的统计；age 越大越浅越圆钝。 */
function craterShape(r: number, age: number): Omit<Crater, 'x' | 'y'> {
  const D = 2 * r * KM_PER_UNIT;
  const simple = D < 15;
  const depth = simple ? 0.196 * D ** 1.01 : 1.044 * D ** 0.301;
  const rim = simple ? 0.036 * D ** 1.014 : 0.236 * D ** 0.399;
  // 只有几个像素宽的坑按实测数据的分辨率削浅，否则会比真实地形"更锐"
  const soft = smoothstep(0, 10, r / DX) * 0.62 + 0.38;
  const worn = soft * (1 - 0.72 * age);
  return {
    r,
    depth: ((depth - rim) * worn) / KM_PER_UNIT,
    rim: (rim * soft * (1 - 0.75 * age)) / KM_PER_UNIT,
    peak: D > 35 && age < 0.6 ? (0.28 * depth) / KM_PER_UNIT : 0,
    floor: simple ? 0 : Math.min(0.7, 0.187 * D ** 0.249) * (1 - 0.3 * age) * smoothstep(12, 40, D),
    fresh: 1 - age,
  };
}

/**
 * 永昼峰：一道略弯的主脊加几条支脊，脊线明亮。高度取各脊剖面的最大值，交汇处自然成峰。
 */
function stampRidge(cv: Canvas, x: number, y: number, height: number, rnd: () => number, rough: (x: number, y: number) => number): void {
  const tilt = (rnd() - 0.5) * 1.3;
  const bend = (rnd() < 0.5 ? -1 : 1) * (0.18 + 0.2 * rnd());
  // 每条脊：起点沿主脊的位置、方向、长度、相对高度
  const spurs = [-0.42, -0.14, 0.16, 0.44].map((u, k) => ({
    u: u + 0.08 * (rnd() - 0.5),
    a: (k % 2 ? 1 : -1) * (0.95 + 0.5 * rnd()),
    len: 0.42 + 0.22 * rnd(),
    h: 0.62 + 0.2 * rnd(),
  }));
  const ca = Math.cos(tilt);
  const sa = Math.sin(tilt);
  const crest = (across: number, along: number, len: number, half: number): number => {
    const e = along < 0 ? -along * 1.6 : along / len;
    return e >= 1 ? 0 : Math.max(0, 1 - Math.abs(across) / (half * (1 - 0.55 * e))) ** 1.25 * (1 - e * e * 0.75);
  };
  eachPixel(x, y, 1.05, (i, dx, dy, d) => {
    const n = rough(x + dx, y + dy);
    const u = dx * ca + dy * sa + 0.05 * n;
    const v0 = -dx * sa + dy * ca;
    const v = v0 - bend * (u * u - 0.25) + 0.07 * n;
    let h = Math.max(crest(v, u, 0.86, 0.46), crest(v, -u, 0.86, 0.46));
    for (const s of spurs) {
      const px = u - s.u;
      const py = v0 - bend * (s.u * s.u - 0.25) + 0.05 * n;
      const along = px * Math.cos(s.a) + py * Math.sin(s.a);
      const across = -px * Math.sin(s.a) + py * Math.cos(s.a) + 0.05 * n;
      h = Math.max(h, s.h * crest(across, along, s.len, 0.32));
    }
    const w = 1 - smoothstep(0.75, 1.05, d);
    // 山麓垫高一点，整块地都比四周高
    cv.z[i]! += height * w * (0.8 * h * (0.86 + 0.14 * n) + 0.2 * (1 - smoothstep(0.2, 1, d)));
    cv.a[i]! += w * (0.34 * h ** 1.15 + 0.05 * (1 - smoothstep(0.3, 1, d)));
  });
}

/**
 * 两极的程序化地形：在地图空间里按幂律坑径分布重新"轰击"一遍，并把格子类型刻进地貌——
 * 永夜坑是又深又暗的坑，永昼峰是亮脊；极区的坑底格连成洼地，山脊格连成山系。
 */
function polarTerrain(terrain: string): Canvas {
  const cv: Canvas = { z: new Float32Array(TN), a: new Float32Array(TN) };
  const rnd = stream('craters');
  const octaves = [48, 96, 192, 384, 768, 1536].map((n) => noise(`rough/${n}`, n));
  const mottle = [96, 192, 384, 768, 1300].map((n) => noise(`mottle/${n}`, n));
  // 每层取两张不同格距的噪声相加，山脊线（零点）才不会落在网格上
  const ridgeOct = [110, 220, 440, 880].map((n) => [noise(`ridge/${n}`, n), noise(`ridge/${n}b`, Math.round(n * 1.27))] as const);
  const fbm = (oct: ((x: number, y: number) => number)[], x: number, y: number, gain: number): number => {
    let s = 0;
    let a = 1;
    for (const f of oct) {
      s += a * f(x, y);
      a *= gain;
    }
    return s;
  };
  /** 脊状多重分形，0..1，尖锐的线条是山脊 */
  const ridged = (x: number, y: number): number => {
    let s = 0;
    let a = 0.6;
    let prev = 1;
    for (const [f, g] of ridgeOct) {
      const v = (1 - Math.min(1, 1.25 * Math.abs(f(x, y) + g(x, y)))) ** 2;
      s += a * v * prev;
      prev = 0.35 + 0.65 * v;
      a *= 0.5;
    }
    return Math.min(1, s * 1.1);
  };
  // 坑壁亮色的斑驳程度，0..2
  const patches = [noise('patch/a', 420), noise('patch/b', 1100)] as const;
  const patchy = (i: number): number => {
    const x = ((i % TW) + 0.5) * DX;
    const y = (Math.floor(i / TW) + 0.5) * DY;
    return clamp(1 + 1.3 * patches[0](x, y) + 1.1 * patches[1](x, y), 0, 2.2);
  };
  const crowd = noise('crowd', 24);
  const wander = noise('wander', 80);
  const tiles = Array.from({ length: N }, (_, i) => i).filter((i) => Math.abs(latOf(i)) > 71);
  const wrapDx = (a: number, b: number): number => {
    const d = Math.abs(a - b);
    return Math.min(d, WORLD_W - d);
  };

  for (const north of [true, false]) {
    const y0 = north ? 0 : yOfLat(-60);
    const y1 = north ? yOfLat(60) : WORLD_H;
    const mine = tiles.filter((t) => latOf(t) > 0 === north);
    const special = mine.filter((t) => terrain[t] === 'p' || terrain[t] === 'e');

    // 洼地与山系的权重场：每格一个软窗，相邻同类的窗之和约为 1，于是连成一片而不是一个个圆
    const low = new Float32Array(TN);
    const high = new Float32Array(TN);
    for (const t of mine) {
      const field = terrain[t] === 'b' ? low : terrain[t] === 'r' ? high : null;
      if (field) eachPixel(cx(t), cy(t), 1.35, (i, dx, dy, d) => {
        field[i]! += 1 - smoothstep(0.55, 1.18, d + 0.22 * wander(cx(t) + dx, cy(t) + dy));
      });
    }

    for (let py = Math.floor(y0 / DY); py < Math.min(TH, Math.ceil(y1 / DY)); py++)
      for (let px = 0; px < TW; px++) {
        const x = (px + 0.5) * DX;
        const y = (py + 0.5) * DY;
        const i = py * TW + px;
        cv.z[i] = (0.55 * fbm(octaves, x, y, 0.52)) / KM_PER_UNIT;
        cv.a[i] = 0.034 * fbm(mottle, x, y, 1.05);
      }

    // 幂律：半径大于 R 的坑每单位面积 DENSITY * R^-SLOPE 个，密度再随低频噪声疏密起伏
    const DENSITY = 0.04;
    const SLOPE = 1.72;
    const R0 = 0.024;
    const R1 = 0.8;
    const n = Math.round(DENSITY * (R0 ** -SLOPE - R1 ** -SLOPE) * WORLD_W * (y1 - y0));
    const list: (Crater & { key: number })[] = [];
    for (let k = 0; k < n; k++) {
      const r = (R0 ** -SLOPE - rnd() * (R0 ** -SLOPE - R1 ** -SLOPE)) ** (-1 / SLOPE);
      const x = rnd() * WORLD_W;
      const y = lerp(y0, y1, rnd());
      // 绝大多数是老坑；个别极年轻的带辐射纹，像缩小的第谷
      const age = r > 0.05 && rnd() < 0.003 ? 0.01 : rnd() ** 0.5;
      const key = r * (0.5 + rnd());
      if (rnd() > 0.72 + 0.6 * crowd(x, y)) continue;
      // 不许后来的坑砸坏永夜坑与永昼峰，免得画面和格子类型打架
      if (special.some((t) => Math.hypot(wrapDx(cx(t), x), cy(t) - y) < 0.78 + (r > 0.06 ? 0.9 * r : 0))) continue;
      list.push({ x, y, key, ...craterShape(r, age) });
    }
    // 先大后小；洼地与山系插在大坑之后、小坑之前，这样它们也会带上后来的坑
    list.sort((a, b) => b.key - a.key);
    let k = 0;
    for (; k < list.length && list[k]!.r > 0.2; k++) stampCrater(cv, list[k]!, rnd, patchy);
    for (let i = Math.floor(y0 / DY) * TW; i < Math.min(TN, Math.ceil(y1 / DY) * TW); i++) {
      const lo = Math.min(1, low[i]!);
      const hi = Math.min(1, high[i]!);
      if (lo) {
        cv.z[i] = cv.z[i]! * (1 - 0.6 * lo) - (2.6 * lo) / KM_PER_UNIT;
        cv.a[i]! -= 0.07 * lo;
      }
      if (hi) {
        const q = ridged(((i % TW) + 0.5) * DX, (Math.floor(i / TW) + 0.5) * DY);
        cv.z[i]! += (3.6 * hi * (0.3 + 0.7 * q)) / KM_PER_UNIT;
        cv.a[i]! += 0.1 * hi * (q - 0.35);
      }
    }
    for (; k < list.length; k++) stampCrater(cv, list[k]!, rnd, patchy);
    // 真实影像里到处是比像素还小的坑，看上去是一粒粒亮点与暗斑
    for (let q = Math.round(220 * WORLD_W * (y1 - y0)); q > 0; q--) {
      const glow = rnd() < 0.45 ? -0.07 * rnd() : 0.02 + 0.38 * rnd() ** 7;
      const r = (0.6 + 1.0 * rnd()) * DX;
      eachPixel(rnd() * WORLD_W, lerp(y0, y1, rnd()), 2.5 * r, (i, _dx, _dy, d) => {
        cv.a[i]! += glow * Math.exp(-((d / r) ** 2));
      });
    }
    for (const pass of ['p', 'e'])
      for (const t of special) {
        if (terrain[t] !== pass) continue;
        const x = cx(t) + (rnd() - 0.5) * 0.1;
        const y = cy(t) + (rnd() - 0.5) * 0.08;
        if (pass === 'e') stampRidge(cv, x, y, 7.5 / KM_PER_UNIT, rnd, (u, v) => fbm(octaves.slice(2), u, v, 0.6));
        else stampCrater(cv, {
          x, y, r: 0.69 + 0.07 * rnd(), depth: 8 / KM_PER_UNIT, rim: 2.2 / KM_PER_UNIT, peak: 0.7 / KM_PER_UNIT, floor: 0.42, fresh: 0.8, shade: -0.42,
        }, rnd, patchy);
      }
  }
  return cv;
}

// ═════════════════════════ 贴图：合成 ═════════════════════════

/** 未压缩的合成结果；rgb 为交错的 sRGB 编码值 0..1，其余为地图空间里的正切 */
export interface Maps {
  w: number;
  h: number;
  rgb: Float32Array;
  slopeX: Float32Array;
  slopeY: Float32Array;
  horizonE: Float32Array;
  horizonW: Float32Array;
}

/**
 * 影像调色。LROC 彩色影像为看清细节整体提得很亮、颜色差异又极淡：
 * 亮度减去一个底以拉开月海与高地，再放大色度，让静海（富钛）偏蓝、雨海北部与冷海（贫钛）偏褐看得出来。
 */
function grade(rgb: Float32Array): void {
  const lum = new Float32Array(TN);
  for (let i = 0; i < TN; i++) lum[i] = 0.2126 * rgb[i * 3]! + 0.7152 * rgb[i * 3 + 1]! + 0.0722 * rgb[i * 3 + 2]!;
  const soft = blurMap(lum, 7);
  // 高地平均略偏暖；把它当作中性，高地才是斜长岩该有的灰白。色差只在月海里充分放大
  const NEUTRAL = [0.0085, -0.0013, -0.012];
  for (let i = 0; i < TN; i++) {
    const l = lum[i]!;
    const base = 1.12 * l - 0.262 + 0.45 * (l - soft[i]!);
    // 暗部、亮部各加一点肩，避免死黑与过曝
    const v = base < 0.2 ? 0.2 * Math.exp((base - 0.2) / 0.2) : base > 0.74 ? 0.74 + 0.2 * (1 - Math.exp(-(base - 0.74) / 0.2)) : base;
    const sat = lerp(2.7, 1.5, smoothstep(0.52, 0.74, soft[i]!));
    for (let k = 0; k < 3; k++) rgb[i * 3 + k] = clamp(v + sat * (rgb[i * 3 + k]! - l - NEUTRAL[k]!), 0, 1);
  }
}

const FRESH_TINT = [-0.12, 0, 0.16];

/** 某纬度带上逐经度的平均颜色（沿经度再平滑约 6 个世界单位）与整圈平均 */
function ringColor(low: readonly Float32Array[], lat0: number, lat1: number): { px: Float32Array[]; mean: number[] } {
  const y0 = Math.floor(yOfLat(lat1) / DY);
  const y1 = Math.ceil(yOfLat(lat0) / DY);
  const R = Math.round(3 / DX);
  const px = low.map((ch) => {
    const line = Float32Array.from({ length: TW }, (_, x) => {
      let s = 0;
      for (let y = y0; y < y1; y++) s += ch[y * TW + x]!;
      return s / (y1 - y0);
    });
    const out = new Float32Array(TW);
    let s = 0;
    for (let i = -R; i <= R; i++) s += line[(i + TW) % TW]!;
    for (let x = 0; x < TW; x++) {
      out[x] = s / (2 * R + 1);
      s += line[(x + R + 1) % TW]! - line[(x - R + TW) % TW]!;
    }
    return out;
  });
  return { px, mean: px.map((l) => sum(l) / TW) };
}

/** 重投影、调色、混入极区地形，再求坡度与地平线（编码前的浮点结果） */
export function composeMaps(raw: Raw, terrain: string): Maps {
  const z = reproject(raw.elev, 1 / 3, 1 / 3);
  for (let i = 0; i < TN; i++) z[i]! /= KM_PER_UNIT;
  const rgb = new Float32Array(TN * 3);
  for (let k = 0; k < 3; k++) {
    const { px, w, h } = raw.color;
    const ch = reproject({ px: Float32Array.from({ length: w * h }, (_, i) => px[i * 3 + k]! / 65535), w, h }, 0, 0.5);
    for (let i = 0; i < TN; i++) rgb[i * 3 + k] = ch[i]!;
  }
  grade(rgb);

  // 极区混合。低频共用真实数据，高频按等功率交叉淡化（sqrt 权重），混合带里起伏不会变弱
  const polar = polarTerrain(terrain);
  const edge = noise('blend', 48);
  const lowZ = blurMap(z, 34);
  const plane = (k: number): Float32Array => Float32Array.from({ length: TN }, (_, i) => rgb[i * 3 + k]!);
  const low = [0, 1, 2].map((k) => blurMap(plane(k), 26));
  // 影像在两极附近换了数据源，亮度与色调都有台阶：极区底色改由 54°~62° 一圈的平均颜色向两极延伸，
  // 越靠近极点越趋于整圈平均（所有经线在那里汇合）
  const north = ringColor(low, 54, 62);
  const south = ringColor(low, -62, -54);
  for (let y = 0; y < TH; y++) {
    const wy = (y + 0.5) * DY;
    const slat = latOfY(wy);
    const lat = Math.abs(slat);
    if (lat < BLEND_COLOR[0] - 2) continue;
    const ring = slat > 0 ? north : south;
    const pole = smoothstep(70, 86, lat);
    for (let x = 0; x < TW; x++) {
      const i = y * TW + x;
      const la = lat + 1.8 * edge((x + 0.5) * DX, wy);
      const mz = smoothstep(BLEND_ELEV[0], BLEND_ELEV[1], la);
      if (mz > 0) z[i] = lowZ[i]! + Math.sqrt(1 - mz) * (z[i]! - lowZ[i]!) + Math.sqrt(mz) * polar.z[i]!;
      const mc = smoothstep(BLEND_COLOR[0], BLEND_COLOR[1], la);
      if (mc <= 0) continue;
      const a = Math.sqrt(mc) * polar.a[i]!;
      for (let k = 0; k < 3; k++) {
        const base = lerp(low[k]![i]!, lerp(ring.px[k]![x]!, ring.mean[k]!, 0.6 * pole), 0.85 * mc);
        // 新翻出来的岩石略偏蓝，与真实影像里的亮斑一致
        rgb[i * 3 + k] = clamp(base * (1 + a * (1 + (a > 0 ? FRESH_TINT[k]! : 0))) + Math.sqrt(1 - mc) * (rgb[i * 3 + k]! - low[k]![i]!), 0, 1);
      }
    }
  }

  const slopeX = new Float32Array(TN);
  const slopeY = new Float32Array(TN);
  for (let y = 0; y < TH; y++) {
    const up = Math.max(0, y - 1);
    const dn = Math.min(TH - 1, y + 1);
    for (let x = 0; x < TW; x++) {
      slopeX[y * TW + x] = (z[y * TW + ((x + 1) % TW)]! - z[y * TW + ((x + TW - 1) % TW)]!) / (2 * DX);
      slopeY[y * TW + x] = (z[dn * TW + x]! - z[up * TW + x]!) / ((dn - up) * DY);
    }
  }
  return { w: TW, h: TH, rgb, slopeX, slopeY, horizonE: horizon(z, true), horizonW: horizon(z, false) };
}

/**
 * 地平线：每个像素向东（或向西）看出去，遮挡物的最大仰角正切，扣除月面弯曲，最小为 0。
 *
 * 令 w(X) = z(X) - X²/2R，则从 x 望 X 的仰角正切恰为 (w(X) - w(x)) / (X - x) + x/R，
 * 于是问题变成"从 x 向右侧点集的上凸包作切线"，用单调栈从右往左扫一遍即得精确解，与距离无关。
 * 东西循环：把一行接成两份，先扫过第二份作铺垫，只记录第一份的结果。
 */
function horizon(z: Float32Array, east: boolean): Float32Array {
  const R = MOON_KM / KM_PER_UNIT;
  const out = new Float32Array(TN);
  const hx = new Float64Array(2 * TW);
  const hw = new Float64Array(2 * TW);
  for (let y = 0; y < TH; y++) {
    let top = 0;
    for (let k = 2 * TW - 1; k >= 0; k--) {
      const i = y * TW + (east ? k % TW : TW - 1 - (k % TW));
      const X = k * DX;
      const w = z[i]! - (X * X) / (2 * R);
      while (top > 1 && (hw[top - 1]! - w) * (hx[top - 2]! - X) <= (hw[top - 2]! - w) * (hx[top - 1]! - X)) top--;
      if (k < TW) out[i] = Math.max(0, (hw[top - 1]! - w) / (hx[top - 1]! - X) + X / R);
      hx[top] = X;
      hw[top++] = w;
    }
  }
  return out;
}

// ═════════════════════════ 编码与输出 ═════════════════════════

/** 坡度与地平线的满量程（正切值）。超出者截断，约占万分之一，全在极陡的坑壁上 */
const SLOPE_MAX = 0.5;
const HORIZON_MAX = 0.6;

/** 带符号平方根编码：128 恰为零，小坡度分到更多的灰阶，月海里的皱脊才不会被量化吃掉 */
const encodeSlope = (v: number): number => Math.round(128 + 127 * Math.sign(v) * Math.sqrt(Math.min(1, Math.abs(v) / SLOPE_MAX)));
const encodeHorizon = (v: number): number => Math.round(255 * Math.sqrt(Math.min(1, v / HORIZON_MAX)));

type Relief = MoonData['relief'];
type TextureMeta = Relief['textures']['albedo'];

/** 按面积平均缩小（在线性的物理量上平均，之后才编码） */
function shrink(src: Float32Array, w: number): Raster {
  const h = Math.round((TH * w) / TW);
  if (w === TW) return { px: src, w, h };
  const axis = (n: number, m: number): { at: number; w: number[] }[] =>
    Array.from({ length: n }, (_, i) => {
      const a = (i * m) / n;
      const b = ((i + 1) * m) / n;
      const at = Math.floor(a);
      return { at, w: Array.from({ length: Math.min(m, Math.ceil(b)) - at }, (_, k) => (Math.min(at + k + 1, b) - Math.max(at + k, a)) / (b - a)) };
    });
  const xs = axis(w, TW);
  const mid = new Float32Array(w * TH);
  for (let y = 0; y < TH; y++)
    for (let x = 0; x < w; x++) {
      const c = xs[x]!;
      let s = 0;
      for (let k = 0; k < c.w.length; k++) s += c.w[k]! * src[y * TW + c.at + k]!;
      mid[y * w + x] = s;
    }
  const px = new Float32Array(w * h);
  axis(h, TH).forEach((c, y) => {
    for (let k = 0; k < c.w.length; k++) for (let x = 0; x < w; x++) px[y * w + x]! += c.w[k]! * mid[(c.at + k) * w + x]!;
  });
  return { px, w, h };
}

/**
 * 写出五张贴图。灰度数据存成真正单通道的 JPEG（没有色度平面，也就没有色度抽样串扰）；
 * 量化表用平坦表：数据贴图要的是数值误差小，不是看着顺眼，同体积下均方误差比默认表低约一成。
 */
async function writeTextures(m: Maps): Promise<Relief> {
  await mkdir(OUT_ASSETS, { recursive: true });
  const gray = async (file: string, src: Float32Array, w: number, quality: number, enc: (v: number) => number): Promise<TextureMeta> => {
    const t = shrink(src, w);
    await sharp(Uint8Array.from(t.px, enc), { raw: { width: t.w, height: t.h, channels: 1 } })
      .toColourspace('b-w')
      .jpeg({ quality, mozjpeg: true, quantisationTable: 1 })
      .toFile(path.join(OUT_ASSETS, file));
    return { file, w: t.w, h: t.h };
  };
  const albedo = 'moon-albedo.webp';
  await sharp(Uint8Array.from(m.rgb, (v) => Math.round(v * 255)), { raw: { width: m.w, height: m.h, channels: 3 } })
    .webp({ quality: 66, effort: 6 })
    .toFile(path.join(OUT_ASSETS, albedo));
  return {
    kmPerUnit: +KM_PER_UNIT.toFixed(3),
    slopeMax: SLOPE_MAX,
    horizonMax: HORIZON_MAX,
    textures: {
      albedo: { file: albedo, w: m.w, h: m.h },
      slopeX: await gray('moon-slope-x.jpg', m.slopeX, 3072, 27, encodeSlope),
      slopeY: await gray('moon-slope-y.jpg', m.slopeY, 3072, 27, encodeSlope),
      horizonE: await gray('moon-horizon-e.jpg', m.horizonE, 2560, 25, encodeHorizon),
      horizonW: await gray('moon-horizon-w.jpg', m.horizonW, 2560, 25, encodeHorizon),
    },
  };
}

/** 每个顶层键一行、对象数组每个元素一行，方便对比两次生成的差异 */
function stringify(o: object): string {
  const rows = Object.entries(o).map(([k, v]) => {
    const list = Array.isArray(v) && typeof v[0] === 'object';
    return `  ${JSON.stringify(k)}: ${list ? `[\n${v.map((e) => `    ${JSON.stringify(e)}`).join(',\n')}\n  ]` : JSON.stringify(v)}`;
  });
  return `{\n${rows.join(',\n')}\n}\n`;
}

const tally = (s: string): string =>
  [...new Set(s)].sort().map((c) => `${c}=${[...s].filter((v) => v === c).length}`).join(' ');

async function main(): Promise<void> {
  const sites = await loadSites();
  const raw = await loadRaw();
  crossCheck(sites, raw.names);
  const tiles = buildTiles(raw, sites);
  console.log(`terrain: ${tally(tiles.terrain)}`);
  console.log(`resource: ${tally(tiles.resource)} (${tiles.filler.length} placed as balance filler)`);
  for (const [k, t] of Object.entries(tiles.starts))
    console.log(`start ${k}: tile ${t} (${latOf(t).toFixed(1)}, ${lonOf(t).toFixed(1)}) terrain ${tiles.terrain[t]}`);
  const relief = await writeTextures(composeMaps(raw, tiles.terrain));
  await mkdir(path.dirname(OUT_JSON), { recursive: true });
  await writeFile(OUT_JSON, stringify({ ...tiles, relief } satisfies MoonData));
  let total = 0;
  for (const t of Object.values(relief.textures)) {
    const { size } = await stat(path.join(OUT_ASSETS, t.file));
    total += size;
    console.log(`${t.file}: ${t.w}x${t.h}, ${(size / 1000).toFixed(0)} kB`);
  }
  console.log(`textures total: ${(total / 1e6).toFixed(2)} MB; moon.json: ${((await stat(OUT_JSON)).size / 1000).toFixed(0)} kB`);
}

if (import.meta.main) await main();
