/** 开局与终局两块全屏画面。背后是同一颗用真实影像渲染的月球。 */
import { DIFFICULTY, ERAS, RULES, TECH_IDS, TRIBE, TRIBES } from '../content.ts';
import type { GameState, TribeId, VictoryKind } from '../types.ts';
import { MOON } from '../data/moon.ts';
import { citiesOf, eraOf, litTerrain, ringStatus, scoreOf } from '../engine/index.ts';
import { bar, btn, esc } from './dom.ts';

/** 起点在头一个月日里的昼夜 */
function firstDay(t: TribeId): string {
  const at = MOON.starts[t];
  let out = '';
  for (let k = 0; k < 24; k++) out += `<i class="${litTerrain(MOON.terrain[at]!, at, 1 + k) ? 'lit' : ''}"></i>`;
  return `<span class="days" data-tip="开局后头 24 回合的昼夜">${out}</span>`;
}

export interface TitleState { tribe: TribeId; difficulty: number; save: { turn: number; tribe: TribeId } | null; sure: boolean }
export function titleHtml(t: TitleState): string {
  const d = TRIBE[t.tribe];
  return (
    `<div class="title"><div class="lead"><h1>日不落</h1><p class="tag">月上一日，人间一月</p>` +
    `<p class="pitch">你是一支小帆人的首领。白天张开背帆攒光，夜里靠存下的光熬过去。太阳一刻不停地向西走，而你要让光追上它，绕月球一整圈。</p>` +
    (t.save ? btn('continue', `继续${TRIBE[t.save.tribe].name}的第 ${t.save.turn} 回合`, { icon: 'chevron-right', cls: 'main' }) : '') + `</div>` +
    `<div class="setup panel"><div class="tribes" role="radiogroup" aria-label="选择部族">${TRIBES.map((k) => {
      const x = TRIBE[k];
      return `<button type="button" class="tribe" role="radio" aria-checked="${k === t.tribe}" data-cmd="pick-tribe" data-arg="${k}" style="--c:${x.color}">${k === 'tranq' ? '<i class="first">初来先选它</i>' : ''}<canvas data-portrait="${k}" width="1" height="1"></canvas><b>${x.name}</b><small>${x.home}，${x.hard}</small>${firstDay(k)}</button>`;
    }).join('')}</div>` +
    `<div class="about"><p>${esc(d.blurb)}</p><p><b>${d.trait}</b>　${esc(d.traitDesc)}</p><p class="dim">${DIFFICULTY[t.difficulty]!.name}：${DIFFICULTY[t.difficulty]!.desc}</p></div>` +
    `<div class="start"><div class="seg" role="radiogroup" aria-label="难度">${DIFFICULTY.map((x, i) => btn('pick-diff', x.name, { arg: i, pressed: i === t.difficulty, cls: 'flat', tip: x.desc })).join('')}</div>` +
    btn('new-game', t.sure ? '放弃旧局，重新开始' : `带领${d.name}`, { cls: `main big`, icon: 'flag' }) + `</div></div>` +
    `<p class="foot">${btn('open', '玩法与出处', { arg: 'codex:how', cls: 'quiet' })}${btn('observe', '旁观四部族自己过日子', { cls: 'quiet' })}</p></div>`
  );
}

// ───────── 终局 ─────────

const FLIGHT = `${'零一二三四五六七八九十'[RULES.arkFlight]}回合后`;
const WIN: Record<VictoryKind, { title: string; text: string[] }> = {
  ring: { title: '日不落', text: [
    '光从东边的塔递到西边的塔，绕过背面，又从东边回来。太阳再也没有在你的疆域上落下。',
    '后来出生的孩子，只在历史课上见过日落。',
    '人类的小船照旧飞来。他们绕到月球背面，往窗外看了一眼，然后很久没有说话。',
  ] },
  ark: { title: '奔蓝', text: [
    '那一夜，整个部族熄灭了所有的灯。加速轨的尽头亮了一下，然后只剩星星。',
    `${FLIGHT}，一个罐子掉进了蓝星的海里。`,
    '船长发回的第一封电报抱怨了三件事：天太亮，风太吵，东西掉得太快。第二封只有一句：这里到处都是水，竟然没有人在乎。',
  ] },
  conquest: { title: '一面帆', text: [
    '首都一座接一座，升起了同一面帆。你站在晨线上，往东看是你的灯，往西看也是。',
    '夜晚还是会来。只是从今往后，再没有别人的白天可以借光了。',
  ] },
  silence: { title: '大静默', text: [
    '1969 年 7 月 20 日，一只四条腿的铁虫子落在静海。两个裹得严严实实的人爬出来，走了两个多小时，插了一面不会飘的旗子，捡走二十多公斤石头。',
    '其中一个说，这里是一片壮丽的荒凉。',
    '一米深的地下，整个月球的小帆人捂着彼此的嘴，憋笑憋得快要断气。',
  ] },
  score: { title: '着陆', text: [
    '1969 年 7 月 20 日，来客落了地。六个多小时后，舱门打开了。',
    '他抬起头，看见山脊后面亮着一排灯，灯下站着一群矮矮的、张着帆的人，正好奇地看着他。',
    '无线电里安静了很久。“休斯顿，”他说，“这里……有人。”',
  ] },
};
const LOSE: Record<VictoryKind, (n: string) => string[]> = {
  ring: (n) => [`光从${n}的塔上传过来，绕过整个月球，也照到了我们的屋顶。`, '我们没有赢。可是天不再黑了，叫人怎么也恨不起来。'],
  ark: (n) => [`那天夜里，${n}的方向亮了一下。${FLIGHT}，蓝星上有了第一个小帆人。`, '史书记得那位船长的名字，不记得我们的。我们只记得那晚的星星特别清楚，因为他们把灯全关了。'],
  conquest: (n) => ['最后一面帆降下来的时候，正是黄昏。', `${n}的人没有笑。他们帮我们把灯关好，说，夜里冷，进来吧。`],
  silence: (n) => [`${n}说服了所有人一起屏住呼吸。`, '来客什么也没发现。我们也有份，只是没有署名。'],
  score: (n) => ['1969 年 7 月 20 日，来客落了地。六个多小时后，舱门打开了。', `他最先看见的，是${n}的灯。后来的史书里，我们是注脚里的一行小字：“另有若干部族”。`],
};

export function finaleHtml(s: GameState): string {
  const w = s.winner!;
  const me = s.human >= 0 ? s.civs[s.human]! : null;
  const champ = TRIBE[s.civs[w.civ]!.tribe];
  const mine = me?.id === w.civ;
  const gone = !!me && !me.alive;
  const score = w.kind === 'score';
  // 抬头先把输赢说明白
  const tag = gone ? `第 ${w.turn} 回合，我们没等到天亮`
    : !me ? `第 ${w.turn} 回合，${champ.name}${score ? '灯火最盛' : '走到了终点'}`
    : mine ? `第 ${w.turn} 回合，${score ? '全月灯火最盛的是我们' : '我们做到了'}`
    : `第 ${w.turn} 回合，${score ? `灯火最盛的是${champ.name}` : `${champ.name}先走到了终点`}`;
  const text = !me || mine ? WIN[w.kind].text : me.alive ? LOSE[w.kind](champ.name) : ['我们的灯一盏一盏熄了。最后一盏灭掉之前，有人把它举高了一点，好让走夜路的人看见。', `许多年后，${champ.name}的孩子在沙子里挖出一面旧帆，张开来，居然还能发电。`];
  const board = s.civs.map((c) => ({ c, n: scoreOf(s, c.id) })).sort((a, b) => Number(b.c.id === w.civ) - Number(a.c.id === w.civ) || b.n - a.n);
  const top = Math.max(1, ...board.map((b) => b.n));
  return (
    `<div class="finale"><p class="tag">${tag}</p><h1>${gone ? '灯灭了' : WIN[w.kind].title}</h1>` +
    `<div class="epi">${text.map((p, i) => `<p style="--i:${i}">${p}</p>`).join('')}</div>` +
    `<ol class="board">${board.map(({ c, n }) => `<li style="--c:${TRIBE[c.tribe].color}"><span>${TRIBE[c.tribe].name}</span>${bar(n / top)}<b>${n}</b><small>${c.alive ? `${citiesOf(s, c.id).length} 城，${c.techs.length}/${TECH_IDS.length} 科技，${ERAS[eraOf(c)]}，光网 ${Math.round(ringStatus(s, c.id).coverage * 100)}%` : '已消亡'}</small></li>`).join('')}</ol>` +
    `<div class="acts">${btn('to-title', '再来一局', { cls: 'main', icon: 'flag' })}${btn('reveal', '揭开迷雾，看看整个月面', { icon: 'globe' })}</div></div>`
  );
}
