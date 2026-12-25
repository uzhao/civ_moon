/** 太阳模型：既要自洽，也要对得上 1969 年真实的天。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { N, latOf, lonOf, tileAtLatLon, wrap180 } from '../src/geo.ts';
import { RULES } from '../src/content.ts';
import { dateOf, hourAngle, isEclipse, isNearSide, litTerrain, subLon, turnsToFlip } from '../src/engine/index.ts';
import type { GameState } from '../src/types.ts';

const rad = Math.PI / 180;

/** 低精度历表：太阳真黄经减去月球平黄经，得到日下点的月面经度（忽略天平动，误差约 1 度内） */
function realSubLon(d: Date): number {
  const T = (d.getTime() / 86400000 + 2440587.5 - 2451545) / 36525;
  const L0 = 280.46646 + 36000.76983 * T;
  const M = (357.52911 + 35999.05029 * T) * rad;
  const sun = L0 + 1.914602 * Math.sin(M) + 0.019993 * Math.sin(2 * M);
  const moon = 218.3164477 + 481267.88123421 * T;
  return wrap180(sun - moon - 180);
}

test('着陆时静海基地的太阳高度约 10.8 度，且正是上午', () => {
  const h = hourAngle(tileAtLatLon(RULES.landing.lat, RULES.landing.lon), RULES.lastTurn);
  assert.ok(h < 0);
  const alt = Math.asin(Math.cos(RULES.landing.lat * rad) * Math.cos((RULES.landing.lon - subLon(RULES.lastTurn)) * rad)) / rad;
  assert.ok(Math.abs(alt - 10.8) < 0.3, `altitude ${alt}`);
});

test('整局的日下点与真实历表相差不超过 3 度', () => {
  for (let t = 1; t <= RULES.lastTurn; t++) {
    const e = Math.abs(wrap180(subLon(t) - realSubLon(dateOf(t))));
    assert.ok(e < 3, `turn ${t} ${dateOf(t).toISOString()} off by ${e.toFixed(2)}`);
  }
});

test('第 1 回合是 1969 年 3 月 25 日，最后一回合是 7 月 20 日', () => {
  assert.equal(dateOf(1).toISOString().slice(0, 10), '1969-03-25');
  assert.equal(dateOf(RULES.lastTurn).toISOString().slice(0, 16), '1969-07-20T20:17');
});

test('太阳每回合西移 15 度，24 回合一圈', () => {
  for (let t = 1; t < 60; t++) {
    assert.ok(Math.abs(wrap180(subLon(t + 1) - subLon(t)) + 15) < 1e-9);
    assert.ok(Math.abs(wrap180(subLon(t + 24) - subLon(t))) < 1e-9);
  }
});

test('平地昼夜各 12 回合；山脊多亮两回合；永昼峰与永夜坑不变', () => {
  for (let i = 0; i < N; i += 7) {
    const count = (ter: string): number => {
      let n = 0;
      for (let t = 50; t < 74; t++) if (litTerrain(ter, i, t)) n++;
      return n;
    };
    assert.equal(count('m'), 12);
    assert.equal(count('r'), 14);
    assert.equal(count('e'), 24);
    assert.equal(count('p'), 0);
  }
});

test('日食只发生在满月时刻，且只影响正面', () => {
  for (const t of RULES.eclipses) {
    assert.ok(Math.abs(subLon(t)) < 8, `subLon ${subLon(t)}`);
    assert.ok(isEclipse(t));
    const near = tileAtLatLon(5, 10);
    const far = tileAtLatLon(5, 95);
    assert.ok(isNearSide(near) && !isNearSide(far));
    assert.equal(litTerrain('m', near, t), false);
    assert.equal(litTerrain('e', near, t), false);
    assert.equal(litTerrain('m', tileAtLatLon(0, 92), t), Math.abs(hourAngle(tileAtLatLon(0, 92), t)) < 90);
  }
});

test('turnsToFlip 与逐回合的受光判断一致', () => {
  const s = { terrain: 'mhrb'.repeat(N / 4), turn: 1 } as GameState;
  for (let i = 0; i < N; i += 5)
    for (const t of [1, 9, 40, 100]) {
      const k = turnsToFlip(s, i, t);
      const now = litTerrain(s.terrain[i]!, i, t);
      if (isEclipse(t)) continue;
      for (let j = 1; j < k; j++) if (!isEclipse(t + j)) assert.equal(litTerrain(s.terrain[i]!, i, t + j), now);
      if (!isEclipse(t + k)) assert.equal(litTerrain(s.terrain[i]!, i, t + k), !now);
    }
  assert.ok(Math.abs(latOf(0)) > 80 && lonOf(0) < -170);
});
