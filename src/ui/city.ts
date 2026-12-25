/** 城市抽屉：一眼看清"接下来一整个昼夜我撑不撑得住"，再决定造什么。 */
import { BUILDING, FOCUS, PROJECT, RULES, TRIBE } from '../content.ts';
import type { BuildItem, City, Focus, GameState, Link } from '../types.ts';
import {
  besieged, buildOptions, check, citiesOf, cityById, cityMaxHp, cityPower, forecastDay, gridPool, gridsOf, growthNeed, housingOf, isEclipse, isEndless, isLit, isNearSide, linkStands,
  isTubeCity, itemCost, itemName, nightAhead, phaseOf, plan, planLink, ringStatus, ringWith, rushCost, tooLate, turnsUntil, type HourForecast, type Option, type RingStatus,
} from '../engine/index.ts';
import { dcol } from '../geo.ts';
import { bar, btn, esc, icon, int, signed, turns } from './dom.ts';
import { effectText, itemFlavor, itemIcon, itemText, sunIcon, sunLine } from './describe.ts';

/** 未来 24 个月时：底色是昼夜，折线是光网存量，斜纹是冬眠，铜红是赤环（ecl 为它在第几格，没有则 -1） */
export function stripSvg(f: HourForecast[], ecl = -1): string {
  const w = 336;
  const h = 58;
  const u = w / f.length;
  const cells = f.map((x, i) => `<rect x="${(i * u).toFixed(2)}" width="${(u + 0.4).toFixed(2)}" height="${h}" class="${i === ecl ? 'ecl' : x.lit ? 'lit' : 'dark'}"/>${x.awake ? '' : `<rect x="${(i * u).toFixed(2)}" width="${(u + 0.4).toFixed(2)}" height="${h}" fill="url(#zz)"/>`}`).join('');
  const pts = f.map((x, i) => `${((i + 0.5) * u).toFixed(1)},${(h - 5 - x.fill * (h - 12)).toFixed(1)}`);
  const marks = f.map((x, i) => {
    const p = f[i - 1];
    if (!p || p.lit === x.lit) return '';
    const at = i * u;
    // 赤环只遮一回合，算不上日落和日出
    if (i === ecl) return `<text x="${at + u / 2}" y="${h - 6}" text-anchor="middle" class="on-ecl">赤环</text>`;
    if (i === ecl + 1 && ecl > 0 && f[ecl - 1]!.lit) return '';
    return `<line x1="${at}" x2="${at}" y1="0" y2="${h}" class="flip"/><text x="${at > w - 32 ? at - 4 : at + 4}" y="${x.lit ? 27 : h - 6}"${at > w - 32 ? ' text-anchor="end"' : ''} class="${x.lit === (at <= w - 32) ? 'on-lit' : 'on-dark'}">${x.lit ? '日出' : '日落'}</text>`;
  }).join('');
  return (
    `<svg class="strip" viewBox="0 0 ${w} ${h}" role="img" aria-label="未来二十四回合的昼夜与存光预报">` +
    `<defs><pattern id="zz" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" class="zz-bg"/><line x1="0" x2="0" y1="0" y2="6" class="zz"/></pattern></defs>` +
    cells +
    `<polyline class="fill-line shadow" points="${pts.join(' ')}"/><polyline class="fill-line" points="${pts.join(' ')}"/>${marks}</svg>`
  );
}

function verdict(f: HourForecast[], ecl: number): string {
  const asleep = f.filter((h, i) => !h.awake && i !== ecl).length;
  const dark = f.filter((h, i) => !h.lit && i !== ecl).length;
  if (!dark) return '这里没有黑夜';
  if (!asleep) return '整夜都醒得着';
  if (asleep >= dark) return `${dark} 回合的黑夜全在冬眠`;
  return `${dark} 回合的黑夜里，有 ${asleep} 回合会冬眠`;
}

/** 架上一条光路有什么好处：两头是不是早就连着（和盟友则是两家之间有没有光路），光环能多绕百分之几，会不会就此合拢 */
interface Gain { path: number[]; joined: boolean; more: number; closes: boolean }
function gainOf(s: GameState, c: City, to: number, now: RingStatus): Gain | null {
  const b = cityById(s, to)!;
  const path = planLink(s, s.civs[c.civ]!, c, b);
  if (!path) return null;
  const then = ringWith(s, c.civ, c, b, path);
  const ends = (l: Link): (number | undefined)[] => [cityById(s, l.a)?.civ, cityById(s, l.b)?.civ];
  return {
    path,
    joined: b.civ === c.civ
      ? gridsOf(s, c.civ).some((g) => g.some((x) => x.id === c.id) && g.some((x) => x.id === to))
      : s.links.some((l) => linkStands(s, l) && ends(l).includes(c.civ) && ends(l).includes(b.civ)),
    more: Math.max(0, Math.round((then.coverage - now.coverage) * 100)),
    closes: then.closed && !now.closed,
  };
}
const spare = (g: Gain | null | undefined): boolean => !!g && g.joined && !g.more && !g.closes;

const GROUPS: { k: string; name: string; of: (o: Option, g?: Gain | null) => boolean }[] = [
  { k: 'win', name: '通往胜利', of: (o) => (o.item.k === 'project' && (o.item.id === 'ark' || o.item.id === 'conceal')) || (o.item.k === 'building' && o.item.id === 'massdriver') },
  { k: 'link', name: '光路', of: (o, g) => o.item.k === 'link' && !spare(g) },
  { k: 'bld', name: '建筑', of: (o) => o.item.k === 'building' && !BUILDING[o.item.id].wonder && o.item.id !== 'massdriver' },
  { k: 'unit', name: '队伍', of: (o) => o.item.k === 'unit' },
  { k: 'won', name: '奇观（全月唯一）', of: (o) => o.item.k === 'building' && !!BUILDING[o.item.id].wonder },
  { k: 'proj', name: '持续项目', of: (o) => isEndless(o.item) },
  { k: 'spare', name: '备用光路', of: (o, g) => o.item.k === 'link' && spare(g) },
];
/** 光路的好处取决于它跨了多少个时区 */
function linkText(s: GameState, c: City, to: number, g: Gain): string {
  const b = cityById(s, to)!;
  const far = `${g.path.length - 1} 格`;
  const ring = g.closes ? '，光环就此合拢' : g.more ? `，光网绕月 +${g.more}%` : '';
  if (b.civ !== c.civ) return `${far}，通往${TRIBE[s.civs[b.civ]!.tribe].name}。${spare(g) ? '和他们已有光路，只多一条备用' : `不共用存光，但算进光环${ring}`}`;
  if (g.joined) return `${far}，两头已在同一光网${ring || '，只多一条备用'}`;
  const h = Math.round(Math.abs(dcol(c.tile, b.tile)) / 2);
  return `${far}，${h > 0 ? `两地日出相差 ${h} 回合` : '两地同时天黑'}，接通后共用存光${ring}`;
}
export const itemKey = (it: BuildItem): string => (it.k === 'link' ? `link:${it.to}` : `${it.k}:${it.id}`);
export function parseItem(key: string): BuildItem {
  const [k, id] = key.split(':') as [string, string];
  return k === 'link' ? { k, to: Number(id) } : ({ k, id } as BuildItem);
}

export function cityHtml(s: GameState, c: City): string {
  const f = forecastDay(s, c);
  const now = plan(s, c.civ, s.turn + 1).grids.flatMap((g) => g.cities).find((p) => p.city.id === c.id)!;
  const grid = gridsOf(s, c.civ).find((g) => g.some((x) => x.id === c.id))!;
  const house = housingOf(s, c);
  const full = c.pop >= house;
  const grow = full ? Infinity : turnsUntil(f, growthNeed(c.pop) - c.water, (y) => y.water);
  // 产出一栏预告的是下一回合，说明文字也按下一回合的天色写
  const lit = isLit(s, c.tile, s.turn + 1);
  const mine = citiesOf(s, c.civ);
  const eta = (cost: number): string => turns(turnsUntil(f, cost - c.stock, (y) => y.prod));

  // 「赤环：下回合复明」这样的，冒号前头就是时辰，不再重复
  const [when, soon] = sunLine(s, c.tile).split('：') as [string, string?];

  const head =
    `<header>${mine.length > 1 ? btn('city-step', '', { arg: -1, icon: 'chevron-left', cls: 'quiet', label: '上一座城' }) : ''}` +
    `<h2 data-cmd="rename" data-tip="点一下改名">${c.capitalOf === c.civ ? icon('capital', 20) : ''}${esc(c.name)}</h2>` +
    `${mine.length > 1 ? btn('city-step', '', { arg: 1, icon: 'chevron-right', cls: 'quiet', label: '下一座城' }) : ''}` +
    btn('close', '', { icon: 'close', cls: 'quiet x', label: '关闭' }) + `</header>` +
    `<p class="sunline">${icon(sunIcon(s, c.tile), 16)}<b>${soon ? when : phaseOf(s, c.tile)}</b><span>${soon ?? when}</span>${isTubeCity(s, c) ? `<span>${icon('res-t', 15)}熔岩管</span>` : ''}${c.awake ? '' : `<span class="zzz">${icon('sleep', 15)}冬眠中</span>`}${c.concealed ? `<span class="zzz">${icon('proj-conceal', 15)}已伪装</span>` : ''}${besieged(s, c) ? `<span class="under" data-tip="两支以上敌军站在城外 ${RULES.siege.range} 格内。首都被围时，盟友的光送不进来">${icon('warning', 15)}被围</span>` : ''}</p>`;

  const ecl = f.findIndex((x, i) => !x.lit && isEclipse(s.turn + 1 + i) && isNearSide(c.tile));
  const strip =
    `<figure>${stripSvg(f, ecl)}<figcaption><b>${verdict(f, ecl)}</b><span>${icon('light', 14)}${grid.length > 1 ? `${grid.length} 城共用 ` : ''}${int(gridPool(s, c))} 光</span></figcaption></figure>`;

  const y = now.out;
  const stat = (k: 'light' | 'prod' | 'water' | 'sci', n: number, note: string): string => `<div class="${k}">${icon(k, 17)}<b>${signed(n)}</b><small>${note}</small></div>`;
  const yields =
    `<div class="yields">` +
    stat('light', y.light - (now.awake ? now.upkeep : 0), lit ? '发电减消耗' : now.awake ? '夜里取暖' : '睡着不费光') +
    stat('prod', y.prod, lit || now.awake ? '' : s.civs[c.civ]!.tribe === 'proc' ? '睡着也干一半' : '停工') +
    stat('water', y.water, full ? '住满了' : Number.isFinite(grow) ? `${grow} 回合后添人` : '') +
    stat('sci', y.sci, !now.awake ? '' : !lit ? '夜里翻倍' : s.terrain[c.tile] === 'e' ? `背阴处 ×${RULES.peakSci}` : '') +
    `<div>${icon('pop', 17)}<b>${c.pop}</b><small>上限 ${house}</small></div>` +
    `<div>${icon('defense', 17)}<b>${int(cityPower(s, c))}</b><small>生命 ${int(c.hp)}/${cityMaxHp(c)}</small></div></div>`;

  const jobs = [now.worked.length && `${now.worked.length} 人下地`, now.stars && `${now.stars} 人观星`, now.frost && `${now.frost} 人汲霜`].filter(Boolean).join('，');
  const focus =
    `<p class="jobs">${icon('pop', 15)}${now.awake ? jobs : '都睡了'}<span>按侧重自动换班</span></p>` +
    `<div class="seg" role="radiogroup" aria-label="市民侧重">${(Object.keys(FOCUS) as Focus[]).map((k) => btn('focus', FOCUS[k].name, { arg: k, pressed: c.focus === k, cls: 'flat' })).join('')}</div>` +
    `<button type="button" class="switch" role="switch" aria-checked="${c.vigil}" data-cmd="vigil" data-tip="关掉它，入夜就直接冬眠，把光留给光网里的其他城">${icon('vigil', 18)}<span>守夜<small>入夜后用存光醒着，智识翻倍</small></span><i></i></button>`;

  let making: string;
  if (c.item) {
    const cost = itemCost(s, c, c.item);
    const endless = isEndless(c.item);
    const rush = rushCost(s, c);
    const waiting = c.item.k === 'unit' && c.item.id === 'settler' && c.pop < 2 && c.stock >= cost;
    making =
      `<section class="making" tabindex="-1"><div class="now">${icon(itemIcon(c.item), 30)}<div><h3>${esc(itemName(s, c.item))}</h3>` +
      (endless ? `<p class="dim">${PROJECT[(c.item as { id: 'storelight' }).id].desc}</p>` : `${bar(c.stock / Math.max(1, cost), 'prod')}<p class="dim">${waiting ? '料齐了，等城里添到 2 人才好动身' : `${int(c.stock)}/${cost} 料，${eta(cost)}`}</p>`) + `</div>` +
      (endless ? '' : btn('rush', `${rush} 光`, { icon: 'rush', why: check(s, c.civ, { t: 'rush', city: c.id }), tip: `花 ${rush} 光把料补齐，下回合就能交付（每 1 料折 ${RULES.rushCost} 光）` })) + `</div>` +
      (c.queue.length ? `<ol class="queue">${c.queue.map((q, i) => `<li>${icon(itemIcon(q), 16)}${esc(itemName(s, q))}${btn('dequeue', '', { arg: i, icon: 'close', cls: 'quiet x', label: '移出队列' })}</li>`).join('')}</ol>` : '') + `</section>`;
  } else making = `<section class="making empty">${icon('warning', 18)}<b>无事可做</b><span>${c.stock > 0.5 ? `攒着 ${int(c.stock)} 料，选一项就能用上` : '从下面挑一项'}</span></section>`;

  const me = s.civs[c.civ]!;
  const launch = me.arkBuilt && me.arkArrives < 0 && c.buildings.includes('massdriver')
    ? `<div class="launch">${btn('launch', '发射奔蓝舟', { icon: 'launch', cls: 'main', why: check(s, c.civ, { t: 'launch', city: c.id }), tip: `耗尽全国的光，${RULES.arkFlight} 回合后抵达蓝星。途中举国冬眠；这座城若丢了，船也就没了` })}<small>${tooLate(s) ? '赶不上来客了' : `光网 ${int(gridPool(s, c))}/${RULES.arkEnergy}`}</small></div>` : '';

  // 储光的建筑，直接写明这一夜能多醒几回合；赶不上今夜的就不提
  const ahead = nightAhead(s, c);
  const nightText = (o: Option): string => {
    if (!ahead || ahead.awake >= ahead.length || o.item.k !== 'building' || !BUILDING[o.item.id].fx.cap || turnsUntil(f, o.cost - c.stock, (y) => y.prod) >= ahead.dusk) return '';
    const n = nightAhead(s, c, o.item.id)!.awake;
    return n > ahead.awake ? `，这一夜能醒 ${ahead.awake} → ${n} 回合` : '';
  };

  const opts = buildOptions(s, c).filter((o) => !(c.item && !isEndless(c.item) && itemKey(c.item) === itemKey(o.item) && o.item.k !== 'unit'));
  const ring = ringStatus(s, c.civ);
  const gains = new Map(opts.flatMap((o) => (o.item.k === 'link' ? [[o, gainOf(s, c, o.item.to, ring)] as const] : [])));
  // 能合拢光环的排最前，其次看能多绕多少
  const worth = (o: Option): number => { const g = gains.get(o); return g ? (g.closes ? 1e3 : 0) + g.more : 0; };
  const list = GROUPS.map((g) => {
    const mineOpts = opts.filter((o) => g.of(o, gains.get(o))).sort((a, b) => worth(b) - worth(a));
    if (!mineOpts.length) return '';
    return `<h4>${g.name}</h4>` + mineOpts.map((o) => {
      const queued = c.queue.some((q) => itemKey(q) === itemKey(o.item)) && o.item.k !== 'unit';
      return (
        `<div class="opt${o.why ? ' off' : ''}"><button type="button" class="pick" data-cmd="build" data-arg="${itemKey(o.item)}"${o.why ? ' aria-disabled="true"' : ''} data-tip="${esc(o.why ?? itemFlavor(o.item))}">${icon(itemIcon(o.item), 26)}` +
        `<span><b>${esc(itemName(s, o.item))}</b><small>${esc(o.why ?? (o.item.k === 'link' ? linkText(s, c, o.item.to, gains.get(o)!) : itemText(o.item) + nightText(o)))}</small></span>` +
        (isEndless(o.item) || (o.item.k === 'link' && !gains.get(o)) ? '' : `<em>${o.cost} 料<small>${o.why ? '' : eta(o.cost)}</small></em>`) + `</button>` +
        (c.item && !isEndless(c.item) && !o.why && !queued && !isEndless(o.item) && c.queue.length < 6 ? btn('enqueue', '', { arg: itemKey(o.item), icon: 'queue', cls: 'quiet', tip: '排到后面', label: '加入队列' }) : '') + `</div>`
      );
    }).join('');
  }).join('');

  const built = c.buildings.length
    ? `<h4>已建成</h4><div class="built">${c.buildings.map((b) => `<span data-tip="${esc(`${effectText(b)}\n${BUILDING[b].desc}`)}">${icon(`bld-${b}`, 20)}${BUILDING[b].name}</span>`).join('')}</div>` : '';
  return head + strip + yields + focus + launch + making + `<div class="opts">${list}${built}</div>`;
}
