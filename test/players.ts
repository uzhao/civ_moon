/**
 * 模拟玩家：六种打法各写成一段脚本代打，另外三家照常由电脑来，看每种打法赢得了几成。
 *
 * 改了战力、造价、科技这类数值就跑一遍，和 docs/design.md 里记着的比一比：哪条路忽然好走了，哪条走不通了。
 *
 *   pnpm balance                      每种打法、每个部族各打 12 局「当空」
 *   pnpm balance 48 1 2001 rush ring  依次是局数、难度、起始种子、只看哪几种打法
 *
 * 代打用的就是电脑自己的头脑 src/ai/brain.ts，只在几件大事上改听打法的，见那里的 Style。规则改了，它们跟着变，不用另外维护。
 * 脚本比人笨，胜率只能横向比，不能当成真人的胜率。
 * 有一类改动它们看不大出来：造兵按写死的次序，从强往弱挑头一种造得出的，掷石手排在最后。把这样的便宜兵改强很多，胜率也几乎不动，得自己上手打一局。
 */
import { isMainThread } from 'node:worker_threads';
import { DIFFICULTY, RULES, TERRAIN, TRIBES, UNIT } from '../src/content.ts';
import { dist } from '../src/geo.ts';
import { bestSite, think, type Run, type Style } from '../src/ai/brain.ts';
import type { BuildItem, City, Civ, GameState, TribeId, Unit, UnitType, VictoryKind } from '../src/types.ts';
import {
  act, attackable, buildOptions, canRest, citiesOf, cityAt, endTurn, explorePaths, frozen, hostile, isLit, isMilitary, isNearSide, newGame, odds,
  terrainAt, unitById, unitsOf, visibleTo, type Option,
} from '../src/engine/index.ts';
import { serve, spread, whole } from './pool.ts';

export interface Player extends Style {
  /** 照常思考之前、之后，还要亲手办的事 */
  before?: (s: GameState, me: Civ, run: Run) => void;
  after?: (s: GameState, me: Civ, run: Run) => void;
}

/** 六种打法。每开一局现做一份，好各记各的事 */
export const PLAYERS = {
  /** 什么都沾一点：和电脑一样想，有人提议就答应。大概像头几回玩的人 */
  average: (): Player => ({}),

  /** 只管铺城：哪里还能建城就往哪里去，守军够用就行，别的一概照常 */
  wide: (): Player => ({
    goal: 'ring',
    doctrines: ['sunchasers', 'guilds', 'silentschool', 'lampbearers'],
    cities: () => 40,
    build(s, me, c) {
      const mine = citiesOf(s, me.id);
      if (army(s, me).length < 1 + mine.length / 3) return null;
      const settlers = unitsOf(s, me.id).filter((u) => u.type === 'settler').length + mine.filter((x) => x.item?.k === 'unit' && x.item.id === 'settler').length;
      return settlers < 4 && c.pop >= 2 && s.turn < 80 && bestSite(s, me, c.tile) >= 0 ? { k: 'unit', id: 'settler' } : null;
    },
  }),

  /** 一心合环：一路铺城，早早架起光路，和谁都交好 */
  ring: (): Player => ({
    goal: 'ring',
    techs: ['coldweld', 'moss', 'relay', 'icecut', 'listen', 'mirror', 'gnomon', 'sinter'],
    doctrines: ['sunchasers', 'guilds', 'greatworks', 'lampbearers'],
    cities: (s) => Math.min(16, 2 + Math.floor(s.turn / 4)),
    diplomacy: befriend,
  }),

  /**
   * 一心奔蓝：抄最短的科技路，多观星；后半局挑一座最能产的城当船坞，先把料攒着，科技一到就开工。
   * 它不会排日程，守峰、望星用它几乎赢不了：一个船赶不出来，一个造好时正是自家的夜里，光凑不够。路是走得通的，电脑就赢过。
   */
  ark: (): Player => {
    let dock = -1;
    return {
      goal: 'ark',
      techs: [
        'moss', 'coldweld', 'relay', 'gnomon', 'mirror', 'fiber', 'sinter', 'valve', 'airlock', 'pyrolysis', 'flywheel', 'alcable', 'thorium', 'rail',
        'titanium', 'massdriver', 'hull',
      ],
      doctrines: ['mirrorpriests', 'vigilants', 'silentschool', 'bluegazers'],
      cities: (s) => Math.min(11, 2 + Math.floor(s.turn / 5)),
      diplomacy: befriend,
      build(s, me, c) {
        const can = options(s, c);
        if (me.techs.length < 6 || can.has('ark') || can.has('massdriver') || army(s, me).length < citiesOf(s, me.id).length * 0.8) return null;
        return (can.get('gnomontower') ?? can.get('comphall'))?.item ?? null;
      },
      after(s, me, run) {
        for (const c of citiesOf(s, me.id)) if (c.pop >= 5 && !isLit(s, c.tile)) run({ t: 'focus', city: c.id, focus: 'sci' });
        if (s.turn < RULES.lastTurn / 2 || me.arkBuilt) return;
        const mine = citiesOf(s, me.id);
        const c = mine.find((x) => x.id === dock) ?? mine.sort((a, b) => b.last.prod + b.pop - (a.last.prod + a.pop))[0];
        if (!c) return;
        dock = c.id;
        run({ t: 'focus', city: c.id, focus: c.pop < 6 ? 'water' : 'prod' });
        const can = options(s, c);
        const early = s.turn < RULES.signalTurn - 10 ? ['railworks', 'pyrotower', 'heliostat', 'anvil', 'fiberworks', 'deephome'].find((id) => can.has(id)) : undefined;
        // 换项目不清零：没有要紧的可造，就挂着最贵的那项，一直造不完，料就一直攒着
        const hoard = [...can.values()].filter((o) => o.item.k !== 'link' && o.cost > c.stock + c.last.prod * 1.6 + 2).sort((a, b) => b.cost - a.cost)[0];
        const want = can.get('ark') ?? can.get('massdriver') ?? can.get(early ?? '') ?? hoard;
        if (want) run({ t: 'build', city: c.id, item: want.item });
      },
    };
  },

  /** 专走大静默：和三家都结盟，按时送光。临近着陆，蒙上自己正面的城，再请盟友熄灯 */
  hush: (): Player => {
    const veil: BuildItem = { k: 'project', id: 'conceal' };
    const time = RULES.lastTurn - 18;
    const bare = (s: GameState, me: Civ): City[] => (s.turn < time ? [] : citiesOf(s, me.id).filter((c) => isNearSide(c.tile) && !c.concealed));
    return {
      goal: 'ark',
      techs: [
        'moss', 'coldweld', 'icecut', 'gnomon', 'mirror', 'relay', 'listen', 'fiber', 'sinter', 'valve', 'airlock', 'pyrolysis', 'flywheel', 'deposit', 'radio',
        'thorium', 'conceal',
      ],
      doctrines: ['mirrorpriests', 'vigilants', 'daynightleague', 'lampdimmers'],
      diplomacy(s, me, run) {
        for (const { civ: o, war, covenant } of neighbors(s, me)) {
          if (war) {
            run({ t: 'peace', civ: o.id });
            continue;
          }
          if (!covenant && !run({ t: 'covenant', civ: o.id })) {
            run({ t: 'gift', civ: o.id });
            run({ t: 'covenant', civ: o.id });
          }
          if (covenant && o.attitude[me.id]! < 10) run({ t: 'gift', civ: o.id });
          if (s.turn >= RULES.lastTurn - 8) run({ t: 'hush', civ: o.id });
        }
      },
      // 只造便宜的，不碰投射器和奔蓝舟：动静大了，盟友会毁约
      build(s, _me, c) {
        if (s.turn <= 40) return null;
        const cheap = [...options(s, c).values()].filter((o) => o.item.k === 'building' && o.item.id !== 'massdriver').sort((a, b) => a.cost - b.cost)[0];
        return cheap?.item ?? { k: 'project', id: 'stargaze' };
      },
      before(s, me, run) {
        for (const c of bare(s, me)) run({ t: 'build', city: c.id, item: veil });
      },
      after(s, me, run) {
        for (const c of bare(s, me)) if (c.item?.k === 'project' && c.item.id === 'conceal') run({ t: 'rush', city: c.id });
      },
    };
  },

  /** 抢首都：头一个月日攒兵，一解禁就开战，从最近的首都打起 */
  rush: (): Player => ({
    goal: 'conquest',
    techs: ['coldweld', 'moss', 'mirror', 'fiber', 'gnomon', 'relay', 'listen', 'flywheel', 'sinter', 'pyrolysis', 'valve', 'rail'],
    doctrines: ['nightraiders', 'sunchasers'],
    diplomacy: () => {},
    build(s, me, c) {
      const can = options(s, c);
      if (can.has('anvil')) return can.get('anvil')!.item;
      const mine = army(s, me);
      if (mine.length >= citiesOf(s, me.id).length + 4 + Math.floor(s.turn / 12)) return null;
      const fighters = (['titanguard', 'railgun', 'flywheelcar', 'leaper', 'ironguard', 'slinger'] as UnitType[]).filter((id) => can.has(id));
      // 远程的过了半，就先补近战
      const enough = mine.filter(ranged).length * 2 > mine.length;
      const id = fighters.find((x) => !UNIT[x].ranged || !enough || fighters.length === 1);
      return id ? { k: 'unit', id } : null;
    },
    before: storm,
  }),
} satisfies Record<string, () => Player>;

// ───────── 几种打法都用得上的 ─────────

/** 这座城眼下造得了什么，按名字取；光路不在内 */
const options = (s: GameState, c: City): Map<string, Option> =>
  new Map(buildOptions(s, c).flatMap((o) => (o.why || o.item.k === 'link' ? [] : [[o.item.id, o] as const])));
const army = (s: GameState, me: Civ): Unit[] => unitsOf(s, me.id).filter((u) => isMilitary(u) && u.type !== 'scout');
const ranged = (u: Unit): boolean => !!UNIT[u.type].ranged;
/** 见过面、还在的各家，以及和我们的关系 */
const neighbors = (s: GameState, me: Civ): { civ: Civ; war: boolean; covenant: boolean }[] =>
  s.civs.flatMap((civ) => {
    const r = s.relations[me.id]![civ.id]!;
    return civ.id !== me.id && civ.alive && r.met ? [{ civ, war: r.war, covenant: r.covenant }] : [];
  });
/** 打着的讲和，没结盟的结盟；人家不肯，前半局就先送光 */
function befriend(s: GameState, me: Civ, run: Run): void {
  for (const { civ: o, war, covenant } of neighbors(s, me)) {
    if (war) run({ t: 'peace', civ: o.id });
    else if (!covenant && !run({ t: 'covenant', civ: o.id }) && s.turn < 60) run({ t: 'gift', civ: o.id });
  }
}

// ───────── 抢首都的指挥 ─────────

/** 凑够几支就动手 */
const PACK = 4;

/** 先在敌都三格外集结，凑够了当回合宣战、扑上去。远程的先打，近战的收尾 */
function storm(s: GameState, me: Civ, run: Run): void {
  const home = s.cities.find((c) => c.capitalOf === me.id);
  if (!home) return;
  // 四个首都的位置每局都一样，玩过几局的人都记得，所以不管测绘过没有
  const goal = s.cities.filter((c) => c.capitalOf >= 0 && c.capitalOf !== me.id && c.civ !== me.id).sort((a, b) => dist(a.tile, home.tile) - dist(b.tile, home.tile))[0];
  if (!goal) return;
  const force = strikers(s, me).sort((a, b) => Number(ranged(b)) - Number(ranged(a)) || b.hp - a.hp);
  const ready = force.filter((u) => dist(u.tile, goal.tile) <= 5 && !frozen(u)).length >= PACK;
  if (!hostile(s, me.id, goal.civ) && ready && s.turn > RULES.truce) {
    run({ t: 'break', civ: goal.civ });
    run({ t: 'war', civ: goal.civ });
  }
  /** 走到离敌都 near 到 far 格的地方去 */
  const go = (u: Unit, near: number, far: number): void => {
    const t = stand(s, u, goal.tile, near, far);
    if (t >= 0 && t !== u.tile) run({ t: 'move', unit: u.id, to: t });
  };
  if (!hostile(s, me.id, goal.civ)) {
    for (const u of force) go(u, 3, 3);
    return;
  }
  // 走两遍：前头的打完腾出地方，后头的才挤得上来
  for (const again of [false, true])
    for (const { id } of force) {
      const u = unitById(s, id);
      if (!u || u.mp <= 0 || hit(s, u, goal, run)) continue;
      // 伤重的近战先别往前凑
      if (u.hp < 40 && !ranged(u) && !again) continue;
      go(u, 1, UNIT[u.type].range ?? 1);
      const v = unitById(s, id);
      if (v) hit(s, v, goal, run);
    }
}

/** 能派出去的：开战以后，每座到手的首都留一支最近的看家 */
function strikers(s: GameState, me: Civ): Unit[] {
  const all = army(s, me);
  if (s.turn <= RULES.truce + 1) return all;
  const stay = new Set<number>();
  for (const c of citiesOf(s, me.id).filter((x) => x.capitalOf >= 0)) {
    const [guard] = all.filter((u) => !stay.has(u.id) && dist(u.tile, c.tile) <= 4).sort((a, b) => dist(a.tile, c.tile) - dist(b.tile, c.tile) || UNIT[a.type].cost - UNIT[b.type].cost);
    if (guard) stay.add(guard.id);
  }
  return all.filter((u) => !stay.has(u.id));
}

/** 离目标 near 到 far 格之间最快能到的落脚点，有掩护的优先；去不成返回 -1 */
function stand(s: GameState, u: Unit, goal: number, near: number, far: number): number {
  const seen = visibleTo(s, u.civ);
  let [best, least] = [-1, Infinity];
  for (const [t, p] of explorePaths(s, u, { maxTurns: 12, fog: true })) {
    const d = dist(t, goal);
    if (d < near || !canRest(s, u, t, seen)) continue;
    const v = Math.max(0, d - far) * 12 + p.turns * 3 - TERRAIN[terrainAt(s, t)].def * 4;
    if (v < least) [best, least] = [t, v];
  }
  return best;
}

/** 够得着的里头挑最划算的打；首都优先，能一脚踏进去的最优先 */
function hit(s: GameState, u: Unit, goal: City, run: Run): boolean {
  if (u.mp <= 0) return false;
  let [best, most] = [-1, 0];
  for (const t of attackable(s, u)) {
    const o = odds(s, u, t);
    const c = cityAt(s, t);
    // 城只剩一口气，远程的再打也进不去
    if (!o || (c && ranged(u) && c.hp <= 2)) continue;
    let v = o.deal - o.take * 0.8 + (o.kills ? 40 : 0);
    if (t === goal.tile) v += 25;
    if (o.take >= u.hp && !o.kills) v -= 70;
    if (c && !ranged(u) && o.kills) v += 200;
    if (v > most) [best, most] = [t, v];
  }
  return best >= 0 && run({ t: 'attack', unit: u.id, to: best });
}

// ───────── 对局 ─────────

export type PlayerName = keyof typeof PLAYERS;
interface Job { name: PlayerName; tribe: TribeId; difficulty: number; seed: number }
interface Result { won: boolean; kind: VictoryKind; turn: number }

/** 代打一回合，不含结束回合。有人提议，一概答应 */
export function takeTurn(s: GameState, p: Player): void {
  const me = s.civs[s.human]!;
  const run: Run = (a) => act(s, me.id, a).ok;
  for (const o of s.offers.filter((x) => x.to === me.id)) run({ t: 'answer', from: o.from, yes: true });
  p.before?.(s, me, run);
  think(s, me.id, [], p);
  p.after?.(s, me, run);
}

function play({ name, tribe, difficulty, seed }: Job): Result {
  const s = newGame({ tribe, difficulty, seed });
  const p = PLAYERS[name]();
  while (!s.winner) {
    takeTurn(s, p);
    if (!s.winner) endTurn(s);
  }
  return { won: s.winner.civ === s.human, kind: s.winner.kind, turn: s.winner.turn };
}

async function main([games = '12', difficulty = '1', seed = '1', ...names]: string[]): Promise<void> {
  const all = Object.keys(PLAYERS) as PlayerName[];
  const picked = names.length ? (names as PlayerName[]) : all;
  if (picked.some((n) => !all.includes(n)) || !whole(games, 1) || !whole(difficulty) || !DIFFICULTY[+difficulty] || !whole(seed)) {
    console.error(`usage: pnpm balance [games per tribe] [difficulty 0-2] [first seed] [${all.join(' | ')} ...]`);
    process.exit(2);
  }
  const jobs = picked.flatMap((name) => TRIBES.flatMap((tribe) => Array.from({ length: +games }, (_, i): Job => ({ name, tribe, difficulty: +difficulty, seed: +seed + i }))));
  const t0 = Date.now();
  const show = process.stderr.isTTY ? (n: number): void => void process.stderr.write(n < jobs.length ? `\r${n}/${jobs.length} games` : '\r\x1b[K') : undefined;
  const results = await spread<Job, Result>(import.meta.filename, jobs, show);

  const each = +games * TRIBES.length;
  const percent = (l: Result[]): string => `${Math.round((100 * l.filter((r) => r.won).length) / l.length)}%`;
  const row = (...cells: string[]): void => console.log(cells.map((c, i) => (i ? c.padStart(i > 1 ? 7 : 6) : c.padEnd(9))).join('').trimEnd());
  console.log(`${each} games per strategy, difficulty ${difficulty}, seeds ${seed}-${+seed + +games - 1}, ${((Date.now() - t0) / 1000).toFixed(0)}s\n`);
  row('', 'won', ...TRIBES, '  how it was won, median turn');
  for (const name of picked) {
    const mine = results.filter((_, i) => jobs[i]!.name === name);
    const how = Object.entries(Object.groupBy(mine.filter((r) => r.won), (r) => r.kind)).map(([k, l]) => [k, l.map((r) => r.turn).sort((a, b) => a - b)] as const).sort((a, b) => b[1].length - a[1].length);
    row(name, percent(mine), ...TRIBES.map((t) => percent(mine.filter((_, i) => i >= TRIBES.indexOf(t) * +games && i < (TRIBES.indexOf(t) + 1) * +games))), `  ${how.map(([k, l]) => `${k} ${l.length} (T${l[l.length >> 1]})`).join(', ') || '-'}`);
  }
  // 两个胜率各有各的运气，差出两倍标准差才算数。单看一个部族，局数少，差得更多
  const luck = (n: number): number => Math.min(100, Math.round(200 * Math.sqrt((2 * 0.3 * 0.7) / n)));
  console.log(`\nTwo runs can differ by ${luck(each)} points in the first column and by ${luck(+games)} in a tribe's column by luck alone.`);
}

if (import.meta.filename === process.argv[1]) {
  if (isMainThread) await main(process.argv.slice(2));
  else serve(play);
}
