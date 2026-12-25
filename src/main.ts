/** 入口：先把贴图解码好，再交给 App。 */
import { App } from './app.ts';
import albedo from './assets/moon-albedo.webp';
import slopeX from './assets/moon-slope-x.jpg';
import slopeY from './assets/moon-slope-y.jpg';
import horizonE from './assets/moon-horizon-e.jpg';
import horizonW from './assets/moon-horizon-w.jpg';

/** 宿主页面提供的热更新接口（可能不存在） */
interface Hot {
  data?: unknown;
  ready?: (start: (data: unknown) => void) => void;
  snapshot?: (f: () => unknown) => void;
}

/** 字体放在脚本里挂上：字体主机没有回应时，页面照样能开，只是先用系统字体。Toy 不许连外面的主机，一直用系统字体 */
for (const q of (globalThis.TOY && []) ?? ['family=Noto+Sans+SC:wght@400;500;700&family=Noto+Serif+SC:wght@500;700&family=ZCOOL+QingKe+HuangYou', 'family=Chakra+Petch:wght@500&text=0123456789']) {
  const l = document.createElement('link');
  l.rel = 'stylesheet';
  l.href = (globalThis.TOY && '') ?? `https://fonts.googleapis.com/css2?${q}&display=swap`;
  document.head.append(l);
}

async function image(src: string): Promise<HTMLImageElement> {
  const i = new Image();
  i.src = src;
  await i.decode();
  return i;
}

async function start(data: unknown): Promise<void> {
  const boot = document.querySelector<HTMLElement>('#boot');
  try {
    const [a, x, y, e, w] = await Promise.all([albedo, slopeX, slopeY, horizonE, horizonW].map(image));
    const app = new App({ albedo: a!, slopeX: x!, slopeY: y!, horizonE: e!, horizonW: w! });
    // 带这个标签的语句只留在调试版里，正式版构建时整句删掉，见 tools/build.ts
    DEBUG: Object.assign(window, { __app: app });
    app.boot(data);
    hot?.snapshot?.(() => app.snapshot());
  } catch (err) {
    console.error(err);
    // Toy 那一包的贴图要另外下载，断了网也会走到这里
    if (boot) boot.textContent = (globalThis.TOY && (err as Error).name === 'EncodingError' && '月面图没有下载完，画不出来。看看网络，再刷新一次。') || '这台设备的浏览器不支持 WebGL2，月面画不出来。换一个较新的浏览器再试试。';
  }
}

const hot = (window as unknown as { claude?: { hot?: Hot } }).claude?.hot;
if (hot?.ready) hot.ready((d) => void start(d));
else void start(hot?.data ?? {});
