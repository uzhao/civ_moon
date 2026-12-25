/** 首领的话：只在相关的时刻出现一次，代替说明书。 */
import { RULES } from '../content.ts';
import type { City, GameState } from '../types.ts';
import {
  besieged, capitalOf, citiesOf, cityAt, covenant, forecastDay, frostIn, frozen, hasTech, isEclipse, isLit, isNearSide, itemCost, linkSpan, linkStands, liveLinks, menace, nightAhead,
  resourceAt, turnsToFlip, turnsUntil, unitsOf, type NightAhead,
} from '../engine/index.ts';
import { TURNS_PER_DAY, dist, within } from '../geo.ts';

export interface HintCtx { unit: number; city: number }
interface Hint { id: string; when: (s: GameState, c: HintCtx) => boolean; text: (s: GameState) => string }

const cap = (s: GameState) => capitalOf(s, s.human);
const allied = (s: GameState): boolean => s.civs.some((o) => covenant(s, s.human, o.id));
const settler = (s: GameState) => unitsOf(s, s.human).find((u) => u.type === 'settler');
/** 趁天黑前垒好热石堆，能多醒到几回合；来不及、已经有了、或者垒了也白垒的，返回 0 */
function withStones(s: GameState, c: City, n: NightAhead): number {
  if (c.buildings.includes('stones') || [c.item, ...c.queue].some((q) => q?.k === 'building' && q.id === 'stones')) return 0;
  if (turnsUntil(forecastDay(s, c), itemCost(s, c, { k: 'building', id: 'stones' }) - c.stock, (y) => y.prod) >= n.dusk) return 0;
  const more = nightAhead(s, c, 'stones')!.awake;
  return more > n.awake ? more : 0;
}
/** 关了守夜的城，光再多，入夜也睡 */
const OFF = '「守夜」关着，一入夜全城就睡';
/** 斥候已经派出去了，或者正在造 */
const scouted = (s: GameState): boolean => unitsOf(s, s.human).some((u) => u.type === 'scout') || citiesOf(s, s.human).some((c) => [c.item, ...c.queue].some((q) => q?.k === 'unit' && q.id === 'scout'));
/** 有人正踩在我们的光路上动剪子，或者已经剪断了 */
const snipped = (s: GameState): boolean => s.links.some((l) => l.civ === s.human && linkStands(s, l) && (l.cutTile >= 0 || s.units.some((u) => u.order === 'cut' && u.civ !== s.human && l.path.includes(u.tile))));

export const HINTS: Hint[] = [
  { id: 'found', when: (s) => s.turn <= 3 && !cap(s), text: (s) => {
    const u = settler(s);
    const tube = u && within(u.tile, 2).find((t) => resourceAt(s, t) === 't');
    if (u && tube === u.tile) return '先安家。脚下就是熔岩管，按「建城」住进去：夜里取暖省一半光，也更好守。';
    if (tube !== undefined) return '先安家。旁边那个黑洞口是熔岩管，走过去按「建城」：住在里面，夜里取暖省一半光，也更好守。';
    return '先安家。选中拓荒队按「建城」，就地扎营就行。旁边浅绿色的格子也是好地方：有的从不天黑，有的底下藏着熔岩管，夜里省光。';
  } },
  { id: 'build', when: (s) => !!cap(s) && !cap(s)!.item && s.turn <= TURNS_PER_DAY, text: (s) => {
    const c = cap(s)!;
    const n = nightAhead(s, c);
    // 斥候已经在路上的，就劝他添拓荒队
    // 只剩一个人的城派不出拓荒队
    const settle = c.pop > 1 ? '攒一支拓荒队，趁早多占一处' : '造一支守城的队伍，等城里添了人再派拓荒队';
    const go = !scouted(s) ? '派个斥候去认路' : c.pop > 1 ? '攒一支拓荒队' : settle;
    if (!n) return `城里要有事做。峰顶没有黑夜，别处的人睡觉时你还醒着：${scouted(s) ? '' : '先造个斥候去认路，再'}${settle}。`;
    // 赤环只黑这一回合，不能当成夜里
    if (!isLit(s, c.tile) && !(isEclipse(s.turn) && isNearSide(c.tile))) return `城里要有事做。现在还黑着，${turnsToFlip(s, c.tile)} 回合后天亮：${c.buildings.includes('stones') ? `趁着还醒，${go}` : `先垒「热石堆」，能多存一些光，再${go}`}。`;
    const say = `城里要有事做。${n.dusk} 回合后天黑，一黑就是 ${n.length} 回合。`;
    if (n.awake >= n.length) return `${say}${c.buildings.includes('stones') ? '热石堆存下的光够醒一整夜' : '照现在的存法，能一直醒到天亮'}。先${go}。`;
    if (!c.vigil) return `${say}${OFF}。先${go}。`;
    if (c.buildings.includes('stones')) return `${say}照现在的存法能醒 ${n.awake} 回合。热石堆有了，接下来${scouted(s) ? '' : '派个斥候去认路，再'}${settle}。`;
    const more = withStones(s, c, n);
    return `${say}照现在的存法只能醒 ${n.awake} 回合，${more ? `先垒一座「热石堆」，就能醒 ${more} 回合。` : `添什么都来不及了：先${go}，夜里睡一觉也不亏。`}`;
  } },
  { id: 'second', when: (s) => !!cap(s) && s.turn <= 16 && !!settler(s), text: () => '另一支拓荒队别挨着首都落脚。往东或往西走六七格再建城：两地天黑的时刻错开，学会「镜塔」架起光路，就能轮流给对方供光。浅绿的格子只是眼下看得见的好地，往外探一探还有更好的。' },
  { id: 'dial', when: (s) => s.turn >= 2 && !!cap(s), text: () => '左上角是晷盘：半明半暗的环就是昼夜，太阳绕着它走，一回合两列格子。圆点是城，蓝点是蓝星，它从来不动。' },

  // 眼前的麻烦排在日程前面
  { id: 'dark', when: (s) => unitsOf(s, s.human).some((u) => !frozen(u) && cityAt(s, u.tile)?.civ !== s.human && frostIn(s, u) <= 4), text: () => '有队伍的体光快见底了。让他们走回阳光里，或者进一座亮着灯的城，不然会冻僵。冻僵不会死，可谁路过都能收拾他们。' },
  { id: 'fallen', when: (s) => !!cap(s) && s.cities.some((c) => c.capitalOf === s.human && c.civ !== s.human), text: (s) =>
    `首都丢了，灯还没灭完：首都挪到了「${cap(s)!.name}」，${allied(s) ? '盟友的光也改送那里，' : ''}夜里它最后一个睡。先让剩下的城都有人守，再挑他们天黑、满城睡着的时候打回去。` },
  { id: 'siege', when: (s) => { const c = cap(s); return !!c && besieged(s, c); }, text: (s) => allied(s)
    ? '两支敌军堵在城外，盟友的光送不进来了。打退一支，外面只剩一支时，光就又通了。'
    : '两支敌军堵在城外。留一支队伍守城，趁全城还醒着就动手：等存光用尽，人都睡下，防御就只剩一半了。' },
  { id: 'cut', when: snipped, text: () => '有人盯上了我们的光路。剪线要占满一回合，派队伍去把他赶开；断了也别慌，走到断口上立刻接好。' },
  // 光网塌了、船赶不上了，就别再说离赢不远
  { id: 'alarm', when: (s) => s.civs[s.human]!.alarm >= 0 && !!menace(s, s.civs[s.human]!), text: (s) => {
    const soon = s.civs[s.human]!.alarm < RULES.alarm.grace ? '再过几回合' : '从现在起';
    return allied(s)
      ? `我们离赢不远了，各家都坐不住。${soon}，盟友会逐个毁约，旁人会逐个宣战。想留住一位朋友，趁早把光路架进他的城。`
      : `我们离赢不远了，各家都坐不住。${soon}，旁人会逐个宣战。眼下没有盟友，多派几支队伍，守好首都和光路。`;
  } },
  { id: 'lastcall', when: (s) => {
    const me = s.civs[s.human]!;
    const last = RULES.lastTurn - RULES.arkFlight;
    return me.arkBuilt && me.arkArrives < 0 && s.turn > last - 5 && s.turn <= last;
  }, text: () => `奔蓝舟要飞 ${RULES.arkFlight} 回合，最迟第 ${RULES.lastTurn - RULES.arkFlight} 回合得升空，再晚来客就先到了。光还不够的话，让各城都去「聚能」。` },

  { id: 'eclipse', when: (s) => { const c = cap(s); return !!c && s.turn === RULES.eclipses[0]! + 1 && isNearSide(c.tile) && isLit(s, c.tile) && !!nightAhead(s, c); }, text: (s) => {
    const n = nightAhead(s, cap(s)!)!;
    return `刚才那是彩排，蓝星只挡了太阳一回合。${n.dusk} 回合后真的天黑，要黑 ${n.length} 回合，${cap(s)!.vigil ? `照现在的存法能醒 ${n.awake} 回合` : OFF}。`;
  } },
  { id: 'dusk', when: (s) => { const c = cap(s); return !!c && isLit(s, c.tile) && turnsToFlip(s, c.tile) <= 4 && !!nightAhead(s, c); }, text: (s) => {
    const c = cap(s)!;
    const n = nightAhead(s, c)!;
    if (!c.vigil) return `天快黑了。这一夜长 ${n.length} 回合，${OFF}：不费光，水照收。想留人观星，就在城里把「守夜」打开。在外的队伍也该往回走了。`;
    const say = `天快黑了。这一夜长 ${n.length} 回合，能醒 ${n.awake} 回合。`;
    if (n.awake >= n.length) return `${say}存的光够用，城里不用操心，倒是在外的队伍该往回走了。`;
    // 天黑前城里自会多派人晒太阳，改侧重多半多醒不了；要多醒，得把电池做大
    return `${say}点开城市，那条带子就是接下来一整个昼夜。${withStones(s, c, n) ? '想多醒一会儿，现在垒「热石堆」还来得及。' : '能存的光就这些，夜里睡一觉也不亏；想多醒，天亮以后早点添能储光的。'}在外的队伍也该往回走了。`;
  } },
  { id: 'sleep', when: (s) => { const c = cap(s); return !!c && !c.awake; }, text: (s) => {
    const { vigil } = cap(s)!;
    const why = vigil ? '光用完了，全城睡下' : '没留人守夜，全城睡下了';
    const idle = s.civs[s.human]!.tribe === 'proc' ? '活也还干着一半' : '只是不干活';
    return `${why}。不用慌：睡着不费光，水照收，${idle}，防御减半。${vigil ? '夜里攒够了光会醒一阵，天亮自然都醒' : '天亮自然都醒；想让他们夜里也醒着，就在城里把「守夜」打开'}。留一支队伍守城，然后点「快进」。`;
  } },
  { id: 'day2', when: (s) => !!cap(s) && s.turn > TURNS_PER_DAY && s.turn <= TURNS_PER_DAY + 6, text: (s) =>
    liveLinks(s, s.human).length
    ? '第二个月日，该接力了。光路已经通了，接着往东西两头接：绕得越远，总有一头亮着，越不怕天黑。'
    : `第二个月日，该接力了。头一夜各睡各的，从今天起可以轮流：东西两头各有一座城，中间架上光路，天黑的城借天亮那座的光。${hasTech(s.civs[s.human]!, 'relay') ? citiesOf(s, s.human).length > 1 ? '镜塔已经会造，看看哪两座城够得着。' : '镜塔已经会造，缺的是远处的城。' : '先把「镜塔」学会，拓荒队也该往远处走了。'}` },
  { id: 'link', when: (s) => hasTech(s.civs[s.human]!, 'relay') && citiesOf(s, s.human).some((a) => citiesOf(s, s.human).some((b) => a.id < b.id && dist(a.tile, b.tile) <= linkSpan(s, s.civs[s.human]!))), text: (s) => `会造镜塔了。两座城相隔不超过 ${linkSpan(s, s.civs[s.human]!)} 格就能在城里建「光路」，从此共用一块电池。往东西方向拉得越开，越不怕天黑。` },
  { id: 'pact', when: (s) => !allied(s) && s.relations[s.human]!.some((r, i) => i !== s.human && r.met && !r.war), text: (s) => {
    const c = cap(s);
    return c && !nightAhead(s, c) ? '遇到别的部族了。我们的首都没有黑夜，用不着借光，结盟图的是太平，还有路：光路能架进盟友的城，绕月一圈少不了他们。'
      : '遇到别的部族了。挑住在月球另一面的结盟：你天黑时他们正亮着，首都不动存光也能醒着。';
  } },
  { id: 'day3', when: (s) => !!cap(s) && s.turn > 2 * TURNS_PER_DAY && s.turn <= 2 * TURNS_PER_DAY + 6, text: () => '第三个月日，合围。谁想怎么赢，现在看得出来了：打开「胜利」，看看各家走到了哪一步。绕月的光网剪得断，造舟的城占得下。轮到你领先时，他们也会这么对你。' },
  { id: 'signal', when: (s) => s.turn >= RULES.signalTurn, text: () => '他们真的要来了。要么赶在前头：闭合光环、占下首都，或者发射奔蓝舟，现在有人肯上船了。要么让正面一盏灯都看不见：把自己的城「伪装」好，和所有部族结盟，再请他们也蒙上灰，睡着的城也别漏下。' },
];

export function currentHint(s: GameState, seen: ReadonlySet<string>, c: HintCtx): { id: string; text: string } | null {
  if (s.human < 0 || s.winner) return null;
  const h = HINTS.find((x) => !seen.has(x.id) && x.when(s, c));
  return h ? { id: h.id, text: h.text(s) } : null;
}
