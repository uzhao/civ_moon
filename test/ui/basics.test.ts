/** 日常操作：选中、走路、过回合、开窗、存档，做完以后就该是那个样子。各条互不相干，同时跑省时间。 */
import { describe } from 'node:test';
import { RULES } from '../../src/content.ts';
import { capitalOf, citiesOf, endTurn, isExplored, reachable, turnsToFlip, unitsOf, visibleTo } from '../../src/engine/index.ts';
import { NEIGHBORS, dist, within } from '../../src/geo.ts';
import { WILD, type City, type GameState, type Unit } from '../../src/types.ts';
import { SIZE, across, add, need, played, quiet, tidy, vacant } from './page.ts';

const still = { still: true };
/** 三支闲着的队伍：最远的排最前，最后一支旁边有地方走 */
function patrol(): GameState {
  const s = tidy(played('tranq', 20));
  const home = capitalOf(s, s.human)!;
  const free = within(home.tile, 20).filter((t) => isExplored(s.civs[s.human]!, t) && vacant(s, t));
  s.units = s.units.filter((u) => u.civ !== s.human);
  for (const tile of [free.at(-1)!, free[4]!, free[0]!]) add(s, tile);
  return s;
}
/** 这一回合只剩一支队伍没安排，首都的斥候下回合就造好 */
function overnight(): GameState {
  const s = tidy(played('tranq', 20));
  Object.assign(capitalOf(s, s.human)!, { item: { k: 'unit', id: 'scout' }, stock: 500, queue: [{ k: 'project', id: 'storelight' }] });
  s.units = s.units.filter((u) => u.civ !== s.human);
  add(s, capitalOf(s, s.human)!.tile);
  return s;
}
/** 头一座城的守军等着差遣，第二座城的睡着；第三座城没人守，城外一格有一支等着差遣的 */
function garrison(): GameState {
  const s = tidy(played('tranq', 20));
  const [home, second, empty] = citiesOf(s, s.human) as [City, City, City];
  s.units = s.units.filter((u) => u.civ !== s.human);
  add(s, home.tile);
  add(s, second.tile, { order: 'sleep' });
  const walker = add(s, home.tile);
  walker.tile = NEIGHBORS[empty.tile]!.find((tile) => vacant(s, tile) && reachable(s, { ...walker, tile }).has(empty.tile))!;
  return s;
}

describe('日常操作', { concurrency: 3 }, () => {
  across('快进：天黑了、城闲了、有大事、敌人逼近，都会自己停下；一路太平才一直跑', [SIZE.window], { prefs: still }, async (ui) => {
    /** 按一下 N，等它停，返回跑了几回合。soon：快进途中再出点事 */
    const ran = async (s: GameState, soon?: Unit): Promise<number> => {
      await ui.load(s);
      await ui.page.keyboard.press('n');
      if (soon) await ui.app.evaluate(async (a, [turn, u]) => {
        while (a.s.turn === turn) await new Promise(requestAnimationFrame);
        a.s.units.push(u);
      }, [s.turn, soon] as const);
      await ui.page.waitForSelector('.next:not([data-busy])');
      return (await ui.state()).turn - s.turn;
    };
    const s = quiet();
    await ui.ok(await ran(s) > 8, 'Nothing happens, yet the fast-forward stops');
    const dusk = structuredClone(s);
    while (turnsToFlip(dusk, dusk.cities[0].tile) > 3) dusk.turn++;
    await ui.ok(await ran(dusk) === 3, `The fast-forward should stop at nightfall, it went on to turn ${(await ui.state()).turn}`);
    const idle = structuredClone(s);
    Object.assign(idle.cities[0], { item: { k: 'unit', id: 'scout' }, stock: 500 });
    await ui.ok(await ran(idle) <= 2, 'The fast-forward runs past a city with nothing to do');
    const guest = quiet(RULES.signalTurn - 3);
    await ui.ok(await ran(guest) === RULES.signalTurn - guest.turn, `The fast-forward should stop at the signal, it went on to turn ${(await ui.state()).turn}`);
    // 敌人放在哪里，走完一步还在城边看得见：地势随局面变，挑一格合适的
    const foe = within(s.cities[0].tile, 3).filter((t) => t !== s.cities[0].tile).map((t) => {
      const next = structuredClone(s);
      endTurn(next);
      const u = add(next, t, { civ: WILD, type: 'nightwalker' });
      const at = { ...u };
      endTurn(next);
      return next.units.includes(u) && dist(u.tile, s.cities[0].tile) <= 3 && visibleTo(next, next.human)[u.tile] ? at : null;
    }).find((u) => u);
    await ui.ok(await ran(s, need(foe, 'place for an enemy near the city')) <= 4, 'The fast-forward runs on with an enemy at the gates');
    const last = structuredClone(s);
    Object.assign(last.civs[last.human]!, { arkBuilt: true, arkFrom: last.cities[0].id, arkArrives: last.turn + 3, alarm: RULES.alarm.grace });
    await ui.load(last);
    await ui.page.keyboard.press('n');
    await ui.page.locator('.finale').waitFor({ timeout: 10e3 }).catch(() => {});
    await ui.ok((await ui.state()).mode === 'finale', `The ship arrived on turn ${(await ui.state()).turn}, but the last scene never comes`);
  });

  across('走了一步还有余力，就还选着；走不动了才换下一支，挑离得最近的；设置里关了就不换', [SIZE.window], () => ({ save: patrol(), prefs: { still: true, auto: true } }), async (ui) => {
    const [, near, walker] = unitsOf(patrol(), 0) as [Unit, Unit, Unit];
    /** 走到剩下 left 点移动力的一格去 */
    const walk = async (left: number): Promise<void> => {
      const at = await ui.app.evaluate((a, left) => {
        const free = [...a.reach].filter((t: number) => a.paths.get(t).left === left && !a.ours(t));
        return free.map((t: number) => a.cam.tileToScreen(t)).find(([x, y]) => document.elementFromPoint(x, y) === a.canvas);
      }, left);
      await ui.ok(at, `Nowhere to go with ${left} movement left over`);
      await ui.click(at!);
      await ui.wait(250);
    };
    await ui.select((u, a) => u === a.s.units.filter((x: any) => x.civ === a.s.human).at(-1));
    await walk(1);
    await ui.ok((await ui.state()).unit === walker.id, 'The unit can still move, but it is no longer selected');
    await walk(0);
    await ui.ok((await ui.state()).unit === near.id, `The nearest unit ${near.id} should be next, got ${(await ui.state()).unit}`);
    for (const q of ['#menu [data-arg=menu]', '#modal [data-arg=auto]', '#modal [data-cmd=close-modal]']) await ui.press(q);
    await walk(0);
    await ui.ok((await ui.state()).unit === near.id, 'The next unit was picked although that is switched off');
  });

  across('过了回合：跳过的队伍又来请示，自动选中它；造好了东西，消息弹得出来', [SIZE.window], () => ({ save: overnight(), prefs: { still: true, auto: true } }), async (ui) => {
    const [unit] = unitsOf(overnight(), 0) as [Unit];
    await ui.press('#turn .next');
    await ui.page.keyboard.press('Space');
    await ui.ok(await ui.next() === '下一回合', 'A skipped unit should not hold up this turn');
    await ui.page.keyboard.press('Enter');
    await ui.ok((await ui.state()).unit === unit.id, 'The unit skipped last turn does not ask for orders again');
    await ui.ok((await ui.toasts()).some((t) => t.includes('斥候')), `Nothing says the scout is ready: ${await ui.toasts()}`);
  });

  across('点城头：守军歇着的，一下就开城；没歇着的，队伍和城轮着选；手里选着别的队伍，也不会走进城去', [SIZE.laptop], () => ({ save: garrison(), prefs: still }), async (ui) => {
    const s = garrison();
    const [home, second, empty] = citiesOf(s, s.human) as [City, City, City];
    const [guard, sleeper, walker] = unitsOf(s, s.human) as [Unit, Unit, Unit];
    const click = async (tile: number): Promise<{ unit: number; city: number }> => {
      const { x, y } = await ui.where(tile);
      await ui.click([x, y]);
      await ui.settle();
      return ui.state();
    };
    await ui.place(home.tile, [500, 300]);
    await ui.ok((await click(home.tile)).unit === guard.id, 'The first click should select the unit that waits for orders');
    await ui.ok((await click(home.tile)).city === home.id, 'The second click should open the city');
    await ui.clear();
    await ui.place(second.tile, [500, 300]);
    await ui.ok((await click(second.tile)).city === second.id, 'With its guard asleep, one click should open the city');
    await ui.ok((await click(second.tile)).unit === sleeper.id, 'The second click should select the sleeping guard');
    await ui.select((u, a) => u === a.s.units.filter((x: any) => x.civ === a.s.human).at(-1));
    await ui.ok((await click(empty.tile)).city === empty.id && (await ui.state()).units.includes(`@${walker.tile}:`), 'A click on our own city should open it, not send the unit in');
  });

  across('只用键盘排活儿：选了要造的，焦点还留在抽屉里；接着按回车是下一步，不会把它又选一遍', [SIZE.window], () => ({ save: garrison(), prefs: still }), async (ui) => {
    const home = capitalOf(garrison(), 0)!;
    for (const kind of ['unit', 'building']) {
      await ui.app.evaluate((a, id) => a.focusCity(id), home.id);
      const button = ui.page.locator(`#city [data-cmd=build][data-arg^="${kind}:"]:not([aria-disabled])`).first();
      const item = await button.getAttribute('data-arg');
      await button.press('Enter');
      const now = await ui.app.evaluate((a, id) => a.s.cities.find((c: any) => c.id === id).item, home.id);
      await ui.ok(`${now.k}:${now.id}` === item, `Picked ${item}, got ${JSON.stringify(now)}`);
      const spot = (): Promise<string> => ui.page.evaluate(() => `${document.activeElement!.closest('#city') ? 'inside' : 'outside'} ${document.activeElement!.tagName}`);
      await ui.ok(await spot() === 'inside SECTION', `After picking ${item} the focus is ${await spot()}`);
      await ui.page.keyboard.press('Tab');
      await ui.ok(await spot() === 'inside BUTTON', `One press of Tab after picking ${item} leads ${await spot()}`);
    }
  });

  across('按 Esc 一层层退：先不挑去处了，再放下队伍，最后才出菜单；按着 Ctrl 的字母是浏览器的事', [SIZE.window], () => ({ save: garrison(), prefs: still }), async (ui) => {
    const { id } = await ui.select();
    await ui.press('#unit [data-cmd=aim]');
    const seen: string[] = [];
    for (let i = 0; i < 4; i++) {
      const { aiming, unit, modal } = await ui.state();
      seen.push(`${aiming ? 'aiming' : unit === id ? 'selected' : modal ?? 'nothing'}`);
      await ui.page.keyboard.press('Escape');
    }
    await ui.ok(`${seen}` === 'aiming,selected,nothing,menu' && !(await ui.state()).modal, `Esc went through ${seen}`);
    await ui.select();
    const before = JSON.stringify(await ui.state());
    for (const k of ['f', 'z', 'c', 'g', 't']) await ui.page.keyboard.press(`Control+${k}`);
    await ui.ok(JSON.stringify(await ui.state()) === before, `A browser shortcut did something: ${JSON.stringify(await ui.state())}`);
  });
});
