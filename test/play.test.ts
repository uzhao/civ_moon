/** 电脑互搏整局跑完，逐回合核对不变量。单独成篇，好与别的测试同时跑。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES } from '../src/content.ts';
import { endTurn, newGame, scoreOf } from '../src/engine/index.ts';
import { invariants } from './sim.ts';

for (const [d, seed] of [[0, 3], [1, 4], [2, 5]] as const)
  test(`电脑互搏一局不出错（难度 ${d}）`, () => {
    const s = newGame({ tribe: null, difficulty: d, seed });
    while (!s.winner) {
      endTurn(s);
      assert.deepEqual(invariants(s), [], `turn ${s.turn}`);
    }
    assert.ok(s.turn <= RULES.lastTurn);
    assert.ok(scoreOf(s, s.winner.civ) > 0);
  });
