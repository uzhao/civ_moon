/** 声音：打开就响，按静音、切到别的标签页就停。不管好不好听，只量有没有动静。 */
import { describe } from 'node:test';
import { SIZE, across } from './page.ts';

describe('声音', () => {
  across('喇叭打开就响；切到别的标签页就停，回来接着响；按 M 静音，再按又响', [SIZE.window], {}, async (ui) => {
    // 在游戏和扬声器之间搭一只耳朵。头一下点击以后声音才接上，所以在标题页上就得搭好
    await ui.page.evaluate(() => {
      const { connect } = AudioNode.prototype;
      AudioNode.prototype.connect = function (this: AudioNode, to: any, ...rest: any[]) {
        if (to instanceof AudioDestinationNode) Reflect.apply(connect, this, [(window as any).testEar = to.context.createAnalyser()]);
        return Reflect.apply(connect, this, [to, ...rest]);
      } as typeof connect;
    });
    /** 在这么多毫秒里，有没有听见动静 */
    const heard = (ms: number): Promise<boolean> => ui.page.evaluate(async (ms) => {
      const wave = new Float32Array(2048);
      for (const end = performance.now() + ms; performance.now() < end; await new Promise((r) => setTimeout(r, 20))) {
        (window as any).testEar?.getFloatTimeDomainData(wave);
        if (wave.some((v) => Math.abs(v) > 0.002)) return true;
      }
      return false;
    }, ms);
    /** 渐弱要一会儿，等它过去再听 */
    const hush = (): Promise<boolean> => ui.wait(900).then(() => heard(800)).then((x) => !x);
    const tab = (state: string): Promise<void> => ui.page.evaluate((state) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
    await ui.press('[data-cmd=new-game]');
    await ui.ok(await hush(), 'There is sound although it is switched off');
    await ui.press('#menu [data-cmd=mute]');
    await ui.ok(await heard(15e3), 'No sound after switching it on');
    await tab('hidden');
    await ui.ok(await hush(), 'It plays on behind another tab');
    await tab('visible');
    await ui.ok(await heard(15e3), 'Back on this tab, there is no sound');
    await ui.page.keyboard.press('m');
    await ui.ok(await hush(), 'M does not switch the sound off');
    await ui.page.keyboard.press('m');
    await ui.ok(await heard(15e3), 'M does not switch the sound on again');
  });
});
