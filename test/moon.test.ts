/**
 * 月面数据：既要对得上真实的月球，也要让四个部族都开得了局。
 * 大部分用例只读 moon.json 与贴图；data/raw 在本地时，再拿原始数据逐条复核。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import {
  H, N, NEIGHBORS, W, WORLD_H, WORLD_W, cx, cy, dist, idx, latOf, latOfY, lonOf, rowOf, tileAtLatLon, within, xOfLon, yOfLat,
} from '../src/geo.ts';
import { RULES } from '../src/content.ts';
import { MOON, decodeHorizon, decodeSlope, type TextureName } from '../src/data/moon.ts';
import { buildTiles, loadRaw, loadSites, parseGazetteer } from '../tools/build-moon.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const GAZETTEER = path.join(ROOT, 'data/raw/moon_names.zip');
const hasRaw = ['moon_names.zip', 'ldem_16_uint.tif', 'lroc_color_16bit_srgb_4k.tif', 'lpgrs_high1_elem_abundance_2deg.tab']
  .every((f) => existsSync(path.join(ROOT, 'data/raw', f)));

/** IAU 地名（USGS Gazetteer）：名称、北纬、东经、直径公里 */
const IAU: [name: string, lat: number, lon: number, km: number][] = [
  ['Copernicus', 9.62, -20.08, 96], ['Tycho', -43.3, -11.22, 85], ['Aristarchus', 23.73, -47.49, 40],
  ['Kepler', 8.12, -38.01, 29], ['Plato', 51.62, -9.38, 101], ['Tsiolkovskiy', -20.38, 128.97, 184],
  ['Clavius', -58.62, -14.73, 231], ['Theophilus', -11.45, 26.28, 99], ['Langrenus', -8.86, 61.04, 132],
  ['Petavius', -25.39, 60.78, 184], ['Korolev', -4.19, -157.41, 423], ['Hertzsprung', 1.37, -128.66, 536],
  ['Mendeleev', 5.38, 141.17, 325], ['King', 4.96, 120.49, 76], ['Shackleton', -89.67, 129.78, 21],
  ['Peary', 88.63, 24.4, 79], ['Hermite', 86.17, -93.32, 109], ['Cabeus', -85.33, -42.13, 101],
];
const MARIA: [name: string, lat: number, lon: number][] = [
  ['Imbrium', 34.72, -14.91], ['Serenitatis', 27.29, 18.36], ['Tranquillitatis', 8.35, 30.83], ['Crisium', 16.18, 59.1],
  ['Fecunditatis', -7.83, 53.67], ['Nectaris', -15.19, 34.6], ['Humorum', -24.48, -38.57], ['Nubium', -20.59, -17.29],
  ['Procellarum', 20.67, -56.68], ['Frigoris', 57.59, -0.01], ['Moscoviense', 27.28, 148.12],
];
const RANGES: [name: string, lat: number, lon: number][] = [
  ['Apenninus', 19.87, 0.03], ['Caucasus', 37.52, 9.93], ['Jura', 47.49, -36.11], ['Haemus', 17.11, 12.03],
];

const RAD = Math.PI / 180;
const all = Array.from({ length: N }, (_, i) => i);
const { terrain, resource, elev, tio2, th, starts, landmarks, resourceSites, filler } = MOON;
const land = (c: string): number[] => all.filter((i) => terrain[i] === c);
const has = (c: string): number[] => all.filter((i) => resource[i] === c);
const mean = (a: readonly number[]): number => a.reduce((s, v) => s + v, 0) / a.length;
const median = (a: readonly number[]): number => [...a].sort((x, y) => x - y)[a.length >> 1]!;
const near = (i: number): boolean => Math.abs(lonOf(i)) < 90;
const between = (v: number, lo: number, hi: number, what: string): void =>
  assert.ok(v >= lo && v <= hi, `${what}: ${v} is outside ${lo}..${hi}`);
/** 球面角距（度） */
const arc = (la1: number, lo1: number, la2: number, lo2: number): number => {
  const h = Math.sin(((la2 - la1) * RAD) / 2) ** 2
    + Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.sin(((lo2 - lo1) * RAD) / 2) ** 2;
  return (2 * Math.asin(Math.min(1, Math.sqrt(h)))) / RAD;
};
const KM_PER_DEG = (1737.4 * Math.PI) / 180;
/** 该格比周围两圈的平均高出多少（公里） */
const rise = (i: number): number => {
  const ring = within(i, 2).filter((j) => j !== i);
  return (elev[i]! - mean(ring.map((j) => elev[j]!))) / 10;
};

test('字段长度、字符集与数值范围', () => {
  assert.deepEqual([MOON.w, MOON.h], [W, H]);
  assert.match(terrain, new RegExp(`^[mhrbpe]{${N}}$`));
  assert.match(resource, new RegExp(`^[.ilavtfgTK]{${N}}$`));
  for (const [name, a, lo, hi] of [['elev', elev, -92, 108], ['tio2', tio2, 0, 140], ['th', th, 0, 130]] as const) {
    assert.equal(a.length, N, name);
    for (const v of a) assert.ok(Number.isInteger(v) && v >= lo && v <= hi, `${name}: unexpected value ${v}`);
  }
  assert.deepEqual(Object.keys(starts).sort(), ['far', 'proc', 'south', 'tranq']);
});

// ───────────────────────── 地形 ─────────────────────────

test('月海占比与真实月球相当：正面近三成，背面几乎没有', () => {
  // 上下各行在球面上的真实面积不同，按立体角加权
  const area = all.map((i) => Math.sin(latOfY(Math.max(0, cy(i) - 0.75)) * RAD) - Math.sin(latOfY(Math.min(WORLD_H, cy(i) + 0.75)) * RAD));
  const share = (among: number[]): number =>
    (100 * among.reduce((s, i) => s + (terrain[i] === 'm' ? area[i]! : 0), 0)) / among.reduce((s, i) => s + area[i]!, 0);
  between(share(all), 13, 20, 'mare share of the Moon');
  between(share(all.filter(near)), 27, 36, 'mare share of the near side');
  between(share(all.filter((i) => !near(i))), 0.5, 4, 'mare share of the far side');
});

test('有名字的月海与山脉都在原位', () => {
  const around = (lat: number, lon: number, c: string): boolean => within(tileAtLatLon(lat, lon), 1).some((j) => terrain[j] === c);
  for (const [name, lat, lon] of MARIA) assert.ok(around(lat, lon, 'm'), `no mare tile at Mare ${name}`);
  for (const [name, lat, lon] of RANGES) assert.ok(around(lat, lon, 'r'), `no ridge tile at Montes ${name}`);
  for (const [name, lat, lon] of IAU.slice(9, 13)) assert.ok(!around(lat, lon, 'm'), `unexpected mare next to ${name}`);
});

test('山脊与坑底的数量合适，而且确实一高一低', () => {
  between((100 * land('r').length) / N, 12, 16, 'ridge percentage');
  between((100 * land('b').length) / N, 8, 14, 'basin floor percentage');
  assert.ok(median(land('r').map(rise)) > 0.3, 'ridges should stand above their surroundings');
  assert.ok(median(land('b').map(rise)) < -0.5, 'basin floors should lie below their surroundings');
  assert.ok(median(land('m').map((i) => elev[i]!)) < median(land('h').map((i) => elev[i]!)) - 5, 'maria should be lower than highlands');
});

test('同类地形成片，不是椒盐噪声', () => {
  for (const [c, least] of [['m', 0.6], ['h', 0.7], ['r', 0.3], ['b', 0.3]] as const) {
    const own = land(c);
    const same = mean(own.map((i) => mean(NEIGHBORS[i]!.map((j) => (terrain[j] === c ? 1 : 0)))));
    assert.ok(same > least, `${c}: only ${same.toFixed(2)} of neighbours match`);
  }
});

test('永夜坑与永昼峰只在两极，南北各有几处', () => {
  for (const north of [true, false]) {
    const cap = all.filter((i) => (north ? rowOf(i) : H - 1 - rowOf(i)) < 3);
    const side = north ? 'north' : 'south';
    between(cap.filter((i) => terrain[i] === 'p').length, 6, 9, `${side} shadowed craters`);
    between(cap.filter((i) => terrain[i] === 'e').length, 4, 6, `${side} peaks of light`);
  }
  for (const i of [...land('p'), ...land('e')]) assert.ok(Math.abs(latOf(i)) > 77, `tile ${i} is too far from the pole`);
});

test('高程没有南北或东西颠倒：最高点与最低点在该在的地方', () => {
  const top = all.reduce((a, b) => (elev[b]! > elev[a]! ? b : a));
  const low = all.reduce((a, b) => (elev[b]! < elev[a]! ? b : a));
  // 月球最高点在科罗廖夫坑以北，最低点在南极-艾特肯盆地的安东尼亚迪坑内
  assert.ok(arc(latOf(top), lonOf(top), 5.4, -158.6) < 12, `highest tile ${top}`);
  assert.ok(arc(latOf(low), lonOf(low), -70.4, -172.5) < 12, `lowest tile ${low}`);
});

// ───────────────────────── 资源 ─────────────────────────

test('钛铁矿在钛多的月海，克里普岩在钍多的地方', () => {
  // 背面补的两处是虚构的，不参与核对
  const made = new Set(filler);
  const T = has('T').filter((i) => !made.has(i));
  between(T.length, 14, 18, 'ilmenite tiles');
  for (const i of T) assert.equal(terrain[i], 'm', `ilmenite outside the maria at ${i}`);
  const ti = median(T.map((i) => tio2[i]!));
  const mare = median(land('m').map((i) => tio2[i]!));
  assert.ok(ti >= 1.4 * mare, `median TiO2 ${ti} vs mare ${mare}`);
  assert.ok(T.filter((i) => arc(latOf(i), lonOf(i), 8.35, 30.83) < 15).length >= 2, 'Mare Tranquillitatis should hold ilmenite');

  const K = has('K');
  between(K.length, 12, 16, 'KREEP tiles');
  assert.ok(median(K.map((i) => th[i]!)) >= 3 * median(th), 'KREEP tiles should be rich in thorium');
  assert.ok(K.filter((i) => arc(latOf(i), lonOf(i), 20, -30) < 50).length >= K.length / 2, 'most KREEP belongs to the Procellarum terrane');
  assert.ok(K.some((i) => arc(latOf(i), lonOf(i), 61.1, 99.5) < 8), 'no KREEP at Compton-Belkovich');
  const spa = K.filter((i) => arc(latOf(i), lonOf(i), -53, -169) < 36);
  between(spa.length, 1, 2, 'KREEP tiles in the South Pole-Aitken basin');

  for (const [name, list] of [['ilmenite', T], ['KREEP', K]] as const)
    for (const a of list) for (const b of list) assert.ok(a === b || dist(a, b) >= 2, `${name} tiles ${a} and ${b} touch`);
});

test('水冰只在永夜坑里，且大部分永夜坑都有', () => {
  for (const i of has('i')) assert.equal(terrain[i], 'p');
  assert.ok(has('i').length >= 0.6 * land('p').length, `${has('i').length} of ${land('p').length} shadowed craters hold ice`);
  for (const i of land('p')) assert.ok('.i'.includes(resource[i]!), `unexpected resource in shadowed crater ${i}`);
});

test('熔岩管、裂隙、陨铁与玻璃要么有真实出处，要么记在补点里', () => {
  const real = new Map(resourceSites.map((r) => [r.tile, r]));
  assert.equal(real.size, resourceSites.length, 'two sites share a tile');
  for (const r of resourceSites) {
    assert.equal(resource[r.tile], r.res, `site ${r.id}`);
    assert.ok(dist(r.tile, tileAtLatLon(r.lat, r.lon)) <= 3, `${r.id} is too far from its real position`);
  }
  // 冲突让位只该是少数
  assert.ok(resourceSites.filter((r) => dist(r.tile, tileAtLatLon(r.lat, r.lon)) <= 1).length >= 0.9 * resourceSites.length);
  const extra = new Set(filler);
  for (const i of all) {
    if (resource[i] === 'T') assert.ok(!real.has(i), `stray record for tile ${i}`);
    else if (!'tvfg'.includes(resource[i]!)) assert.ok(!real.has(i) && !extra.has(i), `stray record for tile ${i}`);
    else assert.ok(real.has(i) !== extra.has(i), `tile ${i} needs exactly one record`);
  }
  for (const i of has('t')) assert.ok(real.has(i), 'lava tubes must be real');
  for (const c of 'fg') between(has(c).length, 16, Math.max(20, resourceSites.filter((r) => r.res === c).length), `count of ${c}`);
});

test('虚构生物数量合适；任何 6×6 区域都不至于一无所有', () => {
  between(has('l').length, 36, 55, 'moss tiles');
  between(has('a').length, 15, 26, 'gas gourd tiles');
  for (let r0 = 0; r0 + 6 <= H; r0++)
    for (let c0 = 0; c0 < W; c0++) {
      let found = false;
      for (let r = r0; r < r0 + 6; r++) for (let c = c0; c < c0 + 6; c++) found ||= resource[idx(c, r)] !== '.';
      assert.ok(found, `empty 6x6 window at column ${c0}, row ${r0}`);
    }
});

// ───────────────────────── 起点与地标 ─────────────────────────

test('四个部族的起点都能建城，周围有水有矿', () => {
  for (const [who, at] of Object.entries(starts)) {
    assert.notEqual(terrain[at], 'p', who);
    const ring = within(at, 2).map((j) => resource[j]!);
    assert.ok(ring.filter((c) => 'il'.includes(c)).length >= 2, `${who} lacks water`);
    assert.ok(ring.some((c) => 'fgTK'.includes(c)), `${who} lacks minerals`);
    for (const [other, b] of Object.entries(starts)) assert.ok(who === other || dist(at, b) >= 8, `${who} starts next to ${other}`);
  }
});

test('每个部族八格之内都有钛铁矿，否则造不出质量投射器', () => {
  for (const [who, at] of Object.entries(starts)) assert.ok(within(at, 8).some((j) => resource[j] === 'T'), `${who} lacks ilmenite`);
});

test('起点各在其真实的家乡', () => {
  const landing = tileAtLatLon(RULES.landing.lat, RULES.landing.lon);
  assert.equal(terrain[starts.tranq], 'm');
  assert.ok(arc(latOf(starts.tranq), lonOf(starts.tranq), 8, 28) < 10, 'tranq should start in southwestern Mare Tranquillitatis');
  assert.notEqual(starts.tranq, landing, 'the first city must not sit on the Apollo 11 landing tile');
  assert.ok(dist(starts.tranq, landing) <= 3);

  assert.ok(dist(starts.proc, tileAtLatLon(14.09, -56.77)) <= 2, 'proc should start in the Marius Hills');
  assert.ok(rowOf(starts.south) >= H - 3);
  const beside = NEIGHBORS[starts.south]!.map((j) => terrain[j]);
  assert.ok(beside.includes('p') && beside.includes('e'), 'south should touch both eternal night and eternal light');

  assert.equal(starts.far, tileAtLatLon(-20.4, 129));
  assert.equal(terrain[starts.far], 'b');
  assert.ok(within(starts.far, 2).some((j) => resource[j] === 'v'), 'far needs a geothermal vent');
});

test('地标落在 IAU 坐标所在的格子，一格一个', () => {
  assert.ok(landmarks.length > 0);
  assert.equal(new Set(landmarks.map((l) => l.id)).size, landmarks.length);
  assert.equal(new Set(landmarks.map((l) => l.tile)).size, landmarks.length);
  const iau = new Map(IAU.map((r) => [r[0], r]));
  for (const l of landmarks) {
    assert.ok(dist(l.tile, tileAtLatLon(l.lat, l.lon)) <= 1, `${l.id} landed on the wrong tile`);
    const known = iau.get(l.en);
    if (known) assert.ok(arc(l.lat, l.lon, known[1], known[2]) <= Math.max(0.5, known[3] / 2 / KM_PER_DEG), `${l.id} is not at ${known}`);
  }
});

test('地标与资源地点同名者，坐标与完整 IAU 地名表一致', { skip: !existsSync(GAZETTEER) && 'data/raw is not downloaded' }, () => {
  const names = new Map(parseGazetteer(readFileSync(GAZETTEER)).map((n) => [n.name.toLowerCase(), n]));
  for (const [name, lat, lon] of IAU) {
    const n = names.get(name.toLowerCase());
    assert.ok(n && arc(lat, lon, n.lat, n.lon) < 0.05, `test table disagrees with the gazetteer on ${name}`);
  }
  let matched = 0;
  for (const s of [...landmarks, ...resourceSites]) {
    const n = names.get(s.en.toLowerCase());
    if (!n) continue;
    matched++;
    const off = arc(s.lat, s.lon, n.lat, n.lon);
    assert.ok(off <= Math.max(0.5, n.km / 2 / KM_PER_DEG), `${s.id} is ${off.toFixed(1)} deg from IAU ${n.name}`);
  }
  assert.ok(matched >= 5, `only ${matched} sites matched an IAU name`);
});

test('moon.json 与 data/sites.json、原始数据同步，且可复现', { skip: !hasRaw && 'data/raw is not downloaded' }, async () => {
  const again = buildTiles(await loadRaw(), await loadSites());
  const { relief: _, ...stored } = MOON;
  assert.deepEqual(stored, again, 'moon.json is stale: run `pnpm data`');
});

// ───────────────────────── 贴图 ─────────────────────────

const NAMES: TextureName[] = ['albedo', 'slopeX', 'slopeY', 'horizonE', 'horizonW'];
const file = (k: TextureName): string => path.join(ROOT, 'src/assets', MOON.relief.textures[k].file);

/** 读成 [0,1] 的亮度，并给出按经纬度圆环扇区求平均的取样函数 */
async function open(k: TextureName): Promise<{ at: (x: number, y: number) => number }> {
  const { w } = MOON.relief.textures[k];
  const px = await sharp(file(k)).toColourspace('b-w').raw().toBuffer();
  const h = px.length / w;
  return {
    at: (x, y) => {
      const i = Math.floor(((((x / WORLD_W) % 1) + 1) % 1) * w);
      return px[Math.min(h - 1, Math.floor((y / WORLD_H) * h)) * w + i]! / 255;
    },
  };
}

test('五张贴图尺寸与清单一致，灰度图是真单通道，合计不超过 3.2 MB', async () => {
  let total = 0;
  for (const k of NAMES) {
    const want = MOON.relief.textures[k];
    const meta = await sharp(file(k)).metadata();
    assert.deepEqual([meta.width, meta.height], [want.w, want.h], k);
    assert.equal(meta.channels, k === 'albedo' ? 3 : 1, k);
    assert.ok(Math.abs(want.w / want.h / (WORLD_W / WORLD_H) - 1) < 0.002, `${k} aspect ratio`);
    total += statSync(file(k)).size;
  }
  assert.ok(total <= 3.2e6, `textures weigh ${total} bytes`);
});

test('解码函数：零点精确、正负对称、满幅等于上限', () => {
  const { slopeMax, horizonMax, kmPerUnit } = MOON.relief;
  assert.equal(decodeSlope(128 / 255), 0);
  assert.ok(Math.abs(decodeSlope(1) - slopeMax) < 1e-9);
  for (let i = 1; i < 128; i++) assert.ok(Math.abs(decodeSlope((128 + i) / 255) + decodeSlope((128 - i) / 255)) < 1e-9);
  assert.equal(decodeHorizon(0), 0);
  assert.ok(Math.abs(decodeHorizon(1) - horizonMax) < 1e-9);
  assert.ok(Math.abs(kmPerUnit - (2 * Math.PI * 1737.4) / WORLD_W) < 1e-3);
});

test('坡度与地平线的方向正确：大坑四壁都朝外升高，贴着哪面墙哪边的地平线就高', async () => {
  const [sx, sy, he, hw] = await Promise.all([open('slopeX'), open('slopeY'), open('horizonE'), open('horizonW')]);
  /** 坑内 0.5~0.95 倍半径、以 dir（0 东、90 南、180 西、270 北）为中心的扇区平均 */
  const wall = (lat: number, lon: number, km: number, dir: number, f: (x: number, y: number) => number): number => {
    const v: number[] = [];
    for (let q = 0.5; q <= 0.95; q += 0.05)
      for (let a = dir - 35; a <= dir + 35; a += 5) {
        const deg = (q * km) / 2 / KM_PER_DEG;
        const la = lat - deg * Math.sin(a * RAD);
        v.push(f(xOfLon(lon + (deg * Math.cos(a * RAD)) / Math.cos(lat * RAD)), yOfLat(la)));
      }
    return mean(v);
  };
  for (const [name, lat, lon, km] of IAU.filter((r) => ['Copernicus', 'Theophilus', 'Langrenus', 'Petavius', 'Tycho', 'King', 'Tsiolkovskiy'].includes(r[0]))) {
    const slope = (dir: number, t: { at: (x: number, y: number) => number }): number => wall(lat, lon, km, dir, (x, y) => decodeSlope(t.at(x, y)));
    assert.ok(slope(0, sx) > 0.01, `${name}: east wall should rise eastward`);
    assert.ok(slope(180, sx) < -0.01, `${name}: west wall should rise westward`);
    assert.ok(slope(90, sy) > 0.01, `${name}: south wall should rise southward`);
    assert.ok(slope(270, sy) < -0.01, `${name}: north wall should rise northward`);
    const look = (dir: number, t: { at: (x: number, y: number) => number }): number => wall(lat, lon, km, dir, (x, y) => decodeHorizon(t.at(x, y)));
    assert.ok(look(0, he) > look(0, hw), `${name}: at the east wall the eastern horizon should be higher`);
    assert.ok(look(180, hw) > look(180, he), `${name}: at the west wall the western horizon should be higher`);
  }
});

test('影像与格子对得上：月海暗、高地亮，永夜坑比永昼峰暗', async () => {
  const albedo = await open('albedo');
  const glow = (i: number, half: number): number => {
    const v: number[] = [];
    for (let dy = -half; dy <= half; dy += 0.1) for (let dx = -half; dx <= half; dx += 0.1) v.push(albedo.at(cx(i) + dx, cy(i) + dy));
    return mean(v);
  };
  const mare = land('m').map((i) => glow(i, 0.6));
  const highland = median(land('h').map((i) => glow(i, 0.6)));
  assert.ok(median(mare) < 0.75 * highland, `mare ${median(mare)} is not dark enough against highland ${highland}`);
  assert.ok(mare.filter((v) => v < highland).length > 0.95 * mare.length, 'mare tiles should sit on dark imagery');
  // 只量坑底与峰脊本身，避开明亮的坑缘
  const night = land('p').map((i) => glow(i, 0.3));
  const light = land('e').map((i) => glow(i, 0.3));
  assert.ok(Math.max(...night) < 0.7 * Math.min(...light), 'shadowed craters should be darker than peaks of light');
});
