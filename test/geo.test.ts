import { test } from 'node:test';
import assert from 'node:assert/strict';
import { N, W, H, WORLD_W, WORLD_H, NEIGHBORS, cx, cy, tileAt, dist, within, latOf, lonOf, latOfY, yOfLat, tileAtLatLon, idx, step, dcol } from '../src/geo.ts';
import { Camera } from '../src/render/camera.ts';

test('格子中心反查得到自身', () => {
  for (let i = 0; i < N; i++) assert.equal(tileAt(cx(i), cy(i)), i);
});

test('格子内任意点（内切圆内）都反查到该格', () => {
  for (let i = 0; i < N; i++)
    for (let k = 0; k < 12; k++) {
      const a = (k / 12) * 2 * Math.PI;
      assert.equal(tileAt(cx(i) + 0.84 * Math.cos(a), cy(i) + 0.84 * Math.sin(a)), i);
    }
});

test('世界坐标在东西方向上循环', () => {
  for (let i = 0; i < N; i += 7) {
    assert.equal(tileAt(cx(i) + WORLD_W, cy(i)), i);
    assert.equal(tileAt(cx(i) - WORLD_W, cy(i)), i);
  }
});

test('邻接对称，内部格六邻、南北边缘格四邻', () => {
  for (let i = 0; i < N; i++) {
    for (const n of NEIGHBORS[i]!) assert.ok(NEIGHBORS[n]!.includes(i));
    const edge = i < W || i >= N - W;
    assert.equal(NEIGHBORS[i]!.length, edge ? 4 : 6);
    for (const n of NEIGHBORS[i]!) assert.equal(dist(i, n), 1);
  }
});

test('相反方向走一步回到原地', () => {
  for (let i = W; i < N - W; i++) for (let d = 0; d < 6; d++) assert.equal(step(step(i, d), (d + 3) % 6), i);
});

test('距离与广搜一致', () => {
  for (const a of [idx(0, 0), idx(47, 13), idx(24, 29), idx(5, 14)]) {
    const d = new Map([[a, 0]]);
    let ring = [a];
    while (ring.length) {
      const nx: number[] = [];
      for (const x of ring) for (const y of NEIGHBORS[x]!) if (!d.has(y)) { d.set(y, d.get(x)! + 1); nx.push(y); }
      ring = nx;
    }
    for (let b = 0; b < N; b++) assert.equal(dist(a, b), d.get(b), `dist ${a}->${b}`);
  }
  assert.equal(within(idx(10, 10), 2).length, 19);
});

test('纬度映射可逆、单调，极区至少三行在 72° 以外', () => {
  for (let lat = -89.5; lat <= 89.5; lat += 0.5) assert.ok(Math.abs(latOfY(yOfLat(lat)) - lat) < 1e-6);
  for (let r = 1; r < H; r++) assert.ok(latOf(idx(0, r)) < latOf(idx(0, r - 1)));
  assert.ok(latOf(idx(0, 3)) > 72);
  assert.ok(yOfLat(90) > -1e-9 && yOfLat(-90) < WORLD_H + 1e-9);
});

test('真实地点落在预期的格子附近', () => {
  const t = tileAtLatLon(0.67, 23.47);
  assert.ok(Math.abs(lonOf(t) - 23.47) < 7.5 && Math.abs(latOf(t) - 0.67) < 8);
  assert.equal(dcol(idx(47, 0), idx(1, 0)), 2);
  assert.equal(dcol(idx(1, 0), idx(47, 0)), -2);
});

test('镜头：帧的时间戳比起飞早几毫秒，也不往反方向抖；到点停在目标上，东西走近路', () => {
  for (const dur of [420, 1]) {
    const cam = new Camera();
    cam.resize(1200, 800);
    cam.flyTo(idx(2, 15), 0, { dur: 1 });
    cam.tick(10);
    const from = cam.x;
    cam.flyTo(idx(46, 15), 1000, { dur });
    cam.tick(985);
    assert.equal(cam.x, from);
    cam.tick(1000 + dur);
    assert.equal(cam.moving, false);
    assert.ok(Math.abs(cam.tileToScreen(idx(46, 15))[0] - 600) < 1e-6);
    // 从第 2 列到第 46 列，往西过缝只有四列
    assert.ok(Math.min(Math.abs(cam.x - from), WORLD_W - Math.abs(cam.x - from)) < 4.6 * (WORLD_W / W));
  }
});
