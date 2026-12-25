/**
 * 无头对局：全电脑互搏，用于平衡统计与不变量检查。换成人的几种打法来试，见 players.ts。
 * 用法：node test/sim.ts [局数=20] [难度=1] [起始种子=1] [--trace]
 */
import { isMainThread } from 'node:worker_threads';
import { newGame, endTurn, scoreOf, citiesOf, eraOf, ringStatus, gridsOf, capOf } from '../src/engine/index.ts';
import { DIFFICULTY, TRIBE } from '../src/content.ts';
import { N } from '../src/geo.ts';
import { WILD, type GameState } from '../src/types.ts';
import { serve, spread, whole } from './pool.ts';

export function invariants(s: GameState): string[] {
  const e: string[] = [];
  const cityIds = new Set(s.cities.map((c) => c.id));
  const seen = new Map<string, number>();
  for (const u of s.units) {
    if (u.tile < 0 || u.tile >= N) e.push(`unit ${u.id} off map`);
    if (!(u.hp > 0 && u.hp <= 100)) e.push(`unit ${u.id} hp ${u.hp}`);
    if (!Number.isFinite(u.mp) || u.mp < 0) e.push(`unit ${u.id} mp ${u.mp}`);
    const k = `${u.tile}:${u.type === 'settler' ? 'c' : 'm'}`;
    if (seen.has(k)) e.push(`stacked units at ${u.tile}: ${u.type}(${u.civ}) and #${seen.get(k)}`);
    seen.set(k, u.id);
    const c = s.cities.find((x) => x.tile === u.tile);
    if (c && c.civ !== u.civ) e.push(`unit ${u.id} civ ${u.civ} inside city of ${c.civ}`);
    if (u.civ !== WILD && !s.civs[u.civ]!.alive) e.push(`unit of dead civ ${u.civ}`);
  }
  for (const c of s.cities) {
    if (!(c.pop >= 1)) e.push(`city ${c.name} pop ${c.pop}`);
    if (!(c.energy >= -1e-6) || !Number.isFinite(c.energy)) e.push(`city ${c.name} energy ${c.energy}`);
    if (c.energy > capOf(s, c) + 40) e.push(`city ${c.name} over capacity ${c.energy}`);
    if (!Number.isFinite(c.water) || !Number.isFinite(c.stock) || c.stock < 0) e.push(`city ${c.name} stock ${c.stock} water ${c.water}`);
    if (!(c.hp > 0)) e.push(`city ${c.name} hp ${c.hp}`);
    if (new Set(c.buildings).size !== c.buildings.length) e.push(`city ${c.name} duplicate buildings`);
    if (c.worked.length > c.pop) e.push(`city ${c.name} works ${c.worked.length} tiles with pop ${c.pop}`);
    if (s.owner[c.tile] !== c.id) e.push(`city ${c.name} does not own its tile`);
  }
  s.owner.forEach((o, i) => o >= 0 && !cityIds.has(o) && e.push(`tile ${i} owned by missing city ${o}`));
  for (const l of s.links) if (!cityIds.has(l.a) || !cityIds.has(l.b)) e.push(`link ${l.id} dangling`);
  for (const c of s.civs) if (!Number.isFinite(c.insight) || c.insight < -1e-6) e.push(`civ ${c.id} insight ${c.insight}`);
  for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
    const x = s.relations[a]![b]!, y = s.relations[b]![a]!;
    if (x.war !== y.war || x.covenant !== y.covenant || x.met !== y.met) e.push(`relation ${a}-${b} asymmetric`);
    if (x.war && x.covenant) e.push(`relation ${a}-${b} war and covenant`);
  }
  return e;
}

interface Job { seed: number; difficulty: number; trace: boolean }
interface Result { civ: string; kind: string; turn: number; lines: string[] }

function play({ seed, difficulty, trace }: Job): Result {
  const s = newGame({ tribe: null, difficulty, seed });
  const lines: string[] = [];
  while (!s.winner) {
    endTurn(s);
    const e = invariants(s);
    if (e.length) throw new Error(`seed ${seed} turn ${s.turn}: ${e.slice(0, 6).join(' | ')}`);
    if (trace && s.turn % 24 === 0)
      lines.push(`t${s.turn} ` + s.civs.map((c) => `${TRIBE[c.tribe].name} ${c.alive ? `c${citiesOf(s, c.id).length} p${citiesOf(s, c.id).reduce((n, x) => n + x.pop, 0)} era${eraOf(c)} tech${c.techs.length} sci${c.last.sci.toFixed(0)} prod${citiesOf(s, c.id).reduce((n, x) => n + x.last.prod, 0).toFixed(0)} u${s.units.filter((u) => u.civ === c.id).length} grid${gridsOf(s, c.id)[0]?.length ?? 0} ring${(ringStatus(s, c.id).coverage * 100).toFixed(0)}% awake${citiesOf(s, c.id).filter((x) => x.awake).length}` : 'dead'}`).join(' ║ ') + ` wild${s.units.filter((u) => u.civ === WILD).length} war${s.civs.flatMap((a) => s.civs.filter((b) => a.id < b.id && s.relations[a.id]![b.id]!.war).map((b) => `${a.id}v${b.id}`)).join(',')}`);
  }
  const { civ, kind, turn } = s.winner;
  const name = TRIBE[s.civs[civ]!.tribe].name;
  lines.push(`seed ${seed} -> ${name}/${kind} @${turn}  scores ${s.civs.map((c) => scoreOf(s, c.id)).join('/')}  techs ${s.civs.map((c) => c.techs.length).join('/')} cities ${s.civs.map((c) => citiesOf(s, c.id).length).join('/')}`);
  return { civ: name, kind, turn, lines };
}

async function main(args: string[]): Promise<void> {
  const [games = '20', difficulty = '1', seed = '1'] = args.filter((x) => !x.startsWith('--'));
  if (!whole(games, 1) || !whole(difficulty) || !DIFFICULTY[+difficulty] || !whole(seed)) {
    console.error('usage: node test/sim.ts [games] [difficulty 0-2] [first seed] [--trace]');
    process.exit(2);
  }
  const t0 = Date.now();
  const all = await spread<Job, Result>(import.meta.filename, Array.from({ length: +games }, (_, i) => ({ seed: +seed + i, difficulty: +difficulty, trace: args.includes('--trace') })));
  for (const { lines } of all) console.log(lines.join('\n'));
  const share = (k: 'civ' | 'kind'): string =>
    Object.entries(Object.groupBy(all, (r) => r[k])).map(([n, l]) => [n, l!.length] as const).sort((a, b) => b[1] - a[1])
      .map(([n, x]) => `${n} ${x} (${Math.round((100 * x) / all.length)}%)`).join(', ');
  console.log(`by victory: ${share('kind')}\nby tribe: ${share('civ')}`);
  console.log(`median end turn: ${all.map((r) => r.turn).sort((a, b) => a - b)[all.length >> 1]}`);
  console.log(`${games} games in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
}

if (import.meta.filename === process.argv[1]) {
  if (isMainThread) await main(process.argv.slice(2));
  else serve(play);
}
