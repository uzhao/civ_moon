/** 常驻界面：天象与资源、队伍卡、格子卡、下一步按钮、日志条。 */
import { TURNS_PER_DAY, dcol, dist, lonOf, latOf, within } from '../geo.ts';
import { ACTS, ERAS, RESOURCE, RULES, TECH, TERRAIN, TRIBE, UNIT } from '../content.ts';
import type { Civ, GameState, LogEntry, Unit, Yields } from '../types.ts';
import { WILD } from '../types.ts';
import { MOON } from '../data/moon.ts';
import { LANDMARK_AT, SITE_AT } from '../data/places.ts';
import {
  besieged, capitalOf, capitalsOf, centerYield, check, citiesOf, cityAt, cityMaxHp, cityPower, covenant, dayOf, dozers, eraOf, forecastDay, frostIn, frozen, guard, hasTech, hostile,
  holdOf, isEclipse, isExplored, isLit, isMilitary, isNearSide, landmarkGain, linksUnder, maxCharge, maxMove, might, ownerCiv, pendingDoctrine, plan, resourceAt, ringStatus,
  sciAhead, techCost, terrainAt, tileYield, turnsToFlip, turnsToSum, unitStr, unitsAt, unitsOf, visibleTo, type Odds,
} from '../engine/index.ts';
import { bar, btn, esc, icon, int, signed, turns } from './dom.ts';
import type { IconName } from './icons.ts';
import { coords, resourceText, sunIcon, sunLine } from './describe.ts';

export type Step =
  | { k: 'offer'; from: number }
  | { k: 'doctrine' }
  | { k: 'research' }
  | { k: 'city'; id: number }
  | { k: 'unit'; id: number }
  | { k: 'end' };

/** 结束回合前还有什么非玩家决定不可的事。队伍挑离 from 最近的，免得镜头满月面乱跑 */
export function nextStep(s: GameState, skipped: ReadonlySet<number>, from = -1): Step {
  const me = s.civs[s.human]!;
  const offer = s.offers.find((o) => o.to === me.id && s.civs[o.from]!.alive);
  if (offer) return { k: 'offer', from: offer.from };
  if (pendingDoctrine(me) >= 0) return { k: 'doctrine' };
  const cities = citiesOf(s, me.id);
  if (!me.research && cities.length && me.techs.length < Object.keys(TECH).length) return { k: 'research' };
  const idle = cities.find((c) => !c.item && !c.queue.length);
  if (idle) return { k: 'city', id: idle.id };
  const u = nextIdle(s, skipped, from);
  return u ? { k: 'unit', id: u.id } : { k: 'end' };
}
export const nextIdle = (s: GameState, skipped: ReadonlySet<number>, from = -1): Unit | undefined =>
  unitsOf(s, s.human).filter((u) => idleUnit(u, skipped)).sort((a, b) => (from < 0 ? 0 : dist(a.tile, from) - dist(b.tile, from)))[0];
export const idleUnit = (u: Unit, skipped: ReadonlySet<number>): boolean => u.mp > 0 && u.order === 'none' && !skipped.has(u.id);
/** 留在原地的话，天亮前会冻僵的队伍。正在赶路和自动探索的自己会找光，不算 */
export const coldUnits = (s: GameState): Unit[] =>
  unitsOf(s, s.human).filter((u) => !frozen(u) && u.order !== 'goto' && u.order !== 'explore' && cityAt(s, u.tile)?.civ !== u.civ && Number.isFinite(frostIn(s, u)));

/** 黑着的格子几回合后见到太阳，赤环那一回合也算黑 */
const dawnIn = (s: GameState, tile: number): number => {
  for (let k = 1; k <= TURNS_PER_DAY; k++) if (isLit(s, tile, s.turn + k)) return k;
  return Infinity;
};

export function turnHtml(s: GameState, step: Step, busy: boolean): string {
  // 快进时文案不带回合数：内容不变就不重建按钮，按下与抬起才落在同一个节点上
  if (busy) return '<button type="button" class="next go" data-cmd="next" data-busy><strong>停下</strong><small>正在快进</small></button>';
  const next = s.turn >= RULES.lastTurn - 1 ? '迎接着陆' : '下一回合';
  const label: Record<Step['k'], [string, string]> = {
    offer: ['有人求见', '答复提议'],
    doctrine: ['选择信条', '新的纪元需要新的活法'],
    research: ['选择研究', (s.civs[s.human]?.insight ?? 0) >= 1 ? '智识攒着，还没处用' : '定好下一项要学什么'],
    city: ['安排建造', step.k === 'city' ? `「${s.cities.find((c) => c.id === step.id)?.name ?? ''}」无事可做` : ''],
    unit: ['调遣队伍', step.k === 'unit' ? `${UNIT[s.units.find((u) => u.id === step.id)!.type].name}还能走` : ''],
    end: [next, `第 ${s.turn} 回合，共 ${RULES.lastTurn}`],
  };
  const [a, b] = label[step.k];
  const cap = capitalOf(s, s.human);
  const can = step.k === 'end' || step.k === 'unit';
  const cold = step.k === 'end' ? coldUnits(s).length : 0;
  // 首都这回没有昼夜之交可等（住在永昼峰上，或者来客先到），就只说快进
  const lit = !!cap && isLit(s, cap.tile);
  const flip = !cap ? Infinity : lit ? turnsToFlip(s, cap.tile) : dawnIn(s, cap.tile);
  const change = lit ? '日落' : flip === 1 && isEclipse(s.turn) && isNearSide(cap!.tile) ? '复明' : '日出';
  const [until, sign]: [string, IconName] = s.turn + flip > RULES.lastTurn ? ['', 'end-turn'] : [`到第 ${s.turn + flip} 回合${change}`, lit ? 'sunset' : 'skip-to-dawn'];
  const skip = !cap || !can || s.turn >= RULES.lastTurn - 1 ? '' : btn('skip', `快进${until}`, { icon: sign, cls: 'quiet', tip: '连续过回合，有事发生会自动停下（N）' });
  return (
    `<button type="button" class="next ${step.k === 'end' ? 'go' : 'todo'}" data-cmd="next"><strong>${a}</strong><small>${esc(b)}</small></button>` +
    `<div class="turn-more">` +
    (step.k !== 'end' && step.k !== 'offer' && step.k !== 'doctrine' ? btn('end-turn', '直接结束回合', { cls: 'quiet', tip: '跳过未尽事宜（Shift + Enter）' }) : '') +
    (cold ? btn('cold', `${cold} 支队伍天亮前会冻僵`, { icon: 'warning', cls: 'quiet warn', tip: '去看看是哪一支' }) : '') + skip + `</div>`
  );
}

// ───────── 天象与资源 ─────────

/** 还要守几回合；来客先到的话，守也守不满 */
export const holdText = (s: GameState, n: number): string => (s.turn + n <= RULES.lastTurn ? `再守 ${n} 回合就赢` : '守不满了，来客先到');
/** 谁眼看要赢，倒数写在最显眼的地方 */
function countdown(s: GameState, me: Civ): string {
  // 胜负已分，没什么好倒数的了
  if (s.winner) return '';
  return s.civs.filter((c) => c.alive).flatMap((c) => {
    const mine = c.id === me.id;
    const who = mine ? '我们' : s.relations[me.id]![c.id]!.met ? TRIBE[c.tribe].name : '有个没见过的部族';
    const line = (text: string): string => `<p class="guest${mine ? ' ours' : ''}">${icon(mine ? 'star' : 'warning', 15)}${who}${text}</p>`;
    return [
      c.ringOn ? line(`的光环${holdText(s, holdOf(c) - c.ringHeld)}`) : '',
      c.arkArrives >= 0 ? line(`的奔蓝舟还有 ${c.arkArrives - s.turn} 回合到`) : '',
      c.capsHeld >= 0 ? line(`占着 ${capitalsOf(s, c.id)} 座首都，${holdText(s, RULES.capitals.hold - c.capsHeld)}`) : '',
    ];
  }).join('');
}

export function statsHtml(s: GameState): string {
  const me = s.civs[s.human]!;
  const cap = capitalOf(s, me.id);
  const head = `<h1 data-tip="一局四个月日，共 ${RULES.lastTurn} 回合。现在是第 ${s.turn} 回合">第 ${dayOf(s.turn)} 月日<small>${ACTS[dayOf(s.turn) - 1]} · ${ERAS[eraOf(me)]}</small></h1>`;
  if (!cap) return head + `<p class="sunline">让拓荒队找个地方安家</p>`;
  const p = plan(s, me.id, s.turn + 1);
  const g = p.grids.find((x) => x.cities.some((c) => c.city.id === cap.id))!;
  const net = g.after - g.pool;
  const f = forecastDay(s, cap);
  const lit = isLit(s, cap.tile);
  const flip = turnsToFlip(s, cap.tile);

  // 有盟友可以借光，却被人围在城里
  const cut = besieged(s, cap) && s.civs.some((o) => covenant(s, me.id, o.id));
  let night: string;
  // 首都排在最后才睡，它醒着不等于同一张光网里的别人也醒着
  let others = 0;
  if (isEclipse(s.turn) && isNearSide(cap.tile)) night = '';
  else if (!Number.isFinite(flip)) night = f.every((h) => h.awake) ? '灯火长明' : '光不够用，会冬眠';
  else if (lit) {
    const dark = f.slice(flip - 1).findIndex((h) => h.lit);
    const hours = f.slice(flip - 1, dark < 0 ? undefined : flip - 1 + dark);
    const up = hours.filter((h) => h.awake).length;
    if (up >= hours.length) others = dozers(s, cap, flip - 1, flip - 1 + hours.length);
    night = others ? `首都能醒一整夜，另有 ${others} 城会睡` : up >= hours.length ? '存光够醒一整夜' : up === 0 ? '入夜即冬眠' : `夜长 ${hours.length} 回合，能醒 ${up} 回合`;
  } else if (!cap.awake) night = '正在冬眠';
  else {
    const out = f.slice(0, flip - 1).findIndex((h) => !h.awake);
    if (out < 0) others = dozers(s, cap, 0, flip - 1);
    night = others ? `首都醒得到天亮，另有 ${others} 城会睡` : out < 0 ? '存光够到天亮' : out === 0 ? '存光见底，下回合就睡' : `存光还够 ${out} 回合`;
  }
  if (cut) night = '首都被围，盟友的光送不进来';
  const lone = p.grids.length - 1;
  const extra = p.unitUpkeep / RULES.unitUpkeep;
  const lightTip = [
    `首都光网：${g.cities.length} 座城，存 ${int(g.pool)}，容量 ${g.cap}`,
    `下回合：发电 ${int(g.gen)}，城市消耗 ${int(g.need)}`,
    p.covenantLight ? `盟友亮着，替我们省下 ${int(p.covenantLight)}` : '',
    extra ? `多养了 ${extra} 支队伍，每回合多耗 ${p.unitUpkeep}（每座城有一支不耗光，另加 ${RULES.freeUnits} 支，斥候也算）` : '',
    g.fed > 0.5 ? `「聚能」存进 ${int(g.fed)}` : '',
    g.overflow > 0.5 ? `满溢 ${int(g.overflow)}，按三比一折成料` : '',
    lone > 0 ? `另有 ${lone} 处光网没有接进来，各用各的存光` : '',
  ].filter(Boolean).join('\n');

  const cost = me.research ? techCost(me.research) : 1;
  const eta = me.research ? turnsToSum(sciAhead(s, me.id), cost - me.insight) : Infinity;
  const ring = ringStatus(s, me.id).coverage;
  const guest = s.turn >= RULES.signalTurn && !s.winner ? `<p class="guest">${icon('warning', 15)}${s.turn < RULES.lastTurn ? `来客 ${RULES.lastTurn - s.turn} 回合后抵达` : '来客到了'}</p>` : '';
  return (
    head +
    `<p class="sunline">${icon(sunIcon(s, cap.tile), 16)}<b>${sunLine(s, cap.tile)}</b><span${others || cut ? ' class="under"' : ''}>${night}</span></p>` +
    `<div class="res"><button type="button" class="chip light" data-cmd="goto-capital" data-tip="${esc(lightTip)}">${icon('light', 18)}<b>${int(g.pool)}</b><small>/${g.cap}</small><em class="${net < -0.5 ? 'neg' : ''}">${g.overflow <= 0.5 ? signed(net) : g.pool >= g.cap - 0.5 ? '已满' : `${signed(net)}<i> 将满</i>`}</em></button>` +
    `<button type="button" class="chip sci" data-cmd="open" data-arg="tech" data-tip="全国每回合智识">${icon('sci', 18)}<b>${signed(p.sci)}</b></button></div>` +
    `<button type="button" class="research" data-cmd="open" data-arg="tech">${me.research
      ? `${icon(`tech-${me.research}`, 20)}<span>${TECH[me.research].name}</span>${bar(me.insight / cost, 'sci')}<small>${turns(eta)}</small>`
      : `${icon('sci', 20)}<span>${me.techs.length >= Object.keys(TECH).length ? '已无未知' : '还没有研究目标'}</span>`}</button>` +
    (hasTech(me, 'relay') || ring > 0.1 ? `<button type="button" class="research ringbar" data-cmd="open" data-arg="victory" data-tip="光网绕过的经度，盟友的光路也算。绕满一圈并守住，就是日不落（V）">${icon('ring', 20)}<span>光网绕月</span>${bar(ring, 'light')}<small>${Math.round(ring * 100)}%</small></button>` : '') +
    countdown(s, me) + guest
  );
}

// ───────── 格子卡 ─────────

export function yieldsHtml(y: Yields, zero = false): string {
  const one = (k: keyof Yields): string => (Math.round(y[k]) || zero ? `<span class="y ${k}">${icon(k, 15)}${int(y[k])}</span>` : '');
  return `<span class="ys">${one('light')}${one('prod')}${one('water')}${one('sci')}</span>`;
}

/** 推荐的城址好在哪里：够得着什么，和老家隔多远、天黑错开几回合 */
function siteText(s: GameState, civ: number, tile: number): string {
  const me = s.civs[civ]!;
  const found = new Set(within(tile, 2).filter((t) => isExplored(me, t)).map((t) => resourceAt(s, t)).filter((r) => r !== null && (r !== 't' || resourceAt(s, tile) === 't')));
  const good = [terrainAt(s, tile) === 'e' ? TERRAIN.e.name : '', ...[...found].map((r) => RESOURCE[r!].name)].filter(Boolean);
  const home = citiesOf(s, civ).sort((a, b) => dist(a.tile, tile) - dist(b.tile, tile))[0];
  const gap = home ? Math.round(Math.abs(dcol(home.tile, tile)) / 2) : 0;
  return `<b>好城址</b> ${good.length ? good.join('、') : '四周晒得足'}${home ? `。离「${esc(home.name)}」${dist(home.tile, tile)} 格，${gap ? `天黑错开 ${gap} 回合` : '两地同时天黑'}` : ''}`;
}

/** site：这一格是不是推荐给拓荒队的城址 */
export function tileHtml(s: GameState, eye: number, tile: number, site = false): string {
  const me = eye >= 0 ? s.civs[eye]! : null;
  const m = LANDMARK_AT.get(tile);
  const place = coords(m?.lat ?? latOf(tile), m?.lon ?? lonOf(tile));
  if (me && !isExplored(me, tile)) return `<h3>未测绘</h3><p class="dim">${place}</p>`;
  const t = TERRAIN[terrainAt(s, tile)];
  const r = resourceAt(s, tile);
  const owner = ownerCiv(s, tile);
  const city = cityAt(s, tile);
  const seen = !me || visibleTo(s, me.id)[tile] === 1;
  const who = me ?? s.civs[Math.max(0, owner)]!;
  const y = city ? centerYield(s, who, tile, s.turn) : tileYield(s, who, tile, s.turn);
  const units = seen ? unitsAt(s, tile).filter((u) => u.civ !== eye) : [];
  const known = r && (!me || hasTech(me, RESOURCE[r].tech));
  const spot = SITE_AT.get(tile);
  const named = r && spot?.res === r && spot.id !== m?.id ? spot : null;
  // 永昼峰与永夜坑别处见不到，说明一句
  const rare = terrainAt(s, tile) === 'e' || terrainAt(s, tile) === 'p';
  // 赤环下回合就过去，不必再写第几回合
  const veiled = isEclipse(s.turn) && isNearSide(tile);
  const flip = veiled ? Infinity : turnsToFlip(s, tile);
  // 黑着的格子眼下什么都不出，挑地方得看它白天的样子
  const dawn = isLit(s, tile) ? Infinity : dawnIn(s, tile);
  const day = Number.isFinite(dawn) ? (city ? centerYield : tileYield)(s, who, tile, s.turn + dawn) : null;
  return (
    `<h3 data-tip="${esc(t.desc)}">${m ? esc(m.zh) : t.name}<small>${m ? t.name : ''}${owner >= 0 ? ` · ${TRIBE[s.civs[owner]!.tribe].name}` : ''}</small></h3>` +
    `<p class="row">${yieldsHtml(y, true)}</p>` +
    (day ? `<p class="row dim"><span>${veiled ? '复明后' : '天亮后'}</span>${yieldsHtml(day)}</p>` : '') +
    (site && eye >= 0 ? `<p class="resline">${icon('found', 18)}${siteText(s, eye, tile)}</p>` : '') +
    (me && m && !me.landmarks.includes(m.id) ? `<p class="resline">${icon('sci', 18)}<b>还没去过</b> 走到旁边得 ${landmarkGain(s, me, m.id)} 智</p>` : '') +
    `<p class="row dim"><span>${icon(sunIcon(s, tile), 15)}${sunLine(s, tile)}${s.turn + flip <= RULES.lastTurn ? `（第 ${s.turn + flip} 回合）` : ''}</span>${t.def ? `<span>${icon('defense', 15)}+${t.def * 100}%</span>` : ''}<span>${icon('move', 15)}${t.move}</span></p>` +
    (r ? `<p class="resline" data-tip="${esc(RESOURCE[r].desc)}">${icon(`res-${r}`, 18)}<b>${RESOURCE[r].name}</b> ${known ? resourceText(r) : `掌握「${TECH[RESOURCE[r].tech!].name}」后可用`}${named ? `<small>${esc(named.zh)}</small>` : ''}</p>` : '') +
    units.map((u) => `<p class="foe" style="--c:${u.civ === WILD ? '#b9b4a6' : TRIBE[s.civs[u.civ]!.tribe].color}">${icon(`unit-${u.type}`, 18)}<b>${UNIT[u.type].name}</b> ${UNIT[u.type].ranged ? `远程 ${int(might(s, u))}，近身 ${int(guard(s, u))}` : `战力 ${int(might(s, u))}`}，生命 ${int(u.hp)}${frozen(u) ? '，已冻僵' : ''}${u.order === 'cut' ? '，<b>正在剪光路</b>' : ''}</p>`).join('') +
    (city && city.civ !== eye && seen ? `<p class="foe" style="--c:${TRIBE[s.civs[city.civ]!.tribe].color}">${icon('defense', 18)}<b>「${esc(city.name)}」</b>城防 ${int(cityPower(s, city))}，生命 ${int(city.hp)}/${cityMaxHp(city)}${city.awake ? '' : '，冬眠中'}</p>` : '') +
    (m ?? named ? `<p class="fact">${esc((m ?? named)!.fact)}</p>` : rare ? `<p class="fact">${esc(t.desc)}</p>` : '') +
    `<p class="data"><span>${place}</span><span>高程 ${(MOON.elev[tile]! / 10).toFixed(1).replace('-', '−')} km</span><span>二氧化钛 ${(MOON.tio2[tile]! / 10).toFixed(1)}%</span><span>钍 ${(MOON.th[tile]! / 10).toFixed(1)} ppm</span></p>`
  );
}

// ───────── 队伍卡 ─────────

export interface UnitCtx {
  aiming: boolean;
  target: { tile: number; odds: Odds; name: string; confirm: boolean } | null;
  disbanding: boolean;
  /** 照先前下的「前往」走，还要几回合；路断了则为 null */
  trip: number | null;
}
/** 给玩家看的地名：认得的城、地标，否则写坐标 */
const placeOf = (s: GameState, civ: number, tile: number): string => {
  const known = isExplored(s.civs[civ]!, tile) && (cityAt(s, tile)?.name ?? LANDMARK_AT.get(tile)?.zh);
  return known ? `「${esc(known)}」` : ` ${coords(latOf(tile), lonOf(tile))}`;
};

export function unitHtml(s: GameState, u: Unit, x: UnitCtx): string {
  const d = UNIT[u.type];
  const lit = isLit(s, u.tile);
  const home = cityAt(s, u.tile)?.civ === u.civ;
  const cold = frozen(u);
  const max = maxCharge(s, u);
  const left = frostIn(s, u);
  const cutting = u.order === 'cut';
  const state = x.aiming ? '点地图选目的地，再按「前往」取消' : cutting ? '正在剪光路。占满这一回合，结束时就断'
    : cold ? (home ? '冻僵了，一回合只挪得动一格。好在屋檐下不会受伤，等天亮吧' : `冻僵了，一回合只挪得动一格，每回合 −${RULES.frostDamage} 生命，掉到 ${RULES.frostFloor} 为止。晒到太阳就缓过来`)
    : lit ? (u.hp < 100 ? '站在阳光里，原地休整会回血' : '站在阳光里，体光充满')
    : home ? (cityAt(s, u.tile)!.awake ? '在亮着灯的城里取暖' : `城睡着了。屋檐下冻不坏人，体光还剩 ${u.charge}`)
    : Number.isFinite(left) ? `黑暗中，原地不动的话，${left} 回合后冻僵` : '黑暗中，体光撑得到天亮';
  const now = might(s, u);
  const base = d.ranged ?? unitStr(s, u);
  const shade = Math.round(now) === Math.round(base) ? '' : `。在亮处是 ${int(base)}，${now < base ? '黑暗里打了折' : '夜袭团在黑暗里更狠'}`;
  const can = (a: Parameters<typeof check>[2]): string | null => check(s, u.civ, a);
  const act = (cmd: string, text: string, ic: Parameters<typeof icon>[0], key: string, tip: string, o: { why?: string | null; cls?: string; pressed?: boolean } = {}): string =>
    btn(cmd, text, { icon: ic, key, tip, ...o });
  const acts = [
    u.type === 'settler' ? act('found', '建城', 'found', 'B', '就在这里安家', { why: can({ t: 'found', unit: u.id }), cls: 'main' }) : '',
    act('aim', '前往', 'target', 'G', '再点地图上任意一格，会自动走好几个回合', { pressed: x.aiming }),
    u.type === 'scout' ? act('explore', '自动探索', 'explore', 'E', '自己去找没去过的地方，体光低会先回到阳光里') : '',
    isMilitary(u) && u.type !== 'scout' && linksUnder(s, u).length ? act('cut', cutting ? '正在剪' : '剪断光路', 'cut', 'X', '占满这一回合，结束时剪断。对方醒着的城，两格之内剪不了', { cls: 'main', why: cutting ? '占满这一回合，结束时就断' : can({ t: 'cut', unit: u.id }) }) : '',
    isMilitary(u) ? act('fortify', '驻守', 'fortify', 'F', '每回合防御 +10%，最多 +30%，敌人靠近会叫醒你') : '',
    act('sleep', '待命', 'sleep', 'Z', '不再提醒，敌人靠近会叫醒你'),
    act('skip-unit', '跳过', 'check', '空格', '这一回合不动'),
    btn('disband', x.disbanding ? '确定解散？' : '', { icon: 'disband', cls: x.disbanding ? 'danger' : 'quiet', tip: '解散', label: '解散' }),
  ].join('');
  const o = x.target;
  // 贴着别人的城落脚，他们会记在心上
  const next = u.type !== 'settler' || can({ t: 'found', unit: u.id }) ? undefined
    : s.cities.filter((c) => c.civ !== u.civ && isExplored(s.civs[u.civ]!, c.tile) && !hostile(s, u.civ, c.civ) && dist(c.tile, u.tile) <= 4).sort((a, b) => dist(a.tile, u.tile) - dist(b.tile, u.tile))[0];
  // 远程最多把城打到只剩一口气；近战的若自己先倒下，城也占不成
  const town = o && cityAt(s, o.tile);
  const falls = !!o && !o.odds.kills && o.odds.take >= u.hp;
  const note = !o ? '' : town && d.ranged && o.odds.deal >= town.hp - 1 ? '。但远程占不了城，最后一下得由近战队伍来打'
    : o.odds.kills ? '，可击破' : falls ? `。这支队伍会先倒下${town && o.odds.deal >= town.hp ? '，城占不下来' : ''}` : '';
  return (
    `<div class="who"><canvas class="mini" data-unit="${u.id}" width="1" height="1"></canvas><div><h3>${d.name}${home ? `<small>驻「${esc(cityAt(s, u.tile)!.name)}」</small>` : ''}</h3>` +
    `<p class="meters"><span data-tip="生命">${icon('hp', 15)}${bar(u.hp / 100, u.hp > 50 ? 'good' : 'bad')}${int(u.hp)}</span>` +
    `<span data-tip="体光：晒到太阳就满，在黑暗里消耗，归零会冻僵。${isNearSide(u.tile) ? '正面有蓝星照着，两回合才掉一格' : '背面没有蓝星照着，一回合掉一格'}">${icon('charge', 15)}${bar(u.charge / max, u.charge <= 2 ? 'bad' : 'light')}${u.charge}/${max}</span>` +
    `<span data-tip="剩余移动力">${icon('move', 15)}${u.mp}/${maxMove(s, u)}</span>` +
    (d.civilian ? '' : `<span data-tip="${d.ranged ? `远程战力，射程 ${d.range} 格` : '战力'}${shade}">${icon(d.ranged ? 'range' : 'strength', 15)}${int(now)}</span>`) + `</p>` +
    `<p class="state ${x.aiming ? 'aim' : cold || (!lit && !home && left <= 3) ? 'warn' : ''}">${state}</p></div>` +
    btn('close', '', { icon: 'close', cls: 'quiet x', label: '取消选择' }) + `</div>` +
    (o ? `<p class="odds ${o.odds.kills ? 'kill' : ''}"${o.confirm ? '' : ' data-glance'}>${icon('strength', 16)}进攻${esc(o.name)}：约造成 <b>${o.odds.deal}</b> 伤害，承受 <b>${o.odds.take}</b>${note}${o.confirm ? btn('attack', '进攻', { arg: o.tile, cls: 'main' }) : ''}</p>` : '') +
    (u.order === 'goto' && u.goto >= 0 ? `<p class="odds">${icon('target', 16)}${x.trip === null ? `路断了，去不成${placeOf(s, u.civ, u.goto)}` : `正在前往${placeOf(s, u.civ, u.goto)}，第 ${s.turn + x.trip} 回合到`}${btn('halt', '不去了')}</p>` : '') +
    (next ? `<p class="odds">${icon('warning', 16)}离${TRIBE[s.civs[next.civ]!.tribe].name}的「${esc(next.name)}」只有 ${dist(next.tile, u.tile)} 格，在这里安家，他们会不高兴</p>` : '') +
    `<div class="acts">${acts}</div>`
  );
}

// ───────── 日志条 ─────────

const TONE_ICON = { good: 'check', bad: 'warning', info: 'info', big: 'star' } as const;
const keys = new WeakMap<LogEntry, number>();
let last = 0;
/** 消息条各有各的号。点掉一条，后一条会补到原处，不能让紧跟着的那一下把它也收走 */
export function toastKey(l: LogEntry): number {
  if (!keys.has(l)) keys.set(l, ++last);
  return keys.get(l)!;
}
export function toastsHtml(list: readonly LogEntry[], more: number): string {
  return list.map((l, i) => `<button type="button" class="toast ${l.tone}" data-cmd="toast" data-arg="${toastKey(l)}" style="--i:${i}">${icon(TONE_ICON[l.tone], 16)}<span>${esc(l.text)}</span></button>`).join('') +
    (more > 0 ? `<button type="button" class="toast more" data-cmd="open" data-arg="codex:log">还有 ${more} 条</button>` : '');
}

export function menuHtml(s: GameState, muted: boolean): string {
  const me = s.civs[s.human];
  const offers = me ? s.offers.filter((o) => o.to === me.id && s.civs[o.from]!.alive).length : 0;
  const cov = me ? Math.round(ringStatus(s, me.id).coverage * 100) : 0;
  const m = (arg: string, text: string, ic: Parameters<typeof icon>[0], tip: string): string => btn('open', text, { arg, icon: ic, tip, label: text });
  return (
    (me ? m('tech', '科技', 'sci', '科技树（T）') + m('diplo', offers ? `外交 ${offers}` : '外交', 'covenant', '各部族（R）') + m('victory', '胜利', 'trophy', `四条路。光网绕过 ${cov}% 经度（V）`) : '') +
    m('codex:how', '月志', 'book', '玩法、地标、真与假（J）') +
    btn('mute', '', { icon: muted ? 'sound-off' : 'sound-on', tip: muted ? '打开声音（M）' : '静音（M）', label: '声音' }) +
    btn('open', '', { arg: 'menu', icon: 'menu', tip: '菜单（Esc）', label: '菜单' })
  );
}
