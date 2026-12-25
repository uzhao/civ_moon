/** 全屏窗口：科技树、外交、胜利之路、月志、信条、菜单。 */
import { BUILDING, DIFFICULTY, DOCTRINE, ERAS, ERA_GATE, RESOURCE, RULES, TECH, TECH_IDS, TRIBE } from '../content.ts';
import type { GameState, TechId } from '../types.ts';
import { MOON } from '../data/moon.ts';
import {
  bare, capitalOf, causes, check, citiesOf, complement, coolIn, covenant, dateOf, doctrineChoices, GIFT, gridPool, hasResource, holdOf, isLit, lack, loyalTo, menace,
  moodOf, pendingDoctrine, plan, ringStatus, sciAhead, scoreOf, showing, techCost, techPath, tooLate, turnsToSum, whyNotTech,
} from '../engine/index.ts';
import { bar, btn, esc, icon, int, signed, source, turns, type IconName } from './dom.ts';
import { FACTS, UNLOCKS, type Fact } from './describe.ts';
import { holdText } from './hud.ts';

export const shell = (title: string, body: string, o: { sub?: string; cls?: string; sticky?: boolean } = {}): string =>
  `<div class="sheet panel ${o.cls ?? ''}" role="dialog" aria-modal="true" tabindex="-1" aria-label="${esc(title)}"><header><h2>${esc(title)}</h2>${o.sub ? `<p>${o.sub}</p>` : ''}${o.sticky ? '' : btn('close-modal', '', { icon: 'close', cls: 'quiet x', label: '关闭' })}</header>${body}</div>`;

const factHtml = (f: Fact | undefined): string =>
  f ? `<p class="factline"><i class="tag t${'真实推演虚构'.indexOf(f.tag) / 2}">${f.tag}</i>${esc(f.text)}${source(f.source)}</p>` : '';

// ───────── 科技 ─────────

const byEra = ERAS.map((_, e) => TECH_IDS.filter((t) => TECH[t].era === e));
const COL = 100 / 5;
/** 前置关系连线：同纪从左侧绕，跨纪从右侧接左侧 */
function wires(have: (t: TechId) => boolean): string {
  const pos = (t: TechId): [number, number] => [TECH[t].era * COL, (byEra[TECH[t].era]!.indexOf(t) + 0.5) * COL];
  return TECH_IDS.flatMap((t) => TECH[t].pre.map((p) => {
    const [x0, y0] = pos(p);
    const [x1, y1] = pos(t);
    const l = x1 + 1.4;
    const d = TECH[p].era === TECH[t].era
      ? `M${x0 + 1.4},${y0} C${x0 - 0.9},${y0} ${l - 2.3},${y1} ${l},${y1}`
      : `M${x0 + COL - 1.4},${y0} C${x0 + COL + 1.6},${y0} ${l - 3},${y1} ${l},${y1}`;
    return `<path d="${d}" class="${have(p) ? 'on' : ''}"/>`;
  })).join('');
}

export function techHtml(s: GameState, focus: TechId | null): string {
  const me = s.civs[s.human]!;
  const sci = plan(s, me.id, s.turn + 1).sci;
  const ahead = sciAhead(s, me.id);
  const have = (t: TechId): boolean => me.techs.includes(t);
  const pick = focus ?? me.research ?? TECH_IDS.find((t) => whyNotTech(me, t) === null) ?? 'knap';
  const eta = (list: TechId[]): string => {
    const left = list.reduce((k, t) => k + techCost(t), 0) - me.insight;
    if (left <= 0) return '马上学会';
    return citiesOf(s, me.id).length ? turns(turnsToSum(ahead, left)) : '先安家再说';
  };
  const queue = me.research ? [me.research, ...me.plan] : [];
  const cols = byEra.map((list, e) => {
    const got = list.filter(have).length;
    const prev = e > 0 ? byEra[e - 1]!.filter(have).length : 0;
    return `<div class="era"><h3>${ERAS[e]}<small>${prev >= ERA_GATE[e]! ? `${got}/5` : `须先掌握上一纪 ${ERA_GATE[e]} 项`}</small></h3>` + list.map((t) => {
      const why = whyNotTech(me, t);
      const st = have(t) ? 'done' : me.research === t ? 'now' : why === null ? 'open' : 'shut';
      const q = queue.indexOf(t);
      return `<button type="button" class="tech ${st}${pick === t ? ' sel' : ''}" data-cmd="tech-focus" data-arg="${t}">${icon(`tech-${t}`, 26)}<span><b>${TECH[t].name}</b><small>${UNLOCKS[t].map((u) => icon(u.icon, 15)).join('')}</small></span>${st === 'done' ? icon('check', 16) : q > 0 ? `<em>${q + 1}</em>` : st === 'now' ? bar(me.insight / techCost(t), 'sci') : ''}</button>`;
    }).join('') + `</div>`;
  }).join('');
  const path = have(pick) ? [] : techPath(me, pick);
  const d = TECH[pick];
  const side =
    `<aside><div class="top">${icon(`tech-${pick}`, 44)}<div><h3>${d.name}</h3><small>${ERAS[d.era]}${have(pick) ? '，已掌握' : `，${techCost(pick)} 智`}</small></div></div>` +
    `<blockquote>${esc(d.quote)}</blockquote>` +
    `<ul class="unlocks">${UNLOCKS[pick].map((u) => `<li>${icon(u.icon, 22)}<span><b>${u.name}</b>${esc(u.text)}</span></li>`).join('')}</ul>` +
    factHtml(FACTS[`tech.${pick}`]) +
    (have(pick) ? '' : `<div class="begin">${path.length > 1 ? `<p>先要学会 ${path.slice(0, -1).map((t) => TECH[t].name).join('、')}</p>` : ''}${btn('research', me.research === pick && !me.plan.length ? '正在研究' : `开始研究，${eta(path)}`, { arg: pick, cls: 'main', icon: 'sci' })}</div>`) + `</aside>`;
  return shell('科技', `<div class="techs"><div class="tree" data-keep="tree"><div class="eras"><svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${wires(have)}</svg>${cols}</div></div>${side}</div>`, {
    cls: 'wide', sub: `每回合 ${int(sci)} 智，已攒 ${int(me.insight)}`,
  });
}

// ───────── 信条 ─────────

export function doctrineHtml(s: GameState): string {
  const e = pendingDoctrine(s.civs[s.human]!);
  return shell(`进入${ERAS[e]}`, `<div class="cards three">${doctrineChoices(e).map((id) =>
    `<button type="button" class="card" data-cmd="doctrine" data-arg="${id}"><h3>${DOCTRINE[id].name}</h3><p>${esc(DOCTRINE[id].desc)}</p></button>`).join('')}</div>`, {
    sub: '选一条信条，奉行到底。选了就不能改', sticky: true, cls: 'narrow',
  });
}

// ───────── 外交 ─────────

/** 两条并排的昼夜带：上面是我们的首都，下面是他们的，划线处是我们天黑而他们天亮的时辰 */
function dayPair(s: GameState, them: number): string {
  const a = capitalOf(s, s.human);
  const b = capitalOf(s, them);
  if (!a || !b) return '';
  const n = 24;
  let gain = 0;
  let theirs = 0;
  let ours = 0;
  let out = '';
  for (let k = 0; k < n; k++) {
    const x = isLit(s, a.tile, s.turn + 1 + k);
    const y = isLit(s, b.tile, s.turn + 1 + k);
    if (!x && y) gain++;
    if (!x) ours++;
    if (x && !y) theirs++;
    out += `<rect x="${k * 10}" y="0" width="10.3" height="11" class="${x ? 'lit' : 'dark'}"/><rect x="${k * 10}" y="13" width="10.3" height="11" class="${y ? 'lit' : 'dark'}"/>${!x && y ? `<rect x="${k * 10}" y="25.5" width="10.3" height="3" class="gain"/>` : ''}`;
  }
  const then = covenant(s, s.human, them) ? '' : '结盟后，';
  // 首都住在永昼峰上的没有黑夜，和同昼同夜不是一回事
  const say = !ours ? `我们的首都没有黑夜，用不着借光。${then}${theirs ? '他们天黑时能沾我们的光，' : ''}光路也能接进他们的城`
    : !gain ? '两家同昼同夜，结盟分不到光' : `${then}划线的 ${gain} 回合里他们亮着，我们的首都不动存光也能醒着${theirs ? '。反过来他们也一样' : ''}`;
  return `<figure class="pair"><svg viewBox="0 0 240 30" preserveAspectRatio="none" role="img" aria-label="双方首都未来二十四回合的昼夜对照">${out}</svg><figcaption>上为我们、下为他们首都的昼夜。${say}</figcaption></figure>`;
}

/** asking：点过一下、等着再点一下确认的那条命令 */
export function diplomacyHtml(s: GameState, asking = ''): string {
  const me = s.human;
  // 有提议等着答复的排最前：手机上一屏只看得到一家
  const asks = (c: GameState['civs'][number]): number => Number(s.offers.some((o) => o.from === c.id && o.to === me));
  const rows = s.civs.filter((c) => c.id !== me).sort((a, b) => asks(b) - asks(a)).map((c) => {
    const t = TRIBE[c.tribe];
    const r = s.relations[me]![c.id]!;
    if (!r.met) return `<article class="civ unmet"><div class="face">${icon('search', 34)}</div><div><h3>未曾谋面</h3><p class="dim">${esc(t.home)}那边似乎有灯火</p></div></article>`;
    if (!c.alive) return `<article class="civ unmet"><div class="face">${icon('night', 34)}</div><div><h3>${t.name}</h3><p class="dim">他们的灯已经全部熄灭</p></div></article>`;
    const offer = s.offers.find((o) => o.from === c.id && o.to === me);
    const mood = moodOf(c.attitude[me]!);
    const line = offer ? (offer.kind === 'peace' ? '打够了。各自回去晒太阳吧。' : t.pact) : r.war ? t.angry : r.covenant ? t.pact : t.greet;
    const why = (a: Parameters<typeof check>[2]): string | null => check(s, me, a);
    const lamps = bare(s, c.id).length;
    // 毁约和宣战收不回来，要点两下
    const grave = (t: 'break' | 'war', text: string, sure: string, ic: IconName, tip: string): string => {
      const arg = `${t}:${c.id}`;
      const on = asking === arg;
      return btn('diplo', on ? sure : text, { arg, icon: ic, cls: `grave ${on ? 'sure' : t === 'war' ? 'danger' : ''}`, why: why({ t, civ: c.id }), tip });
    };
    // 他们另外和谁结了盟。没见过面的不报名字
    const theirs = s.civs.filter((o) => o.id !== me && o.id !== c.id && covenant(s, c.id, o.id));
    const pals = theirs.filter((o) => s.relations[me]![o.id]!.met).map((o) => TRIBE[o.tribe].name);
    if (theirs.length > pals.length) pals.push(`${theirs.length - pals.length > 1 ? '两' : '一'}个没见过的部族`);
    const minds = causes(s, c.id, me).filter((x) => Math.abs(x.n) >= 3).sort((a, b) => Math.abs(b.n) - Math.abs(a.n)).slice(0, 4).map((x) => `${x.text} ${signed(x.n)}`).join('，');
    const state = (c.alarm >= 0 && menace(s, c) ? `<i class="badge war">${icon('warning', 14)}离赢不远</i>` : '') + (r.war ? `<i class="badge war">${icon('war', 14)}交战</i>` : r.covenant ? `<i class="badge pact">${icon('covenant', 14)}盟约</i>` : '<i class="badge">和平</i>');
    const acts = offer
      ? btn('answer', offer.kind === 'peace' ? '同意停战' : '缔结盟约', { arg: `${c.id}:1`, cls: 'main', icon: offer.kind === 'peace' ? 'peace' : 'covenant' }) + btn('answer', '回绝', { arg: `${c.id}:0` })
      : r.war ? btn('diplo', '提议停战', { arg: `peace:${c.id}`, icon: 'peace', why: why({ t: 'peace', civ: c.id }) })
      : (r.covenant ? grave('break', '废除盟约', '确定毁约？', 'cut', '首都夜里不再有他们供光，他们也会记仇') : btn('diplo', '缔结昼夜盟约', { arg: `covenant:${c.id}`, icon: 'covenant', cls: 'main', why: why({ t: 'covenant', civ: c.id }) })) +
        btn('diplo', `赠 ${GIFT} 光`, { arg: `gift:${c.id}`, icon: 'gift', why: why({ t: 'gift', civ: c.id }), tip: '趁他们天黑时送，人情加倍' }) +
        (r.covenant && s.turn >= RULES.signalTurn && lamps ? btn('diplo', `请他们伪装 ${lamps} 座城，${lamps * RULES.hushCost} 光`, { arg: `hush:${c.id}`, icon: 'proj-conceal', why: why({ t: 'hush', civ: c.id }), tip: '来客抬头只看正面。他们在正面的城会马上蒙上灰，睡着的也算；往后再添的也照办' }) : '') +
        (r.covenant ? '' : grave('war', '宣战', '确定宣战？', 'war', '开战后，至少 6 回合他们才肯谈停战'));
    const caps = citiesOf(s, c.id).length;
    return (
      `<article class="civ" style="--c:${t.color}"><canvas class="face" data-portrait="${c.tribe}" width="1" height="1"></canvas><div>` +
      `<h3>${t.name}<small>${t.leader}，${t.home}</small>${state}</h3><blockquote>${esc(line)}</blockquote>` +
      `<p class="dim">态度${mood}，${caps} 座城，昼夜互补 ${Math.round(complement(s, me, c.id) * 100)}%</p>${minds ? `<p class="dim">他们看重的：${minds}</p>` : ''}${pals.length ? `<p class="dim">和${pals.join('、')}有盟约${r.war || r.covenant ? '' : '，向他们宣战，盟友也会记仇'}</p>` : ''}${r.war ? '' : dayPair(s, c.id)}<div class="acts">${acts}</div></div></article>`
    );
  }).join('');
  // 自己成了众矢之的，说清楚还有几回合、谁会留下
  const mine = s.civs[me]!;
  const friend = loyalTo(s, me);
  const wait = RULES.alarm.grace - mine.alarm;
  const allied = s.civs.some((o) => covenant(s, me, o.id));
  const alarm = mine.alarm < 0 ? '' : !menace(s, mine)
    ? `<p class="note">${icon('warning', 16)}<span>风头过去了，再过 ${coolIn(mine)} 回合各家才消气。在那之前，没人肯和我们结盟，也没人肯停战</span></p>`
    : `<p class="note">${icon('warning', 16)}<span>我们离赢不远了，各家都坐不住。${wait > 0 ? `${wait} 回合后` : '从现在起'}，${allied ? '盟友会逐个毁约，' : ''}旁人会逐个宣战。${friend >= 0 ? `${TRIBE[s.civs[friend]!.tribe].name}和我们架着光路，会留下` : allied ? '盟友里和谁架着光路、交情又最深，谁就会留下' : '眼下没有盟友，也没人肯再结盟了，守好首都和光路'}</span></p>`;
  return shell('外交', `<div class="civs" data-keep="civs">${alarm}${rows}</div>`, { sub: '天然的盟友在月球另一面，天然的对手和你同一个时区' });
}

// ───────── 胜利 ─────────

export function victoryHtml(s: GameState): string {
  const me = s.civs[s.human]!;
  const ring = ringStatus(s, me.id);
  const mine = citiesOf(s, me.id);
  const cap = capitalOf(s, me.id);
  const caps = s.cities.filter((c) => c.capitalOf >= 0);
  const alive = s.civs.filter((c) => c.alive && c.id !== me.id);
  const step = (ok: boolean, text: string): string => `<li class="${ok ? 'ok' : ''}">${icon(ok ? 'check' : 'chevron-right', 15)}${text}</li>`;
  const need = holdOf(me);
  const hot = (id: number, text: string): string => `<li style="--c:${TRIBE[s.civs[id]!.tribe].color}"><i></i>${text}</li>`;
  const heard = s.turn >= RULES.signalTurn;
  const rivals = alive.filter((c) => s.relations[me.id]![c.id]!.met).flatMap((c) => {
    const n = TRIBE[c.tribe].name;
    const out: string[] = [];
    const cov = ringStatus(s, c.id);
    if (c.ringOn) out.push(hot(c.id, `${n}的光环已经闭合，${holdText(s, holdOf(c) - c.ringHeld)}`));
    else if (cov.coverage > 0.35) out.push(hot(c.id, `${n}的光网绕过 ${Math.round(cov.coverage * 100)}% 经度`));
    if (c.arkArrives >= 0) out.push(hot(c.id, `${n}的奔蓝舟 ${c.arkArrives - s.turn} 回合后抵达`));
    else if (c.arkBuilt) out.push(hot(c.id, `${n}造好了奔蓝舟，${!heard ? `在等第 ${RULES.signalTurn} 回合的信号` : tooLate(s) ? '但已经赶不上来客' : '正在攒光'}`));
    else if (s.cities.some((x) => x.civ === c.id && x.buildings.includes('massdriver'))) out.push(hot(c.id, `${n}建成了质量投射器`));
    const k = caps.filter((x) => x.civ === c.id).length;
    if (k > 1) out.push(hot(c.id, `${n}占着 ${k} 座首都${c.capsHeld >= 0 ? `，${holdText(s, RULES.capitals.hold - c.capsHeld)}` : ''}`));
    return out;
  });
  const board = s.civs.filter((c) => c.alive).map((c) => ({ c, n: scoreOf(s, c.id) })).sort((a, b) => b.n - a.n);
  const top = Math.max(1, board[0]?.n ?? 1);
  // 舟从有投射器的城发射，算的是那座城的光网；有好几座就取最满的
  const pads = mine.filter((c) => c.buildings.includes('massdriver')).sort((a, b) => gridPool(s, b) - gridPool(s, a));
  const pool = pads[0] ? gridPool(s, pads[0]) : 0;
  const ore = BUILDING.massdriver.needs!;
  // 睡着的城现在看不见，天亮就醒了，一样要伪装
  const lamps = (civ: number): [number, string] => {
    const all = bare(s, civ);
    const n = all.length - showing(s, civ).length;
    return [all.length, `${all.length} 座${n ? `（${n} 座睡着，天亮会醒）` : ''}`];
  };
  const strangers = alive.filter((c) => !s.relations[me.id]![c.id]!.met).length;
  const { capitals: cs, score: k } = RULES;
  const cards =
    `<div class="card"><h3>${icon('ring', 22)}日不落</h3><p>让光网绕月球一整圈，太阳就永远照着你的某座城</p>${bar(ring.coverage, 'light')}<ul>${step(ring.coverage >= 1, `光网绕过 ${Math.round(ring.coverage * 100)}% 经度。盟友的光路也算，南北纬 ${RULES.ringLat}° 以外的不算`)}${step(ring.own >= RULES.ringShare, `自己架的占到半圈（现在 ${Math.round(ring.own * 100)}%）`)}${step(ring.closed, '首尾相接')}${step(false, `守住 ${need} 回合${me.ringHeld ? `（已 ${me.ringHeld}）` : ''}。会「超导索」、信「燃灯派」，各少守 ${RULES.cableSave} 回合`)}</ul></div>` +
    `<div class="card"><h3>${icon('proj-ark', 22)}奔蓝</h3><p>举国熄灯，只为送出一艘去蓝星的船</p><ul>${step(pads.length > 0, `建成「${BUILDING.massdriver.name}」${pads.length ? '' : hasResource(s, me.id, ore) ? `，要用的「${RESOURCE[ore].name}」已经有了` : `。${lack(s, me.id, ore)}`}`)}${step(me.arkBuilt, '造好奔蓝舟')}${step(heard, `第 ${RULES.signalTurn} 回合收到信号，才有人肯上船`)}${step(me.arkArrives >= 0 || pool >= RULES.arkEnergy, `发射城的光网存够 ${RULES.arkEnergy} 光${me.arkArrives >= 0 ? '，已经升空' : pads.length ? `（现在 ${int(pool)}）` : ''}`)}${step(me.arkArrives >= 0, me.arkArrives >= 0 ? `还有 ${me.arkArrives - s.turn} 回合到。发射城不能丢` : tooLate(s) ? `要飞 ${RULES.arkFlight} 回合，已经赶不上来客了` : `${me.arkBuilt && pads[0] ? `到「${esc(pads[0].name)}」里点「发射奔蓝舟」。` : ''}最迟第 ${RULES.lastTurn - RULES.arkFlight} 回合发射，飞 ${RULES.arkFlight} 回合。途中举国冬眠，发射城丢了船也就没了`)}</ul></div>` +
    `<div class="card"><h3>${icon('capital', 22)}征服</h3><p>${'零一二三四'[cs.need]}座首都升起你的帆，自己的也算</p><ul>${caps.map((c) => step(c.civ === me.id, s.relations[me.id]![c.capitalOf]!.met || c.capitalOf === me.id ? `${TRIBE[s.civs[c.capitalOf]!.tribe].name}的「${esc(c.name)}」` : '某处未知的灯火')).join('')}${step(false, `占满 ${cs.need} 座后守 ${cs.hold} 回合${me.capsHeld >= 0 ? `（已 ${me.capsHeld}）` : ''}`)}</ul></div>` +
    `<div class="card"><h3>${icon('proj-conceal', 22)}大静默</h3><p>来客落地那天，正面看不见一盏灯，而且人人与你有盟约</p><ul>${step(heard, `第 ${RULES.signalTurn} 回合收到信号，之后可造「伪装」，也能请盟友伪装`)}${step(!lamps(me.id)[0], `我们在正面没伪装的城：${lamps(me.id)[1]}`)}${alive.filter((c) => s.relations[me.id]![c.id]!.met).map((c) => {
      const [n, say] = lamps(c.id);
      const pact = covenant(s, me.id, c.id);
      return step(pact && !n, `${TRIBE[c.tribe].name}：${pact ? '有盟约' : '没有盟约'}，正面没伪装的城 ${say}`);
    }).join('')}${strangers ? step(false, `还有 ${strangers} 个部族没见过面`) : ''}</ul></div>`;
  return shell('四条路', `<div class="scroll" data-keep="vic"><div class="cards two">${cards}</div>` +
    (rivals.length ? `<h3 class="sec">别人走到哪了</h3><ul class="rivals">${rivals.join('')}</ul>` : '') +
    `<h3 class="sec">若都没走通，第 ${RULES.lastTurn} 回合比灯火</h3><ol class="board">${board.map(({ c, n }) => `<li style="--c:${TRIBE[c.tribe].color}"><span>${c.id === me.id || s.relations[me.id]![c.id]!.met ? TRIBE[c.tribe].name : '？？？'}</span>${bar(n / top)}<b>${n}</b></li>`).join('')}</ol><p class="dim">每人 ${k.pop} 分，每座城 ${k.city}，每项科技 ${k.tech}，每座奇观 ${k.wonder}，每处地标 ${k.landmark}，夺来的首都每座 ${k.capital}，光网绕满一圈 ${k.ring}</p></div>`);
}

// ───────── 月志 ─────────

const HOW: [string, string][] = [
  ['怎么算赢', `一局四个月日，共 ${RULES.lastTurn} 回合，来客在末回合落到静海。谁先走通一条路，谁当场就赢：光网绕月一整圈并守住，叫日不落；把一艘船送去蓝星，叫奔蓝；占住 ${RULES.capitals.need} 座首都，叫征服。都没走通，就等来客落地：那天正面一盏灯也看不见，而且人人与你有盟约，你就赢下大静默；不然比谁家灯火最盛。同一回合有两家走通，灯火盛的算赢；两艘船同到，先升空的算赢。「胜利」里写着每条路还差什么。`],
  ['四样东西', '光用来过夜，也能拿去急造和送人。料用来造东西。水攒够了添人。智用来学科技。'],
  ['光是命脉', `一个月日 24 回合，一半白天一半黑夜。城里每人每回合白天耗 ${RULES.dayUpkeep} 光，夜里耗 ${RULES.nightUpkeep} 光，入夜后整座城每回合另要 ${RULES.nightBase} 光取暖。光从阳光、地热和机器里来，存在电池里。每座城有一支队伍不耗光，全国另加 ${RULES.freeUnits} 支，斥候也算；再多的，每支每回合耗 ${RULES.unitUpkeep} 光。第 ${RULES.eclipses[0]} 回合有一次赤环：蓝星挡住太阳，正面黑一回合。`],
  ['白天干活，夜里看星星', '黑暗中的格子产料减半，夜里的智识翻倍。市民会自己换班：白天下地，入夜回城观星，一人添 1 智，翻倍后是 2。你只管定侧重：定成「生长」的城，夜里改去汲霜，一人得 1 水。'],
  ['睡觉不丢人', '存光用尽的城会冬眠：睡着不费光，水照收，人照添，别的活都停下（穴居部睡着也能干一半），防御减半。夜里攒够了光会醒一阵，天亮自然都醒。'],
  ['往东西走', '太阳每回合向西走两列格子。两座城在东西方向离得越远，越能互相供光。学会「镜塔」后就能架光路，把电池连在一起。光路越长，每格越贵。连成一片的光路叫光网；光网绕月一圈、首尾相接，就成了光环。'],
  ['借别人的白天', `两族见了面、处得来，就能结昼夜盟约。你的首都天黑时，只要有一位盟友的首都还亮着，你的首都守夜就不用自己出光，多养军队的光也一并免掉，盟友并不多掏；反过来他们也一样。所以要找月球另一面的。光路也能架进盟友的城，不共用电池，但算进光环。只有一样要防：${RULES.siege.units} 支以上敌军站到首都外两格内，盟友的光就送不进来了。`],
  ['快赢了会遭围堵', `谁的光网绕过 ${Math.round(RULES.alarm.coverage * 100)}% 的经度，其中自己架的又不少于 ${Math.round(RULES.alarm.coverage * RULES.ringShare * 100)}%，或者造好了奔蓝舟，各家就坐不住：${RULES.alarm.grace} 回合后，盟友逐个毁约，旁人逐个宣战。只有和他架着光路、交情最深的那位盟友会留下。`],
  ['队伍也怕黑', '晒着太阳体光就满。黑暗里，正面有蓝星照着，两回合掉一格；背面一回合掉一格。归零会冻僵：一回合只挪得动一格，掉血，但不致死，晒到太阳就缓过来。驻进亮着灯的城能取暖。顺着光路走不受地形拖累。'],
  ['剪光路', '战斗队伍站到敌人的光路上，占满一回合就能剪断。对方醒着的城，两格之内剪不了。自己的光路断了，派人走到断口上立刻接好；没人管的话，等敌人走开，两三回合后也会自己接上。'],
  ['敌人睡了吗', `头一个月日里谁也不能开战。黑暗中战力打七五折，看的是队伍脚下那一格；冬眠的城防御减半。趁他们睡着时动手，自己站在黑里也划算，只有镜阵要等天亮。最后一下得由近战队伍来打，远程占不了城。`],
  ['城会还手', '醒着的城每回合打一次两格内最弱的敌人，进了真空纪能打三格，路过的拓荒队也不放过；躲在自家城里的打不着。睡着的城不还手。给队伍指路时，会在哪座城底下挨打，终点旁边写着。'],
  ['无帆者', `没有背帆的同类，只在黑暗里出没，天一亮就得躲起来。他们偷光，也剪光路，一样要占满一回合才剪得断。主动出击打倒一个，能夺回 ${RULES.spoils} 光；被城炮打倒的不算。`],
  ['操作', '点一下队伍，再点发亮的格子，就走过去；要去更远的地方，或者走进自己的城，先按「前往」再点，用鼠标的也可以直接按右键。没选队伍时点格子，看那里有什么。触屏上长按一格也是看，双指缩放，长按按钮看说明。点一下右上角的消息，镜头就跳到出事的地方。'],
  ['快捷键', '回车：下一步。空格：跳过这支队伍。B 建城，G 前往，E 探索，F 驻守，Z 待命，X 剪光路。T 科技，R 外交，V 胜利，J 月志。Y 显示产出，C 回首都，N 快进，+ − 缩放，方向键平移。右键：让选中的队伍前往。'],
];
const CREDITS: [string, string][] = [
  ['影像', '月球勘测轨道飞行器广角相机彩色拼图，NASA / GSFC / 亚利桑那州立大学；经 NASA 科学可视化工作室「CGI Moon Kit」整理'],
  ['高程', '月球轨道器激光高度计 LOLA，NASA / GSFC'],
  ['钛与钍', '月球勘探者号伽马射线谱仪元素丰度，NASA 行星数据系统'],
  ['地名', '国际天文学联合会行星系统命名工作组，美国地质调查局月面地名库'],
];
const TOPIC: Record<string, string> = {
  'res.ice': '水冰', 'res.moss': '晶苔', 'res.bladder': '气囊果', 'res.vent': '地热裂隙', 'res.tube': '熔岩管', 'res.iron': '陨铁', 'res.glass': '冲击玻璃', 'res.ilmenite': '钛铁矿', 'res.kreep': '克里普岩',
  'world.terminator': '昼夜线', 'world.day': '一个月日', 'world.earthshine': '地照', 'world.eclipse': '赤环', 'world.peak': '永昼峰', 'world.psr': '永夜坑', 'world.deep': '一米以下',
  'world.landing': '静海基地', 'world.ring': '月球环', 'world.silence': '无声', 'world.range': '投掷',
};
/** 为了好玩而偏离真实的地方，逐条交代 */
const BENT: [string, string][] = [
  ['时间', `一回合约 29.5 小时，第 ${RULES.lastTurn} 回合对准 1969 年 7 月 20 日 20:17（世界时）。往回数，第 1 回合便是 ${dateOf(1).getUTCMonth() + 1} 月 ${dateOf(1).getUTCDate()} 日。`],
  ['赤环', `第 ${RULES.eclipses[0]} 回合的日食真有其事：1969 年 4 月 2 日。但那天只是半影食，月面不会全黑，历时也远不到一回合。真正的铜红色要等月全食。`],
  ['永昼峰', '真实的峰顶大约有九成多的时间见得到太阳，这里当作永不天黑，只有赤环例外。'],
  ['山脊', '山脊早一回合见太阳、晚一回合天黑。方向没错，幅度夸大了三倍左右。'],
  ['两极', '六边形铺不平一个球。越近两极，格子被拉得越宽，极区看上去比实际大得多。'],
  ['极区的样子', '极区的影像摊成平面会被拉花，所以纬度六七十度往上，画面逐渐换成程序生成的坑坑洼洼。格子上写的高程、钛和钍仍是实测值。'],
  ['添的几处', `有 ${MOON.filler.length} 处陨铁、玻璃、裂隙和钛铁矿是为了让各部族都有得用而添的，位置是编的。`],
  ['地照', '月球的夜里，正面确实有蓝星照着，亮度约是地上满月的几十倍。至于能让小帆人的背帆多撑一回合，是编的。'],
  ['观星', '月面没有大气散射阳光，白天只要把四周晒亮的东西挡在视线外，也能看见星星，只是不容易。游戏里让夜里观星的收成翻倍，好让夜晚也有事可做。'],
];
const topicName = (k: string): string => TOPIC[k] ?? TECH[k.replace('tech.', '') as TechId]?.name ?? k;

export function codexHtml(s: GameState | null, tab: string): string {
  const tabs = [['how', '怎么玩'], ['land', '地标'], ['true', '真与假'], ...(s ? [['log', '大事记']] : []), ['credit', '出处']] as [string, string][];
  let body = '';
  if (tab === 'how') body = `<dl class="how">${HOW.filter(([a]) => a !== '快捷键' || !globalThis.matchMedia?.('(hover: none)').matches).map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>`;
  else if (tab === 'land') {
    const got = s && s.human >= 0 ? s.civs[s.human]!.landmarks : MOON.landmarks.map((l) => l.id);
    const list = MOON.landmarks.filter((l) => got.includes(l.id));
    body = `<p class="dim">${s && s.human >= 0 ? `见过 ${list.length}/${MOON.landmarks.length}` : `共 ${list.length}`} 处。都是真实的地方，坐标也是真的</p><ul class="lands">${list.map((l) => {
      // 链接放在卡片右上角。Toy 里不是链接，而且网站名长，放那儿会压住地名，就接在正文后面
      const card = `<b>${esc(l.zh)}</b><small>${esc(l.en)}</small><span>${(globalThis.TOY && esc(l.fact) + source(l.source)) ?? esc(l.fact)}</span>`;
      return `<li>${s ? `<button type="button" data-cmd="fly" data-arg="${l.tile}">${card}</button>` : `<div>${card}</div>`}${(globalThis.TOY && '') ?? source(l.source)}</li>`;
    }).join('')}</ul>`;
  } else if (tab === 'true') {
    body = (['真实', '推演', '虚构'] as const).map((tag, i) => {
      const list = Object.entries(FACTS).filter(([, f]) => f.tag === tag);
      return `<h3 class="sec"><i class="tag t${i}">${tag}</i>${['已被证实', '有依据，但还没人做到', '这个故事自己编的'][i]}</h3><dl class="facts">${list.map(([k, f]) => `<dt>${topicName(k)}</dt><dd>${esc(f.text)}${source(f.source)}</dd>`).join('')}</dl>`;
    }).join('') + `<h3 class="sec">为了好玩改过的事</h3><dl class="facts">${BENT.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl>`;
  } else if (tab === 'log' && s) {
    body = `<ul class="log">${s.log.filter((l) => l.civ === -1 || l.civ === s.human).reverse().map((l) => `<li class="${l.tone}"><small>第 ${l.turn} 回合</small>${l.tile >= 0 ? `<button type="button" data-cmd="fly" data-arg="${l.tile}">${esc(l.text)}</button>` : esc(l.text)}</li>`).join('')}</ul>`;
  } else body = `<dl class="how">${CREDITS.map(([a, b]) => `<dt>${a}</dt><dd>${b}</dd>`).join('')}</dl><p class="dim">棋盘上每一格的地形、高程、钛和钍都由这些实测数据算出。小帆人、晶苔、气囊果和岩缝里的管虫是虚构的。</p>`;
  return shell('月志', `<div class="seg tabs" role="tablist">${tabs.map(([k, n]) => btn('open', n, { arg: `codex:${k}`, cls: 'flat', pressed: tab === k })).join('')}</div><div class="scroll" data-keep="codex-${tab}">${body}</div>`);
}

// ───────── 菜单 ─────────

export interface Prefs { grid: boolean; still: boolean; yields: boolean; auto: boolean; mute: boolean }
export function menuModalHtml(s: GameState | null, p: Prefs, muted: boolean, sure: boolean, kept: boolean): string {
  const sw = (k: string, on: boolean, name: string, note: string): string =>
    `<button type="button" class="switch" role="switch" aria-checked="${on}" data-cmd="pref" data-arg="${k}"><span>${name}<small>${note}</small></span><i></i></button>`;
  return shell('菜单', `<div class="scroll">${sw('mute', !muted, '声音', '月球没有空气，听到的都是地面传来的震动')}${sw('grid', p.grid, '网格', '显示六边形边界')}${sw('yields', p.yields, '产出', '在每格上标出光、料、水、智')}${sw('auto', p.auto, '自动选下一支队伍', '队伍走完后跳到下一支还能走的队伍')}${sw('still', p.still, '减少动画', '关掉摆动、飘移和镜头滑行')}` +
    `<div class="acts">${btn('open', '月志', { arg: 'codex:how', icon: 'book' })}${s ? btn('restart', s.human < 0 ? '回到开始画面' : sure ? '确定放弃这一局？' : '重新开始', { icon: 'undo', cls: sure ? 'danger' : '' }) : ''}</div>` +
    (s && s.human >= 0 ? `<p class="dim saved">难度「${DIFFICULTY[s.difficulty]!.name}」。${kept ? '每回合自动存档在这台设备的浏览器里' : '这里存不了档，关掉页面，这一局就没了'}</p>` : '') + `</div>`, { cls: 'narrow' });
}
