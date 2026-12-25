/** 桌面鼠标：指着哪格，卡片说的就是哪格；点下去，中的也是哪格。各条互不相干，同时跑省时间。 */
import { describe } from 'node:test';
import { citiesOf, isExplored, isMilitary, reachable, unitsOf } from '../../src/engine/index.ts';
import { NEIGHBORS, within } from '../../src/geo.ts';
import { WILD, type GameState, type Unit } from '../../src/types.ts';
import { tileHtml } from '../../src/ui/hud.ts';
import { HINTS } from '../../src/ui/hints.ts';
import { SIZE, across, need, played, tidy, vacant, type Ui } from './page.ts';

/** 第 20 回合。自己的队伍换成三支同类的：头一座城里一支，第二座城由一支睡着的守着，还有一支远在天边。头一座城边上添一个敌人 */
function scene(): GameState {
  const s = played('tranq', 20);
  const [home, guarded] = citiesOf(s, s.human);
  const free = within(home!.tile, 24).filter((t) => isExplored(s.civs[s.human]!, t) && ![...s.units, ...s.cities].some((x) => x.tile === t));
  const at = (tile: number, o: Partial<Unit> = {}): Unit => ({ ...unitsOf(s, s.human).find(isMilitary)!, id: s.nextId++, hp: 100, order: 'none', tile, ...o });
  s.units = [at(home!.tile), at(guarded!.tile, { order: 'sleep' }), at(free.at(-1)!), ...s.units.filter((x) => x.civ !== s.human), at(free[0]!, { civ: WILD })];
  return s;
}
const save = scene();
const [first, foe] = [save.units[0]!, save.units.at(-1)!];
const still = { save, prefs: { still: true } };

/** 格子卡底下都写着经纬度，靠它认出说的是哪一格 */
const coords = (card: string): string => /[\d.]+°[NS] [\d.]+°[EW]/.exec(card)?.[0] ?? 'nothing';
/** 露在外面的格子，各挑偏向一角的一点：差十来个像素就点到隔壁去了。鼠标指出来的卡片不算挡着，它该自己让开 */
const exposed = (ui: Ui): Promise<{ tile: number; x: number; y: number; turns: number }[]> => ui.app.evaluate((a) => {
  a.setHover(-1);
  const busy = new Set([...a.s.units, ...a.s.cities].map((q) => q.tile));
  return [...a.s.terrain].flatMap((_, tile) => {
    const [x, y] = a.cam.tileToScreen(tile).map((q: number) => q + (tile % 2 ? 0.3 : -0.3) * a.cam.hexPx) as [number, number];
    // turns 是选中的队伍几回合后走到这里、正好用完移动力；走不到、有人占着的算 -1
    const step = busy.has(tile) ? null : a.paths.get(tile);
    return document.elementFromPoint(x, y) === a.canvas ? [{ tile, x, y, turns: step?.left === 0 ? step.turns : -1 }] : [];
  });
});
/** 做一件会挪动镜头的事，等镜头真的动了 */
async function shift(ui: Ui, act: () => Promise<void>): Promise<void> {
  const from = await ui.app.evaluate(({ cam }) => [cam.x, cam.y, cam.scale]);
  await act();
  await ui.page.waitForFunction(([{ cam }, from]) => `${[cam.x, cam.y, cam.scale]}` !== `${from}`, [ui.app, from] as const);
}
/** 鼠标从一点慢慢走到另一点，一路上这一块不许挪地方。卡片的高矮随内容变，所以只看左边和底边 */
async function stroll(ui: Ui, from: readonly [number, number], to: readonly [number, number], selector: string): Promise<void> {
  const home = await ui.box(selector);
  for (let i = 0; i <= 15; i++) {
    await ui.page.mouse.move(from[0] + ((to[0] - from[0]) * i) / 15, from[1] + ((to[1] - from[1]) * i) / 15);
    const now = await ui.box(selector);
    await ui.ok(home && now && now[0] === home[0] && now[3] === home[3], `${selector} jumped from ${home} to ${now} while the mouse was on its way`);
  }
}

describe('桌面鼠标', { concurrency: 3 }, () => {
  across('指着哪格，卡片说的就是哪格；点下去，中的也是哪格', [SIZE.laptop, SIZE.desktop], still, async (ui, t) => {
    const dark = [...save.terrain].findIndex((_, tile) => !isExplored(save.civs[save.human]!, tile));
    const long = (await ui.wordy(2)).find((tile) => tile !== foe.tile)!;
    await ui.app.evaluate((a) => {
      Object.assign(a, { testScene: structuredClone(a.s), testView: { x: a.cam.x, y: a.cam.y, fly: null } });
      // 按下鼠标那一刻，卡片上写着什么，有没有挡在鼠标底下、伸出屏幕
      addEventListener('pointerdown', (e) => {
        const box = document.querySelector('#tile')!;
        const r = box.getBoundingClientRect();
        const covers = r.left < e.clientX && e.clientX < r.right && r.top < e.clientY && e.clientY < r.bottom;
        a.testPress = { card: r.height ? box.innerHTML : '', covers, off: r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight };
      }, { capture: true });
    });
    const hands: Record<string, { tile?: number; unit?: number }> = { 空手: {}, 钉着说明最长的一格: { tile: long }, 钉着没测绘过的一格: { tile: dark }, 选着队伍: { unit: first.id } };
    for (const [hand, pick] of Object.entries(hands)) await t.test(hand, async () => {
      // 每一格都从头来：局面、镜头放回原处；鼠标原先指着屏幕正中，那一格的卡片正待在左下角
      const reset = (): Promise<void> => ui.app.evaluate((a, pick) => {
        if (JSON.stringify(a.s.units) !== JSON.stringify(a.testScene.units)) a.load(structuredClone(a.testScene));
        Object.assign(a.cam, a.testView);
        a.hover = -1;
        a.pick(pick);
        a.setHover(a.cam.tileAtScreen(innerWidth / 2, innerHeight / 2));
      }, pick);
      await reset();
      const spots = (await exposed(ui)).filter(({ tile }) => tile !== pick.tile);
      await ui.ok(spots.length > 60 && spots.some(({ tile }) => tile === foe.tile), `Only ${spots.length} tiles to point at`);
      for (const { tile, x, y } of spots) {
        await reset();
        // 移过去就点，一起发出去：一格只要几毫秒，才来得及把整屏点一遍
        await Promise.all([ui.page.mouse.move(x, y), ui.page.mouse.down(), ui.page.mouse.up()]);
        const { card, covers, off, hit } = await ui.app.evaluate((a, tile) => {
          // 钉住了它，选中了它上面的城或队伍，手里的队伍走到了那里，或者打中了那里的敌人
          const there = [...a.s.units, ...a.s.cities].filter((q) => q.tile === tile);
          return { ...a.testPress, hit: a.tile === tile || there.some((q) => q.id === a.unit || q.id === a.city || (q === a.s.units.at(-1) && q.hp < 100)) };
        }, tile);
        const [right, said] = [coords(tileHtml(save, save.human, tile)), coords(card)];
        const wrong = said !== right ? `the card tells about ${said}` : covers ? 'the card covers it' : off ? 'the card runs off the screen' : hit ? '' : 'the click got lost';
        await ui.ok(!wrong, `The mouse is on tile ${tile}, ${right}, at ${Math.round(x)},${Math.round(y)}, but ${wrong}`);
      }
    });
  });

  across('窗口窄了、矮了：卡片不压别的面板，也不出屏；点哪格，哪格就露出来', [[1024, 768], [1100, 700], [1280, 600], SIZE.half], { ...still, save: tidy(scene()), touch: false }, async (ui) => {
    const [w, h] = ui.size;
    const [tile] = await ui.wordy(1);
    // 竖着的窗口里，选着队伍就不出格子卡；没选的，卡片横贯全宽，让不开，点下去再挪镜头
    for (const hold of w < h ? [false] : [true, false]) for (const at of [0, 1, 2]) {
      await (hold ? ui.select(() => true) : ui.clear());
      // 左下角两处，再加队伍卡上沿往上一点：卡片高矮随队伍变，得现量
      const top = (await ui.box('#unit'))?.[1] ?? h * 0.75;
      const spot = ([[60, h - 50], [160, h - 130], [w * 0.45, top - 20]] as const)[at]!;
      // 先停到左上角的面板上去，地图上哪一格都不指着
      await ui.page.mouse.move(60, 60);
      const { x, y, clear } = await ui.place(tile!, spot);
      await ui.point([x, y]);
      const card = await ui.box('#tile');
      const wrong = [...(await ui.overlaps('#tile', '#unit', '#menu', '#toasts > *', '#sky')), ...(await ui.outside('#tile'))].filter((q) => q.startsWith('#tile'));
      if (w > h && card && card[0] < x && x < card[2] && card[1] < y && y < card[3]) wrong.push('the very tile it tells about');
      await ui.ok(clear && card && !wrong.length, `The mouse is at ${x},${y}, but ${!clear ? 'the tile is under a panel' : card ? `the card at ${card} covers something or runs off the screen: ${wrong}` : 'no card came up'}`);
      if (hold) continue;
      await ui.click([x, y]);
      await ui.settle();
      const [now, { clear: bare }] = [await ui.state(), await ui.where(tile!)];
      await ui.ok(now.tile === tile && (now.hover < 0 || now.hover === tile), `Clicked tile ${tile}, but the card tells about ${now.hover < 0 ? now.tile : now.hover}`);
      await ui.ok(bare, `Tile ${tile} is hidden under a panel after the click`);
    }
  });

  across('钉住一格以后，鼠标走得到让开的卡片上，看得到说明', [SIZE.laptop], still, async (ui) => {
    const [w, h] = ui.size;
    const [tile] = await ui.wordy(1);
    const { x, y } = await ui.place(tile!, [150, h - 120]);
    await ui.click([x, y]);
    const card = (await ui.box('#tile'))!;
    await ui.ok(card[0] > w / 2, `The card should move aside, but it is at ${card}`);
    await stroll(ui, [x, y], [card[0] + 40, card[3] - 20], '#tile');
    await ui.page.locator('#tile [data-tip]').first().hover({ timeout: 5000 });
    await ui.page.locator('#tip').waitFor({ timeout: 5000 });
    await ui.ok((await ui.state()).hover < 0, 'The mouse is on the card, but the card still tells about a tile it passed');
  });

  across('镜头动了，鼠标没动：卡片换成鼠标底下的那一格；只有滚轮和加减键改远近', [SIZE.desktop], { save, prefs: { auto: true } }, async (ui) => {
    await ui.select();
    const { x, y } = (await exposed(ui)).find(({ turns }) => turns === 0)!;
    for (const [name, act] of [
      // 走完一支，镜头自己飞到下一支；最后的 c 是回首都
      ['walking', () => ui.click([x, y])],
      ['wheel', () => ui.page.mouse.wheel(0, 900)], ['sideways wheel', () => ui.page.mouse.wheel(700, 0)],
      ...['ArrowRight', 'ArrowUp', '+', '-', 'c'].map((k) => [k, () => ui.page.keyboard.press(k)] as const),
    ] as const) {
      const [before, was] = [await ui.tileAt([x, y]), await ui.app.evaluate((a) => a.cam.scale)];
      await shift(ui, act);
      await ui.settle();
      const [under, { hover }, now] = [await ui.tileAt([x, y]), await ui.state(), await ui.app.evaluate((a) => a.cam.scale)];
      // 改远近的，鼠标底下不一定换一格；别的一定换了，远近也照旧
      const zooms = ['wheel', '+', '-'].includes(name);
      await ui.ok(hover === under && (zooms || under !== before), `After ${name} the mouse went from tile ${before} to ${under}, but the card tells about ${hover}`);
      await ui.ok(zooms === (now !== was), `After ${name} the scale went from ${was} to ${now}`);
    }
  });

  across('选着队伍指着自己的城：有人占着的写进不去，空着的写怎么走', [SIZE.laptop], still, async (ui) => {
    await ui.select();
    const city = citiesOf(save, save.human)[1]!;
    for (const [right, wrong] of [['占着，进不去', '按右键走过去'], ['按右键走过去', '占着，进不去']] as const) {
      // 第二遍，守军不在了
      if (right === '按右键走过去') await ui.load({ ...save, units: save.units.filter((u) => u.tile !== city.tile) });
      await ui.select();
      const { x, y } = await ui.place(city.tile, [ui.size[0] / 2, ui.size[1] * 0.4]);
      await ui.point([x, y]);
      const words = (await ui.written()).join();
      await ui.ok(words.includes(right) && !words.includes(wrong), `Over ${city.name} the map should say ${right}, but it says ${words}`);
    }
  });

  across('选着队伍：拖动地图不算叫它走；右键才走，走不动了还能改去处，「不去了」能撤掉', [SIZE.desktop], still, async (ui) => {
    await ui.select();
    const near = (await exposed(ui)).find(({ turns }) => turns === 0)!;
    await ui.point([near.x, near.y]);
    await ui.page.mouse.down();
    await shift(ui, () => ui.page.mouse.move(near.x + 60, near.y + 40, { steps: 4 }));
    await ui.page.mouse.up();
    await ui.ok((await ui.state()).units.startsWith(`${first.id}@${first.tile}:none`), 'Dragging the map sent the unit walking');
    const far = (await exposed(ui)).filter(({ turns }) => turns === 2);
    await ui.ok(far.length > 1, 'There should be at least two places to go');
    for (const { tile, x, y } of [far[0]!, far.at(-1)!]) {
      await ui.click([x, y], 'right');
      // 头一回走到走不动为止；第二回一步也走不了，只改去处
      const { goto, order } = await ui.app.evaluate((a) => Object.assign(a.s.units[0], { mp: 0 }));
      await ui.ok(order === 'goto' && goto === tile, `Sent to ${tile}, but heading for ${goto}`);
    }
    await ui.press('#unit [data-cmd=halt]');
    await ui.ok((await ui.state()).units.split(' ')[0]!.endsWith(':none'), 'The order was not called off');
  });

  across('地图缩到最小，点了队伍马上点隔壁一格，它就走过去；挨着格子的边连点两下，手抖过了界也不走', [SIZE.desktop], still, async (ui) => {
    const next = need(NEIGHBORS[first.tile]!.find((t) => vacant(save, t) && reachable(save, first).has(t)), 'free tile next to the unit');
    for (const far of [true, false]) {
      await ui.load(save);
      await ui.app.evaluate(({ cam }) => cam.zoomAt(cam.w / 2, cam.h / 2, 0.01));
      await ui.clear();
      const [a, b] = [await ui.place(first.tile, [ui.size[0] / 2, ui.size[1] * 0.4]), await ui.where(next)];
      /** 从队伍那一格的正中，往隔壁那一格走 k 成 */
      const at = (k: number): [number, number] => [a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k];
      await ui.click(at(far ? 0.35 : 0.46));
      await ui.click(at(far ? 0.75 : 0.54));
      await ui.settle();
      const { units } = await ui.state();
      await ui.ok(units.startsWith(`${first.id}@${far ? next : first.tile}:`), far ? 'The second click, on the next tile, was taken for a double click' : 'A double click at the edge of the tile sent the unit away');
    }
  });

  across('钉住一格，首领的话来了又走，卡片跟着上下挪：走得到卡片上；离开原处，指哪格说哪格', [SIZE.laptop], still, async (ui) => {
    const card = async (): Promise<readonly [number, number, number, number]> => need(await ui.box('#tile'), 'tile card');
    const said = async (): Promise<string> => coords(await ui.page.locator('#tile').innerText());
    const [tile] = await ui.wordy(1);
    const pinned = coords(tileHtml(save, save.human, tile!));
    const { x, y } = await ui.place(tile!, [ui.size[0] * 0.6, ui.size[1] * 0.4]);
    await ui.click([x, y]);
    // 首领开口了。鼠标从那一格一步步走到卡片上
    await ui.app.evaluate((a) => (a.hintSeen.clear(), a.refresh()));
    await ui.settle();
    const button = '#hint [data-cmd=hint-ok]';
    const ok = need(await ui.box(button), 'button to dismiss the chief');
    const [l, t, r, b] = await card();
    for (let i = 1; i <= 25; i++) await ui.page.mouse.move(x + (((l + r) / 2 - x) * i) / 25, y + (((t + b) / 2 - y) * i) / 25);
    await ui.ok((await ui.state()).hover < 0 && await said() === pinned, `The mouse walked to the card about ${pinned}, but it now tells about ${await said()}`);
    // 只剩这一句没说过，点掉就没有了。卡片落下来，鼠标从按钮那里直接到卡片上头去
    const id = await ui.page.getAttribute(button, 'data-arg');
    await ui.app.evaluate((a, seen) => { a.hintSeen = new Set(seen); }, HINTS.map((h) => h.id).filter((h) => h !== id));
    await ui.click([(ok[0] + ok[2]) / 2, (ok[1] + ok[3]) / 2]);
    await ui.settle();
    const [left, top, right] = await card();
    await ui.ok(top > t + 40, `The card should drop once the chief is quiet, but it went from ${t} to ${top}`);
    const above = [(left + right) / 2, top - 30] as const;
    await ui.page.mouse.move(...above);
    const under = coords(tileHtml(save, save.human, await ui.tileAt(above)));
    await ui.ok(await said() === under, `The mouse is over ${under}, but the card tells about ${await said()}`);
  });

  across('带触屏的笔记本：手指按着看一眼，再换鼠标，队伍卡就回来', [[1366, 768]], still, async (ui) => {
    await ui.select();
    const { x, y } = await ui.where(first.tile);
    await ui.hold([x - 200, y - 60]);
    await ui.ok((await ui.state()).peeking && !(await ui.box('#unit')), 'A long press should show the tile card in place of the unit card');
    const p = [x - 60, y + 140] as const;
    await ui.point(p);
    const now = await ui.state();
    await ui.ok(now.unit === first.id && now.hover >= 0 && now.hover === (await ui.tileAt(p)) && (await ui.box('#unit')), 'The unit card did not come back');
  });

  across('改窗口大小：看得见的队伍不跳，窗口窄了一半也不丢', [SIZE.laptop], still, async (ui) => {
    const [w, h] = ui.size;
    await ui.select();
    const before = await ui.place(first.tile, [130, h / 2]);
    await ui.resize([w + 10, h]);
    const after = await ui.where(first.tile);
    await ui.ok(before.clear && Math.hypot(after.x - before.x, after.y - before.y) < 12, `The unit jumped from ${before.x},${before.y} to ${after.x},${after.y}`);
    await ui.resize([w / 2, h]);
    await ui.ok((await ui.where(first.tile)).clear, 'The unit is gone from the narrower window');
  });

  across('首领有话说时，鼠标移向「知道了」：按钮原地不动，点得到', [SIZE.desktop], { ...still, hints: true }, async (ui) => {
    const button = '#hint [data-cmd=hint-ok]';
    const said = (): Promise<string[]> => ui.page.locator('#hint:not([hidden]) p').allInnerTexts();
    const [before, box] = [await said(), (await ui.box(button))!];
    const at = [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2] as const;
    for (const from of [[300, 395], [180, 480], [420, 520], [700, 200]] as const) await stroll(ui, from, at, button);
    await ui.click(at);
    await ui.ok(`${await said()}` !== `${before}`, 'Clicking the button did nothing');
  });

  across('敌人挨着队伍卡的上沿：指过去，看得到胜算', [SIZE.laptop, SIZE.desktop], still, async (ui) => {
    await ui.select();
    const [, top] = (await ui.box('#unit'))!;
    const { x, y } = await ui.place(foe.tile, [ui.size[0] / 2, top - 25]);
    await ui.point([x, y]);
    await ui.ok(await ui.page.locator('#unit .odds').isVisible(), 'No odds to be seen: the card grew over the enemy, and the mouse lost it');
  });
});
