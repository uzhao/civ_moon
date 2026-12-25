/** 触屏：手指点的、按的、滑的，只做它看上去该做的那一件事。各条互不相干，几条一起跑省时间。 */
import { describe } from 'node:test';
import { capitalOf, isMilitary, newGame, reachable } from '../../src/engine/index.ts';
import { N, NEIGHBORS, W } from '../../src/geo.ts';
import { WILD } from '../../src/types.ts';
import { SIZE, across, need, played, type Point, type Ui } from './page.ts';

/** 第 1 回合，地上没有资源：格子卡上资源那一行带着说明，点它是看说明，别让它正好盖在「建城」上 */
const dawn = { ...played('tranq', 1), resource: '.'.repeat(N) };
/** 第 20 回合：首都闲着，只剩一个人；三座城各来一条消息；队伍都歇着，头一支旁边有一格空地，还有一格站着敌军 */
const save = played('tranq', 20);
const towns = save.cities.filter((c) => c.civ === save.human);
const town = Object.assign(capitalOf(save, save.human)!, { item: null, queue: [], pop: 1 });
for (const { name, tile } of towns.slice(0, 3)) save.log.push({ turn: save.turn, civ: save.human, tone: 'info', text: `${name}来信`, tile });
for (const u of save.units) u.order = 'sleep';
const unit = save.units.find((u) => u.civ === save.human && isMilitary(u) && u.type !== 'scout')!;
const [free, foe] = [...reachable(save, unit)].filter((t) => NEIGHBORS[unit.tile]!.includes(t) && ![...save.units, ...save.cities].some((x) => x.tile === t)) as [number, number];
save.units = [unit, { ...unit, id: save.nextId++, civ: WILD, tile: foe }, ...save.units.filter((u) => u !== unit)];
const midway = { save, prefs: { still: true } };

/** 点一下，或者连点几下，每下都等界面跟上。两下隔 0.42 秒：浏览器已经不当它是双击，全靠游戏自己认。时刻由我们写明，机器再忙也不走样 */
const tap = async (ui: Ui, [x, y]: Point, times = 1): Promise<void> => {
  const cdp = await ui.page.context().newCDPSession(ui.page);
  for (let i = 0, now = Date.now(); i < times; i++, now += 420) {
    await ui.wait(Math.max(0, now - Date.now()));
    await Promise.all((['touchStart', 'touchEnd'] as const).map((type) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchStart' ? [{ x, y }] : [], timestamp: now / 1000 })));
    await ui.settle();
  }
};
/** 按着的手指往上推，停稳了才松手：带着余劲松开，换了页还会接着滚 */
const push = async (ui: Ui, [x, y]: Point, far: number): Promise<void> => {
  for (let d = 30; d <= far; d += 30) await ui.move([x, y - d]);
  await ui.settle();
  await ui.up();
};
/** 点得着的按钮，各自的正中。滚到外面的、被盖住的不算 */
const spots = (ui: Ui, buttons: string): Promise<Point[]> => ui.page.$$eval(buttons, (l) => l.map((e) => [e, e.getBoundingClientRect()] as const)
  .map(([e, r]) => [e, r.left + r.width / 2, r.top + r.height / 2] as const)
  .filter(([e, x, y]) => e.contains(document.elementFromPoint(x, y))).map(([, x, y]) => [x, y] as const));
const middle = (ui: Ui, tile: number): Promise<Point> => ui.where(tile).then(({ x, y }) => [x, y] as const);
/** 这一格连同四周都露着，不只是正中那一点 */
const bare = (ui: Ui, tile: number): Promise<boolean> => ui.app.evaluate((a, tile) => {
  const [x, y] = a.cam.tileToScreen(tile);
  return [[0, 0], [18, 0], [-18, 0], [0, 18], [0, -18]].every(([dx, dy]) => document.elementFromPoint(x + dx!, y + dy!) === a.canvas);
}, tile);
/** 把一格挪到面板的下沿，正中压在底下，按住露着的那一角看一眼：它该自己露出来 */
const peek = async (ui: Ui, tile: number, panel: string): Promise<void> => {
  const [left, , , bottom] = (await ui.box(panel))!;
  const { x, y } = await ui.place(tile, [left + 40, bottom - 10]);
  await ui.hold([x, y + 15]);
  await ui.ok((await ui.state()).hover === tile && await bare(ui, tile), `A look at tile ${tile} should bring it out from under ${panel}`);
};

describe('触屏', { concurrency: 3 }, () => {
  across('看一眼：点一下、连点两下格子卡，或者在地图上滑一下，都不会按到底下的「建城」', [SIZE.phone, SIZE.small, SIZE.wide, SIZE.tablet], { save: dawn, prefs: { still: true } }, async (ui) => {
    const { tile } = await ui.select((u) => u.type === 'settler');
    const found = (await spots(ui, '#unit [data-cmd=found]'))[0]!;
    const tried = new Set<string>();
    for (const p of [...await spots(ui, '#unit [data-cmd]:not([data-cmd=found])'), found]) {
      await ui.select((u) => u.type === 'settler');
      await ui.hold(await middle(ui, tile - 1));
      const before = await ui.state();
      await ui.ok(before.hover === tile - 1 && await bare(ui, tile - 1), 'A long press should bring up the card and leave the tile in sight');
      // 卡片比队伍卡小，有的按钮原来的位置现在露着地图，就在那里滑一下。手机竖屏上两张卡一样宽，可能一个也不露
      const under = await ui.page.evaluate(([x, y]) => (document.elementFromPoint(x, y)!.closest('#tile') ? 'card' : 'map'), p);
      tried.add(under);
      if (under === 'card') await tap(ui, p, p === found ? 2 : 1);
      else await Promise.all([ui.down([p[0] - 9, p[1]]), ui.move(p), ui.up()]).then(() => ui.settle());
      // 点在带说明的字上是看说明，卡片留着；碰了别处就收起来
      const now = JSON.stringify(await ui.state());
      await ui.ok(now === JSON.stringify(await ui.tip() ? before : { ...before, hover: -1, peeking: false }), `Touching the ${under} should only close the card: ${now}`);
    }
    await ui.ok(tried.has('card') && (tried.has('map') || ui.size[0] < 800), `The buttons only lay under the ${[...tried]}`);
    await ui.wait(600);
    await tap(ui, found);
    await ui.ok((await ui.state()).cities === 1, 'The found button should work again a moment later');
  });

  across('横屏：点左下角的格子，卡片不出屏、不压菜单，那一格也露得出来', [SIZE.wide, SIZE.short, SIZE.tiny, [740, 360]], () => ({ save: played('tranq', 40), prefs: { still: true } }), async (ui) => {
    let tried = 0;
    for (const tile of await ui.wordy(4)) for (const [left, up] of [[150, 70], [90, 150], [240, 60]] as const) {
      await ui.clear();
      const { x, y, clear } = await ui.place(tile, [left, ui.size[1] - up]);
      if (!clear) continue;
      tried++;
      await tap(ui, [x, y]);
      await ui.ok((await ui.state()).tile === tile, `Tapped tile ${tile} but got another one`);
      const over = (await ui.overlaps('#tile', '#menu', '#toasts > *', '#sky')).filter((q) => q.includes('#tile'));
      await ui.ok(!over.length && !(await ui.outside('#tile')).length, `The card at ${await ui.box('#tile')} covers something or runs off the screen: ${over}`);
      await ui.ok(await bare(ui, tile), `Tile ${tile} stays hidden under a panel`);
    }
    await ui.ok(tried > 6, `Only ${tried} tiles could be placed in the lower left corner`);
  });

  across('竖屏：说明再长、消息再多，点中的那一格也整个露在外面', [SIZE.phone, SIZE.small], () => ({ save: played('tranq', 40), prefs: { still: true } }), async (ui) => {
    const s = played('tranq', 40);
    // 只留寻常的消息。坏消息无论如何要看得见，说明太长时会盖着那一格，点一下收走
    s.log = [];
    for (const talk of [false, true]) {
      s.log.push({ turn: s.turn, civ: s.human, tone: 'good', text: '「群星」打退了无帆者，夺回 9 光，救下 1 人', tile: 0 }, ...['晨曦', '静水'].map((c) => ({ turn: s.turn, civ: s.human, tone: 'info' as const, text: `「${c}」多了一支掷石手`, tile: 0 })));
      await ui.app.evaluate((a, talk) => { if (talk) a.hintSeen = new Set(); }, talk);
      await ui.load(s);
      await ui.ok(talk ? await ui.box('#hint') : (await ui.toasts()).length > 2, 'There should be something in the way');
      for (const tile of await ui.wordy(3)) {
        await ui.clear();
        const { x, y, clear } = await ui.place(tile, [ui.size[0] * 0.3, ui.size[1] * 0.7]);
        await ui.ok(clear, 'The place to tap is covered');
        await tap(ui, [x, y]);
        await ui.ok((await ui.state()).tile === tile && await bare(ui, tile), `Tile ${tile} is still under a panel${talk ? ', the chief is talking' : ''}`);
      }
    }
  });

  across('长按一格只是看一眼：面板不长高，那一格露得出来，队伍和指路都留着；再点一下才走过去', [SIZE.phone, SIZE.wide, SIZE.short, SIZE.tiny], midway, async (ui) => {
    await ui.select();
    await ui.press('#unit [data-cmd=aim]');
    const [before, sky] = [await ui.state(), String(await ui.box('#sky'))];
    await peek(ui, free, '#sky');
    const now = JSON.stringify(await ui.state());
    await ui.ok(before.aiming && now === JSON.stringify({ ...before, hover: free, peeking: true }), `A long press should only look: ${now}`);
    await ui.ok(String(await ui.box('#sky')) === sky, `The sky panel grows under the finger: ${await ui.box('#sky')}, was ${sky}`);
    await tap(ui, await middle(ui, free));
    await ui.ok((await ui.state()).units.includes(`${unit.id}@${free}:`), `A tap after the look should send the unit to ${free}`);
  });

  across('看一眼：镜头为那一格挪开了，收起卡片就回到队伍身边；自己拖开、捏合过的，镜头不再自己走', [SIZE.phone, SIZE.small], midway, async (ui) => {
    const far = unit.tile - 3 * W;
    const view = (): Promise<string> => ui.settle().then(() => ui.app.evaluate((a) => [a.cam.x, a.cam.y, a.cam.scale].join()));
    // 点卡片最上面的空白，那里没有带说明的字
    const shut = (): Promise<void> => ui.page.locator('#tile').tap({ position: { x: 40, y: 3 } }).then(() => ui.settle());
    await ui.select();
    await peek(ui, far, '#menu');
    await ui.ok(!(await bare(ui, unit.tile)), 'The camera should leave the unit to show the peeked tile');
    await shut();
    await ui.ok(await bare(ui, unit.tile), 'Closing the card leaves the unit out of sight');
    await peek(ui, far, '#menu');
    const [x, y] = await middle(ui, far);
    await ui.swipe([40, y], [ui.size[0] - 40, y]);
    await peek(ui, await ui.tileAt([x, y]), '#menu');
    let there = await view();
    await shut();
    await ui.ok(await view() === there, 'The map jumps back after the player dragged it away');
    // 按着看的时候再放上一根手指，就是要缩放
    await ui.down([x, y]);
    await ui.wait(560);
    await ui.down([x, y], [60, y - 50]);
    for (let d = 15; d <= 90; d += 15) await ui.move([x, y + d], [60 - d / 3, y - 50 + d]);
    there = await view();
    await ui.ok(!(await ui.where((await ui.state()).hover)).clear, 'The pinch should push the tile under the card, or nothing would pull the camera');
    await ui.up();
    await ui.ok(await view() === there, 'The camera moves by itself after a pinch');
  });

  across('进攻：点一下敌人先看战果，再点一下才动手', [SIZE.phone, SIZE.wide], midway, async (ui) => {
    const health = (): Promise<number> => ui.app.evaluate((a) => a.s.units.reduce((n: number, u: any) => n + u.hp, 0));
    const full = await health();
    await ui.select();
    await tap(ui, await middle(ui, foe));
    await ui.ok(await health() === full && await ui.box('#unit .odds'), 'The first tap should show the odds and nothing else');
    // 紧跟着的第二下算连点，胜算还没看清，不作数
    await ui.wait(600);
    await tap(ui, await middle(ui, foe));
    await ui.ok(await health() < full, 'The second tap does not attack');
  });

  across('城市抽屉：长按只出说明，再往上滑就收起说明；在手指底下弹出来时不误按，过一会儿再点才下单', [SIZE.phone, SIZE.wide], midway, async (ui) => {
    const item = (): Promise<string> => ui.app.evaluate((a, id) => JSON.stringify(a.s.cities.find((c: any) => c.id === id).item), town.id);
    await ui.press('[data-cmd=goto-capital]');
    const at = need((await spots(ui, '#city .opt:not(.off) .pick'))[0], 'button to press in the drawer');
    await ui.hold(at);
    await ui.ok(await ui.tip() && await item() === 'null', `A long press should explain the button, not press it: ${await item()}`);
    await ui.down(at);
    await ui.page.locator('#tip').waitFor();
    await push(ui, at, 90);
    await ui.ok(!(await ui.tip()) && await item() === 'null', `Scrolling should put the note away and press nothing: ${await item()}`);
    await ui.clear();
    await ui.ok((await ui.place(town.tile, at)).clear, 'The city cannot be put where the button will pop up');
    await tap(ui, at, 2);
    await ui.ok((await ui.state()).city === town.id && await item() === 'null', `Tapping the city pressed a button in its drawer: ${await item()}`);
    await ui.wait(600);
    await tap(ui, at);
    await ui.ok(await item() !== 'null', 'The button should work a moment later');
  });

  across('往上滑：窗口、终幕、标题页都从头看起，跟着手指走，滑过的按钮不算按下', [SIZE.phone, SIZE.wide], midway, async (ui) => {
    const flick = async (box: string, go: () => Promise<void>): Promise<void> => {
      await go().then(() => ui.settle());
      const [opened, before] = await ui.page.$eval(box, (e) => [e.scrollTop, (e.scrollTo(0, 0), e.innerHTML)] as const);
      // 从最底下的按钮起手；没有按钮的，从正中
      const at = (await spots(ui, `${box}, ${box} [data-cmd]`)).at(-1)!;
      await ui.down(at);
      await push(ui, at, 150);
      const [top, after] = await ui.page.$$eval(box, ([e]) => [e?.scrollTop ?? 0, e?.innerHTML] as const);
      await ui.ok(after === before, `Scrolling ${box} pressed something`);
      await ui.ok(top > 20, `${box} does not follow the finger`);
      await ui.ok(!opened, `${box} should open at the top, not at ${opened}`);
      // 机器忙的时候，松手仍会带点余劲：等它滑停了再换页，不然新的一页跟着滑
      for (let was = -1, now = top; now !== was;) {
        was = now;
        await ui.wait(100);
        now = await ui.page.$eval(box, (e) => e.scrollTop);
      }
    };
    for (const what of ['victory', 'codex:log']) await flick('#modal .scroll', () => ui.app.evaluate((a, what) => a.command('open', what), what));
    // 终幕和标题页前后脚：上一页滑到了哪，不该带到下一页
    const over = (): Promise<void> => ui.load({ ...save, winner: { civ: save.human, kind: 'ring', turn: save.turn } });
    for (const [page, go] of [['.finale', over], ['.title', () => ui.press('[data-cmd=to-title]')], ['.finale', over]] as const) await flick(`#screen:has(${page})`, go);
  });

  across('转屏：选着的队伍、开着的城、钉住的和长按看着的格子，转过去再转回来都还看得见', [SIZE.phone], midway, async (ui) => {
    for (const [what, tile] of Object.entries({ unit: unit.tile, city: town.tile, 'pinned tile': free, 'peeked tile': free })) {
      if (what === 'city') await ui.press('[data-cmd=goto-capital]');
      else await (what === 'pinned tile' ? ui.clear() : ui.select());
      // 左上角的格子，转过去就到了天象面板底下。选着队伍时长按是看一眼，没选就是钉住它
      await ui.place(tile, [60, 205]);
      if (tile === free) await ui.hold(await middle(ui, tile));
      await ui.ok(tile !== free || await ui.box('#tile'), 'A long press should bring up the card and leave it there');
      for (const size of [SIZE.wide, SIZE.phone]) {
        await ui.resize(size);
        await ui.ok(await bare(ui, tile), `Turning to ${size.join('x')} hides the ${what}`);
      }
    }
  });

  across('消息：连点两下只收一条，镜头停在它说的地方；开着城时旧消息先收着，办不到的缘由照样看得见', [SIZE.phone, SIZE.wide], midway, async (ui) => {
    const [first, ...rest] = await ui.toasts();
    const { tile } = towns.find((c) => first!.includes(c.name))!;
    await tap(ui, (await spots(ui, '#toasts .toast'))[0]!, 2);
    await ui.ok(rest.length && String(await ui.toasts()) === String(rest), `Only the first message should go, left: ${await ui.toasts()}`);
    await ui.ok((await ui.state()).tile === tile && await bare(ui, tile), 'The map should stop where the first message points');
    await ui.press('[data-cmd=goto-capital]');
    const why = await ui.page.$eval('#city .opt.off .pick', (e) => (e.scrollIntoView({ block: 'center' }), e.getAttribute('data-tip')));
    await tap(ui, (await spots(ui, '#city .opt.off .pick'))[0]!);
    await ui.ok(String(await ui.toasts()) === why, `Only the reason should show while a city is open, got: ${await ui.toasts()}`);
  });

  across('旁观：点一格，那一格不会被自己的卡片盖住', [SIZE.phone], { prefs: { still: true } }, async (ui) => {
    await ui.load(newGame({ tribe: null, seed: 11 }));
    await ui.press('[data-cmd=pause]');
    const at: Point = [200, (await ui.box('#turn'))![1] - 24];
    const tile = await ui.tileAt(at);
    await tap(ui, at);
    await ui.ok((await ui.state()).tile === tile && (await ui.box('#tile'))![1] < at[1], 'The card should come up right under the finger');
    await ui.ok(await bare(ui, tile), `Tile ${tile} is hidden under its own card`);
  });
});
