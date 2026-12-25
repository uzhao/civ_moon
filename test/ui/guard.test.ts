/** 误触：连点两下、按住不放、焦点留错了地方，都不会替玩家做决定。 */
import { describe } from 'node:test';
import { capitalOf } from '../../src/engine/index.ts';
import { NEIGHBORS, TURNS_PER_DAY } from '../../src/geo.ts';
import { WILD, type GameState, type Unit } from '../../src/types.ts';
import { KEPT, SIZE, across, played, tidy, type Ui } from './page.ts';

type Spot = { x: number; y: number };
type Act<T = unknown> = (ui: Ui) => Promise<T>;
const TODO = ['offer', 'doctrine', 'research', 'city', 'unit'] as const; // 主按钮照这个先后催。前四样挡得住快进，前两样还挡得住过回合
const own = (s: GameState): Unit[] => s.units.filter((u) => u.civ === s.human);
/** 太平日子：我们和一家结着盟，此外谁和谁都相安无事；挂着三条消息；这一回合的事都办完了，只把 left 这几样留给玩家。留信条就欠着两条 */
function calm(...left: (typeof TODO)[number][]): GameState {
  const s = tidy(played('tranq', TURNS_PER_DAY + 7)); // 再早几回合，首领有话要说，会把消息挤掉
  const [me, , ...rest] = [s.civs[s.human]!, ...s.civs.filter((c) => c.id !== s.human)];
  for (const a of s.civs) for (const b of s.civs) if (a !== b) s.relations[a.id]![b.id] = { met: true, war: false, covenant: !rest.includes(a) && !rest.includes(b), since: 0 };
  s.log = own(s).slice(0, 3).map((u) => ({ turn: s.turn, civ: me.id, tone: 'info', text: `去 ${u.tile} 看看`, tile: u.tile }));
  const [item, ...queue] = ['scout', 'slinger', 'slinger', 'slinger'].map((id) => ({ k: 'unit', id }));
  Object.assign(capitalOf(s, me.id)!, left.includes('city') ? { item: null, queue: [] } : { item, queue });
  if (left.includes('offer')) s.offers = rest.map((c) => ({ from: c.id, to: me.id, kind: 'covenant' }));
  if (left.includes('doctrine')) me.doctrines = [];
  if (left.includes('research')) Object.assign(me, { research: null, plan: [] });
  if (left.includes('unit')) for (const u of own(s)) u.order = 'none';
  return s;
}
const plain = () => ({ save: calm(), prefs: { still: true } });

/** 等快进停下，记下局面和界面的全部底细，连镜头正对着哪一格 */
const all: Act<string> = async (ui) => {
  await ui.page.waitForFunction((a) => !a.skipping, ui.app);
  return ui.app.evaluate((a) => JSON.stringify({ mode: a.mode, modal: a.modal, city: a.city, unit: a.unit, tile: a.tile, aiming: a.aiming, skipped: [...a.skipped], toasts: a.toasts.map((t: any) => t.text), game: a.s, view: a.cam.tileAtScreen(innerWidth / 2, innerHeight / 2) }));
};
/** 两份底细里头一处不一样的，写成「哪一项：原来 → 后来」 */
const differs = (before: string, now: string): string => {
  const walk = (a: any, b: any, at: string[]): string => {
    const k = Object(a) === a && Object(b) === b ? Object.keys({ ...a, ...b }).find((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k])) : undefined;
    return k === undefined ? `${at.join('.')}: ${JSON.stringify(a)?.slice(0, 80)} -> ${JSON.stringify(b)?.slice(0, 80)}` : walk(a[k], b[k], [...at, k]);
  };
  return walk(JSON.parse(before), JSON.parse(now), []);
};
/** 从这个局面出发，挨个做完，成了什么样。两种做法比一比，就知道多出来的那一下有没有做成什么 */
async function after(ui: Ui, save: GameState, ...acts: Act[]): Promise<string> {
  await ui.load(save);
  for (const act of acts) await act(ui).then(() => ui.settle());
  return all(ui);
}

/** 直接摆好架势，不算玩家点的：选着什么、开着什么 */
const pose = (f: (a: any) => void): Act => (ui) => ui.app.evaluate(f);
const town = pose((a) => a.command('goto-capital', ''));
const letters = pose((a) => a.open({ k: 'diplo' }));
const scout = pose((a) => a.focusUnit(a.s.units.find((u: any) => u.civ === a.s.human).id));
/** 选着一支队伍，给它下完令，过一小会儿自动换下一支 */
const relay = pose((a) => { a.prefs.auto = true; a.next(); });
const key = (k: string, how: 'press' | 'down' | 'up' = 'press'): Act => (ui) => ui.page.keyboard[how](k);
let clock = Date.now() / 1000;
/** 点一下，返回这一下的时刻；把它交给下一次，就是连着的第二下。隔了多久都写在事件里，机器再慢，双击也还是双击 */
async function click(ui: Ui, p: Spot, last?: number): Promise<number> {
  const cdp = await ui.page.context().newCDPSession(ui.page);
  const timestamp = last ? last + (ui.touch ? 0.15 : 0.48) : (clock += 1);
  const touch = (type: 'touchStart' | 'touchEnd', touchPoints: Spot[]) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints, timestamp });
  const mouse = (type: 'mousePressed' | 'mouseReleased') => cdp.send('Input.dispatchMouseEvent', { ...p, type, button: 'left', clickCount: last ? 2 : 1, timestamp });
  await Promise.all(ui.touch ? [touch('touchStart', [p]), touch('touchEnd', [])] : [mouse('mousePressed'), mouse('mouseReleased')]);
  await ui.settle();
  return timestamp;
}
/** 头一个对得上的，滚到看得见，给出中间偏左上的一点。正中那一点，有时恰好压着底下冒出来的东西的边 */
const on = (selector: string): Act<Spot> => async (ui) => {
  await ui.page.locator(selector).first().scrollIntoViewIfNeeded();
  const [left, top, right, bottom] = (await ui.box(selector))!;
  return { x: left + (right - left) * 0.4, y: top + (bottom - top) * 0.4 };
};
const tap = (selector: string): Act => async (ui) => click(ui, await on(selector)(ui));

describe('误触', { concurrency: 4 }, () => {
  across('双击只算一下：该问「确定吗」的停在问话上，别的也不碰底下冒出来的东西', [SIZE.window, SIZE.phone], plain, async (ui, t) => {
    const scene = calm();
    // 「确定解散？」比原来的按钮宽，有的队伍会因此换行，第二下就落空了；斥候的不会
    const u = Object.assign(own(scene)[0]!, { type: 'scout', mp: 2 });
    const beside = NEIGHBORS[u.tile]!.find((tile) => ![...scene.units, ...scene.cities].some((x) => x.tile === tile))!;
    scene.units.push({ ...u, id: scene.nextId++, civ: WILD, hp: 100, tile: beside });
    await after(ui, calm('city'), town);
    const item = await on('#city .pick')(ui);
    for (const [name, asks, save, start, at] of [
      ['宣战', true, scene, [letters], on('#modal [data-arg^="war:"]:not([aria-disabled])')],
      ['废约', true, scene, [letters], on('#modal [data-arg^="break:"]')],
      ['重新开局', true, scene, [pose((a) => a.open({ k: 'menu' }))], on('#modal [data-cmd=restart]')],
      ['解散', true, scene, [scout], on('#unit [data-cmd=disband]')],
      // 手指没有悬停，点敌人先看战果，再点一次才动手
      ...(ui.touch ? [['进攻', true, scene, [scout], (ui: Ui) => ui.place(beside, [ui.size[0] / 2, ui.size[1] / 2])] as const] : []),
      // 挑挨着的两样里靠下的：下了单，列表往下挪一截，靠上的正好到了手底下
      ['建造项', false, calm('city'), [town], on('#city .opt:not(.off) + .opt:not(.off) .pick[data-arg^="building:"]')],
      // 把城挪到建造列表要冒出来的地方再点
      ['地图上自己的城', false, calm('city'), [], (ui: Ui) => ui.place(capitalOf(scene, scene.human)!.tile, [item.x, item.y])],
      ['开始研究', false, calm('research'), [pose((a) => a.open({ k: 'tech', focus: null }))], on('#modal [data-cmd=research]')],
      ['信条', false, calm('doctrine'), [pose((a) => a.open({ k: 'doctrine' }))], on('#modal [data-cmd=doctrine]')],
      ['来信的答复', false, calm('offer'), [letters], on('#modal [data-cmd=answer]')],
      ['中间那条提示', false, calm(), [], on('#toasts .toast:nth-child(2)')],
      ['队列里的叉', false, calm(), [town], on('#city [data-cmd=dequeue]')],
      ['打开窗口的主按钮', false, calm('research'), [], on('#turn .next')],
      ['待命', false, calm('unit'), [relay], on('#unit [data-cmd=sleep]')],
    ] as const) await t.test(name, async () => {
      const p = await after(ui, save, ...start).then(() => at(ui));
      const before = await all(ui);
      const first = await click(ui, p);
      await ui.settle(); // 下一支队伍过一小会儿才上来
      const once = await all(ui);
      await ui.ok((once === before) === asks, `The first click should ${asks ? 'only ask' : 'do it'}`);
      await click(ui, p, first);
      const twice = await all(ui);
      await ui.ok(twice === once, `The second half of a double click did something as well, ${differs(once, twice)}`);
      await click(ui, p); // 隔开再点就要算数。这也说明刚才那一下底下有东西可碰，不是落了空
      await ui.ok((await all(ui)) !== once, 'A separate click should count');
    });
    await after(ui, calm());
    const [top, , bottom] = await ui.toasts();
    await tap('#toasts .toast:nth-child(2)')(ui);
    await ui.ok((await ui.toasts()).join() === `${top},${bottom}`, 'Closing the middle message should leave the other two');
  });

  across('只用键盘也走得通：没办完的事一样样带到眼前，绕不过去；信条要自己挑，按不掉', [SIZE.window], plain, async (ui) => {
    await after(ui, calm('research', 'city'), ...Array<Act>(8).fill(key('Enter')));
    await ui.ok((await ui.state()).turn > calm().turn, 'Enter alone does not get through the turn');
    const open = await after(ui, calm('doctrine'), key('Enter'));
    await ui.ok((await after(ui, calm('doctrine'), ...['Enter', 'Enter', 'Enter', 'Space', 'n', 'Shift+Enter'].map((k) => key(k)))) === open, 'The keys picked a doctrine');
    for (const [k, stops] of [['n', 4], ['Shift+Enter', 2]] as const) for (const [i, what] of TODO.entries()) {
      await after(ui, calm(what), key(k));
      const { turn, modal, city } = await ui.state();
      await ui.ok(turn > calm().turn ? i >= stops : i < stops && (modal || city >= 0), `${k} with ${what} still to do went on to turn ${turn}`);
    }
  });

  across('按住一个键不放，系统会一遍遍替它重复，也只算按了一下', [SIZE.window], plain, async (ui, t) => {
    // 回车是「下一步」，手上差哪件事就办哪件，所以各种局面都试
    const every = [calm(), ...TODO.map((what) => calm(what))];
    for (const [name, k, saves, ...start] of [['回车', 'Enter', every], ['空格', 'Space', [calm('unit')]], ['快进', 'n', [calm()]], ['待命', 'z', [calm('unit')], relay]] as const) await t.test(name, async () => {
      const held = [key(k, 'down'), all, key(k, 'down'), all, key(k, 'down'), key(k, 'up')]; // 等快进停下再重复，才看得出它会不会接着跑
      for (const save of saves) {
        const [long, once] = [await after(ui, save, ...start, ...held), await after(ui, save, ...start, key(k), all)];
        await ui.ok(long === once, `Holding ${k} does more than pressing it once, ${differs(once, long)}`);
      }
    });
  });

  across('鼠标点过的按钮，再按回车、空格不会把它又按一遍', [SIZE.desktop], plain, async (ui) => {
    const away = pose(() => (document.activeElement as HTMLElement).blur());
    for (const [save, k, button, ...start] of [
      [calm(), 'Enter', '#menu [data-cmd=mute]'], [calm(), 'Space', '#city [data-cmd=vigil]', town],
      [calm('unit'), 'Space', '#turn .next'], [calm('unit'), 'Enter', '#turn [data-cmd=end-turn]'],
    ] as const) await ui.ok((await after(ui, save, ...start, tap(button), key(k))) === (await after(ui, save, ...start, tap(button), away, key(k))), `${k} pressed ${button} again`);
  });

  across('改城名：输入法组着词按回车不算数，按 Esc 作罢，改到一半去点别的也记得下，改完就在存档里', [SIZE.window], plain, async (ui) => {
    const [edit, lamp] = [tap('#city h2'), tap('#city [data-cmd=vigil]')];
    const type = (text: string): Act => (ui) => ui.page.keyboard.insertText(text);
    await ui.ok((await after(ui, calm(), town, edit, type('作罢'), key('Escape'))) === (await after(ui, calm(), town)), 'Esc should drop the new name and nothing else');
    await ui.ok((await after(ui, calm(), town, edit, type('远灯'), lamp)) === (await after(ui, calm(), town, edit, type('远灯'), key('Enter'), lamp)), 'Clicking a button halfway should keep the name and press the button');
    // 组着词的时候，回车和 Esc 都是按给输入法的
    await edit(ui);
    const cdp = await ui.page.context().newCDPSession(ui.page);
    await cdp.send('Input.imeSetComposition', { text: 'xin guang', selectionStart: 9, selectionEnd: 9 });
    for (const k of ['Enter', 'Escape']) await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: 229 });
    await type('新光')(ui);
    await ui.page.keyboard.press('Enter');
    await ui.ok(await ui.page.evaluate((key) => localStorage.getItem(key)!.includes('"新光"'), KEPT.save), 'The name typed with an input method is not in the saved game');
  });

  across('窗口开着时，Tab 跑不到窗外，背后的快捷键不管用；按 Esc 就关，信条窗除外', [SIZE.window], plain, async (ui) => {
    for (const k of ['t', 'r', 'v', 'j', 'Escape', 'Enter']) { // 科技、外交、胜利、月志、菜单，还有欠着的信条
      await after(ui, k === 'Enter' ? calm('doctrine') : calm(), key(k));
      const { modal } = await ui.state();
      // 站在窗里头一个能停的地方往回退，再站在末一个上往前走。各走两步，头一步可能先到浏览器自己的栏上
      for (const [at, step] of [[0, 'Shift+Tab'], [-1, 'Tab']] as const) {
        await ui.page.evaluate((at) => [...document.querySelectorAll<HTMLElement>('#modal *')].filter((e) => e.tabIndex >= 0).at(at)!.focus(), at);
        for (let i = 0; i < 2; i++) await ui.page.keyboard.press(step);
        const out = await ui.page.evaluate(() => document.activeElement!.closest('body > :not(#modal)')?.id);
        await ui.ok(modal && !out, `${step} left the ${modal} window for #${out}`);
      }
      for (const last of ['n', 'Escape']) await ui.page.keyboard.press(last);
      const now = await ui.state();
      await ui.ok(now.turn === calm().turn && now.modal === (modal === 'doctrine' ? modal : null), `N, then Esc on the ${modal} window: ${JSON.stringify(now)}`);
    }
  });

  across('队伍卡上标着键的按钮，按键和点它一个样；没有那个按钮，按了也没反应', [SIZE.window], plain, async (ui) => {
    const save = played('tranq', 1);
    const seen = new Set<string>();
    for (const { id } of own(save)) {
      const unit: Act = (ui) => ui.app.evaluate((a, id) => a.focusUnit(id), id);
      const idle = await after(ui, save, unit);
      const marks = new Map(await ui.page.$$eval('#unit [data-cmd]:has(kbd)', (l) => l.map((e) => [e.querySelector('kbd')!.textContent!, (e as HTMLElement).dataset.cmd!] as const)));
      const others = [...'BGEFZX'].filter((k) => !marks.has(k)).map((k) => key(k.toLowerCase()));
      await ui.ok((await after(ui, save, unit, ...others)) === idle, `A key without a button did something, the card only has ${[...marks.keys()]}`);
      for (const [k, cmd] of [...marks].filter(([k]) => !seen.has(k))) {
        seen.add(k);
        const got = await after(ui, save, unit, key(k === '空格' ? 'Space' : k.toLowerCase()));
        await ui.ok(got !== idle && got === (await after(ui, save, unit, tap(`#unit [data-cmd=${cmd}]`))), `Pressing ${k} should be the same as clicking ${cmd}`);
      }
    }
    await ui.ok(seen.size === 6, `Only saw buttons for ${[...seen]}`);
  });

  across('点在队伍卡的空白处，不会漏到地图上；点在提示条、主按钮旁边的空地上，中的照样是地图', [SIZE.desktop, SIZE.phone], plain, async (ui) => {
    await after(ui, calm(), scout);
    for (const [panels, ground] of [['#unit, #unit .acts', false], ['#toasts, #turn', true]] as const) {
      // 在这几块上均匀撒点，留下没有按钮、底下是地图的
      const spots = await ui.app.evaluate((a, panels) => [...document.querySelectorAll(panels)].flatMap((e) => {
        const r = e.getBoundingClientRect();
        return Array.from({ length: 18 }, (_, i) => ({ x: r.x + (r.width * ((i % 6) + 0.5)) / 6, y: r.y + (r.height * (Math.floor(i / 6) + 0.5)) / 3 }));
      }).filter(({ x, y }) => !document.elementFromPoint(x, y)?.closest('button') && a.cam.tileAtScreen(x, y) >= 0), panels);
      await ui.ok(spots.length > 5, `Only ${spots.length} bare spots on ${panels}`);
      for (const p of spots) {
        await (ground ? ui.clear() : scout(ui));
        const before = await all(ui);
        await click(ui, p);
        await ui.ok(((await all(ui)) !== before) === ground, `A click at ${p.x},${p.y} on ${panels} ${ground ? 'did not reach' : 'went through to'} the map`);
      }
    }
  });

  across('队伍刚走完就按 Shift+回车：只过一回合，停在该停的地方，手上的事也不会被打断', [SIZE.window], () => ({ save: played('tranq', 1), prefs: { auto: true } }), async (ui) => {
    await ui.select();
    const [tile, x, y] = await ui.app.evaluate((a) => [...a.reach].map((t: number) => [t, ...a.cam.tileToScreen(t)] as [number, number, number])
      .find(([t, x, y]) => a.paths.get(t)?.left === 0 && !a.s.units.some((u: any) => u.tile === t) && document.elementFromPoint(x, y) === a.canvas)!);
    await ui.click([x, y]);
    await ui.page.keyboard.press('Shift+Enter');
    // 按 G 给它挑去处。走完以后过一小会儿，会自动换下一支队伍；可这时已经是下一回合，再换就打断了挑去处
    await ui.page.keyboard.press('g');
    await ui.wait(600);
    const now = await ui.state();
    await ui.ok(now.turn === 2 && now.aiming && now.units.includes(`@${tile}:none`), `Walked to ${tile}, then ended the turn: ${JSON.stringify(now)}`);
  });
});
