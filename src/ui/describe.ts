/** 把规则数据翻译成人话。界面各处共用，避免同一件事两种说法。 */
import { BUILDING, BUILDING_IDS, PROJECT, RESOURCE, RULES, TECH, TECH_IDS, UNIT, UNIT_IDS, type Effects } from '../content.ts';
import type { BuildItem, BuildingId, GameState, ProjectId, Resource, TechId, UnitType } from '../types.ts';
import { isEclipse, isLit, isNearSide, phaseOf, turnsToFlip } from '../engine/index.ts';
import raw from '../../data/facts.json' with { type: 'json' };
import type { IconName } from './icons.ts';

export interface Fact { tag: '真实' | '推演' | '虚构'; text: string; source: string }
export const FACTS = raw as unknown as Record<string, Fact>;

const pct = (n: number): string => `${Math.round(n * 100)}%`;
const FX_TEXT: Record<keyof Effects, (n: number) => string> = {
  cap: (n) => `储光上限 +${n}`,
  steadyLight: (n) => `昼夜恒定供光 +${n}`,
  dayLight: (n) => `白天光 +${n}`,
  prod: (n) => `料 +${n}`,
  mirrorProd: (n) => `白天料 +${n}，正午翻倍`,
  prodPct: (n) => `料 +${pct(n)}`,
  water: (n) => `水 +${n}`,
  sci: (n) => `智 +${n}`,
  sciPct: (n) => `智 +${pct(n)}`,
  housing: (n) => `人口上限 +${n}`,
  nightSave: (n) => `每人口夜耗 −${n}（最低 0.5）`,
  defense: (n) => `城防 +${pct(n)}`,
  hp: (n) => `城市生命 +${n}`,
  vision: (n) => `视野 +${n}`,
  unitDiscount: (n) => `队伍造价 −${pct(n)}`,
};
export function effectText(id: BuildingId): string {
  const d = BUILDING[id];
  const parts = (Object.entries(d.fx) as [keyof Effects, number][]).map(([k, n]) => FX_TEXT[k](n));
  if (id === 'radioear') parts.push(`建在背面再 +${RULES.farEar} 智`);
  if (id === 'w_echohall') parts.push('每个盟约再 +5 智');
  if (id === 'w_lighthouse') parts.push('全国光路跨度 +1');
  if (id === 'massdriver') parts.push('发射奔蓝舟的前提');
  return parts.join('，');
}
export function unitText(id: UnitType): string {
  const d = UNIT[id];
  const p: string[] = [];
  if (d.ranged) p.push(`远程 ${d.ranged}（${d.range} 格）`);
  else if (d.str) p.push(`战力 ${d.str}`);
  p.push(`移动 ${d.move}`, `体光 ${d.charge}`);
  if (d.nightborn) p.push('夜战不减');
  if (d.leap) p.push('无视地形');
  if (d.siege) p.push(`攻城 ×${d.siege}`);
  if (d.darkRanged) p.push(`黑暗中只剩 ${Math.round(d.darkRanged * RULES.darkPenalty)}`);
  if (id === 'settler') p.push(`建立城市，出发时带走城里 1 人。每派出一支，下一支更贵`);
  return p.join('，');
}

const needs = (r: Resource | undefined): string => (r ? `，要有「${RESOURCE[r].name}」` : '');

export interface Unlock { icon: IconName; name: string; text: string }
/** 每项科技直接带来的东西 */
export const UNLOCKS: Record<TechId, Unlock[]> = Object.fromEntries(
  TECH_IDS.map((t): [TechId, Unlock[]] => [t, [
    ...BUILDING_IDS.filter((b) => BUILDING[b].tech === t).map((b): Unlock => ({ icon: `bld-${b}`, name: BUILDING[b].name, text: effectText(b) + needs(BUILDING[b].needs) })),
    ...UNIT_IDS.filter((u) => UNIT[u].tech === t).map((u): Unlock => ({ icon: `unit-${u}` as IconName, name: UNIT[u].name, text: unitText(u) + needs(UNIT[u].needs) })),
    ...(Object.keys(RESOURCE) as Resource[]).filter((r) => RESOURCE[r].tech === t).map((r): Unlock => ({ icon: `res-${r}`, name: RESOURCE[r].name, text: resourceText(r) })),
    ...(Object.keys(PROJECT) as ProjectId[]).filter((p) => PROJECT[p].tech === t).map((p): Unlock => ({ icon: `proj-${p}`, name: PROJECT[p].name, text: PROJECT[p].desc })),
    ...(t === 'relay' ? [{ icon: 'link', name: '光路', text: `连接 ${RULES.linkSpan.relay} 格内的城市，共用存光；每格 ${RULES.linkCost.relay} 料` } as Unlock] : []),
    ...(t === 'alcable' ? [{ icon: 'link', name: '铝缆光路', text: `跨度增至 ${RULES.linkSpan.alcable} 格；超过 ${RULES.linkSpan.relay} 格的，每格 ${RULES.linkCost.alcable} 料` } as Unlock] : []),
    ...(t === 'supercable' ? [{ icon: 'ring', name: '超导光路', text: `跨度增至 ${RULES.linkSpan.supercable} 格；超过 ${RULES.linkSpan.alcable} 格的，每格 ${RULES.linkCost.supercable} 料。光环少守 ${RULES.cableSave} 回合` } as Unlock] : []),
    ...(t === 'conceal' ? [{ icon: 'proj-conceal', name: '伪装', text: '造价减半。为「大静默」做准备' } as Unlock] : []),
  ]]),
) as Record<TechId, Unlock[]>;

export function resourceText(r: Resource): string {
  const b = RESOURCE[r].bonus;
  const p = [b.light && `光 +${b.light}`, b.prod && `料 +${b.prod}`, b.water && `水 +${b.water}`, b.sci && `智 +${b.sci}`].filter(Boolean) as string[];
  if (r === 't') return '在此建城：夜耗减半，人口上限 +3，城防 +30%';
  if (r === 'a') p.push('本城造出的队伍体光上限 +3');
  if (RESOURCE[r].steady) p.push('昼夜不停');
  return p.join('，');
}

export function itemIcon(it: BuildItem): IconName {
  return it.k === 'unit' ? (`unit-${it.id}` as IconName) : it.k === 'building' ? `bld-${it.id}` : it.k === 'project' ? `proj-${it.id}` : 'link';
}
export function itemText(it: BuildItem): string {
  return it.k === 'unit' ? unitText(it.id) : it.k === 'building' ? effectText(it.id) : it.k === 'project' ? PROJECT[it.id].desc : '接通后两城共用存光；自己人沿光路走得快';
}
export function itemFlavor(it: BuildItem): string {
  return it.k === 'unit' ? UNIT[it.id].desc : it.k === 'building' ? BUILDING[it.id].desc : it.k === 'project' ? PROJECT[it.id].desc : '第一座塔看见太阳，最后一座塔看见第一座塔。';
}
export const needsText = (t: TechId): string => TECH[t].pre.map((p) => TECH[p].name).join('、');

/** 这一格离日出或日落还有多久 */
export function sunLine(s: GameState, tile: number): string {
  const t = s.terrain[tile];
  if (t === 'p') return '永夜：太阳从不到访';
  if (isEclipse(s.turn) && isNearSide(tile)) {
    if (isLit(s, tile, s.turn + 1)) return '赤环：下回合复明';
    // 正赶上日落的地方，赤环一过就是夜；本来就黑着的，照常等日出
    if (turnsToFlip(s, tile) === 1) return '赤环：过后就入夜';
  }
  if (t === 'e') return '永昼：太阳几乎不落';
  return `${isLit(s, tile) ? '日落' : '日出'}还有 ${turnsToFlip(s, tile)} 回合`;
}
export const sunIcon = (s: GameState, tile: number): IconName =>
  phaseOf(s, tile) === '赤环' ? 'eclipse' : !isLit(s, tile) ? 'night' : phaseOf(s, tile) === '正午' ? 'noon' : 'light';

export function coords(lat: number, lon: number): string {
  return `${Math.abs(lat).toFixed(1)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(1)}°${lon >= 0 ? 'E' : 'W'}`;
}
