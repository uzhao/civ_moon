/** 画出来的样子：地图上哪里亮、哪里黑、哪里走得到，都看得出来；小画布不是一块空白。只有这一篇真画，所以单放。 */
import { describe } from 'node:test';
import { capitalOf, isExplored, isLit, reachable, suggestSites, visibleTo } from '../../src/engine/index.ts';
import { N, NEIGHBORS, dist } from '../../src/geo.ts';
import type { GameState, Unit } from '../../src/types.ts';
import { SIZE, across, add, played, tidy, vacant, type Ui } from './page.ts';

const real = { prefs: { still: true }, draw: true };
/** 首都旁边站着一支还走得动的队伍，六面有一面是敌人 */
function front(type: Unit['type'] = 'slinger'): { s: GameState; walker: Unit; foe: Unit } {
  const s = tidy(played('tranq', 20));
  const beside = (tile: number): number[] => NEIGHBORS[tile]!.filter((t) => vacant(s, t));
  const walker = add(s, beside(capitalOf(s, s.human)!.tile).find((t) => beside(t).length > 2)!, { type });
  const foe = add(s, beside(walker.tile)[0]!, { civ: 1 });
  for (const [a, b] of [[s.human, 1], [1, s.human]] as const) Object.assign(s.relations[a]![b]!, { met: true, war: true });
  return { s, walker, foe };
}
/** 照一张相，看这几格各是什么颜色（红、绿、蓝，0～255）。整格取平均，格子上站着谁都不要紧 */
async function colors(ui: Ui, tiles: number[]): Promise<[number, number, number][]> {
  await ui.settle();
  const { at, r } = await ui.app.evaluate((a, tiles) => ({ at: tiles.map((t) => a.cam.tileToScreen(t) as [number, number]), r: a.cam.hexPx * 0.42 }), tiles);
  const shot = (await ui.page.screenshot()).toString('base64');
  return ui.page.evaluate(async ([shot, at, r]) => {
    const image = new Image();
    image.src = `data:image/png;base64,${shot}`;
    await image.decode();
    const g = Object.assign(document.createElement('canvas'), { width: innerWidth, height: innerHeight }).getContext('2d')!;
    g.drawImage(image, 0, 0);
    return at.map(([x, y]) => {
      const { data } = g.getImageData(x - r, y - r, 2 * r, 2 * r);
      const sum = [0, 0, 0];
      data.forEach((v, i) => { if (i % 4 < 3) sum[i % 4]! += (v * 4) / data.length; });
      return sum as [number, number, number];
    });
  }, [shot, at, r] as const);
}
const light = ([r, g, b]: readonly number[]): number => (r! + g! + b!) / 3;
/** 在屏幕当中这一片里、没被面板压着的格子，挑一个合适的 */
async function pick(ui: Ui, tiles: number[]): Promise<number> {
  for (const t of tiles) {
    const { x, y, clear } = await ui.where(t);
    if (clear && x > 40 && x < ui.size[0] - 40 && y > 40 && y < ui.size[1] - 40) return t;
  }
  await ui.ok(false, `None of these tiles is in sight: ${tiles.slice(0, 9)}`);
  return -1;
}

describe('画出来的样子', { concurrency: 3 }, () => {
  across('选中队伍，走得到的格子发亮，打得着的标红；选中拓荒队，推荐的城址泛着浅绿', [SIZE.laptop], real, async (ui) => {
    for (const type of ['slinger', 'settler'] as const) {
      const { s, walker, foe } = front(type);
      await ui.load(s);
      await ui.app.evaluate((a, id) => a.focusUnit(id), walker.id);
      await ui.settle();
      const reach = [...reachable(s, walker)].filter((t) => !s.cities.some((c) => c.tile === t));
      const sites = suggestSites(s, s.human, walker.tile);
      const tiles = [await pick(ui, reach.filter((t) => !sites.includes(t))), type === 'settler' ? await pick(ui, sites) : foe.tile, await pick(ui, [...Array(N).keys()].filter((t) => dist(t, walker.tile) === 4 && !sites.includes(t)))];
      const on = await colors(ui, tiles);
      await ui.app.evaluate((a) => a.pick({}));
      const off = await colors(ui, tiles);
      const [near, mark, far] = on.map((c, i) => c.map((v, k) => v - off[i]![k]!)) as [number[], number[], number[]];
      const seen = `within reach ${near.map(Math.round)}, marked ${mark.map(Math.round)}, out of reach ${far.map(Math.round)}`;
      await ui.ok(light(near) > 8 && Math.abs(light(far)) < 2, `The tiles a ${type} can go to do not stand out: ${seen}`);
      await ui.ok(type === 'settler' ? mark[1]! > mark[0]! + 8 : mark[0]! > mark[1]! + 20, `The ${type === 'settler' ? 'good site' : 'enemy in reach'} is not marked: ${seen}`);
    }
  });

  across('没测绘过的地方是黑的；太阳照不到的地方比照得到时暗', [SIZE.laptop], real, async (ui) => {
    const { s } = front();
    const me = s.civs[s.human]!;
    const home = capitalOf(s, s.human)!.tile;
    const around = [...Array(N).keys()].filter((t) => dist(t, home) < 12 && !s.cities.some((c) => c.tile === t)).sort((a, b) => dist(a, home) - dist(b, home));
    await ui.load(s);
    const blank = await pick(ui, around.filter((t) => [t, ...NEIGHBORS[t]!].every((x) => !isExplored(me, x))));
    const known = await pick(ui, around.filter((t) => [t, ...NEIGHBORS[t]!].every((x) => visibleTo(s, s.human)[x])));
    // 同一处，一回是白天，一回是黑夜
    const lit = async (want: boolean): Promise<[number, number]> => {
      const when = structuredClone(s);
      while (isLit(when, known) !== want || isLit(when, known, when.turn + 3) !== want || isLit(when, known, when.turn - 3) !== want) when.turn++;
      await ui.load(when);
      return (await colors(ui, [blank, known])).map(light) as [number, number];
    };
    const [day, night] = [await lit(true), await lit(false)];
    await ui.ok(day[1] > day[0] * 1.5, `Unexplored ground is as bright as the rest: ${day}`);
    await ui.ok(day[1] > night[1] * 1.25, `The same place is ${day[1]} by day and ${night[1]} by night`);
  });

  across('「网格」「产出」两个开关拨了就看得出来，拨回去还是原样', [SIZE.window], () => ({ save: front().s, ...real }), async (ui) => {
    const shot = (): Promise<Buffer> => ui.settle().then(() => ui.wait(250)).then(() => ui.page.screenshot({ clip: { x: 430, y: 220, width: 300, height: 260 } }));
    for (const k of ['grid', 'yields']) {
      const before = await shot();
      const flip = (): Promise<void> => ui.app.evaluate((a, k) => a.command('pref', k), k);
      await flip();
      await ui.ok(!before.equals(await shot()), `The switch for ${k} changes nothing on the map`);
      await flip();
      await ui.ok(before.equals(await shot()), `The map is not the same after the switch for ${k} went back`);
    }
  });

  across('晷盘、首领的肖像、队伍的立绘都画得出来', [SIZE.window], () => ({ save: front().s, hints: true, prefs: { still: true } }), async (ui) => {
    /** 画布上总共有几种颜色 */
    const paint = (q: string): Promise<number> => ui.page.$eval(q, (e) => {
      const c = e as HTMLCanvasElement;
      return new Set(new Uint32Array(c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.buffer)).size;
    });
    const seen: Record<string, number> = {};
    for (const q of ['#dial', '#hint canvas']) seen[q] = await paint(q);
    await ui.select();
    seen['#unit canvas'] = await paint('#unit canvas');
    await ui.app.evaluate((a) => a.command('open', 'diplo'));
    seen['#modal canvas'] = await paint('#modal canvas');
    await ui.ok(Object.values(seen).every((n) => n > 20), `Colours on each canvas: ${JSON.stringify(seen)}`);
  });
});
