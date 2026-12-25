/** 极薄的 DOM 工具：字符串模板、按需写入、统一的命令按钮。 */
import { icon, type IconName } from './icons.ts';

export function $<T extends HTMLElement = HTMLElement>(sel: string): T {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`Missing element: ${sel}`);
  return el;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: string | number): string => String(s).replace(/[&<>"']/g, (c) => ESC[c]!);
/** 嵌在别的页面里时，外链由外层接管，加了 target 反而打不开；单独打开时另开一页，免得离开这局 */
const TARGET = globalThis.top === globalThis.self ? ' target="_blank"' : '';
/** Toy 不许有带人离开的链接，那一包里只写出处在哪个网站，指着能看到完整地址 */
export const source = (url: string | null | undefined): string => (url ? (globalThis.TOY && ' <small data-tip="' + esc(url) + '">出处&nbsp;' + esc(url.split('/')[0]!) + '</small>') ?? ` <a href="${esc(url)}"${TARGET} rel="noopener noreferrer">出处</a>` : '');

const written = new WeakMap<Element, string>();

/** 内容没变就不碰 DOM；变了则保住内部滚动位置与键盘焦点。返回是否真的写入。 */
export function put(el: HTMLElement, html: string): boolean {
  if (written.get(el) === html) return false;
  const kept = [...el.querySelectorAll<HTMLElement>('[data-keep]')].map((x) => [x.dataset.keep!, x.scrollTop, x.scrollLeft] as const);
  const own = [el.scrollTop, el.scrollLeft] as const;
  const a = document.activeElement;
  const focus = a instanceof HTMLElement && el.contains(a) && a.dataset.cmd ? [a.dataset.cmd, a.dataset.arg ?? ''] : null;
  el.innerHTML = html;
  written.set(el, html);
  for (const [k, top, left] of kept) {
    const x = el.querySelector<HTMLElement>(`[data-keep="${k}"]`);
    if (x) {
      x.scrollTop = top;
      x.scrollLeft = left;
    }
  }
  [el.scrollTop, el.scrollLeft] = own;
  if (focus)
    for (const x of el.querySelectorAll<HTMLElement>('[data-cmd]'))
      if (x.dataset.cmd === focus[0] && (x.dataset.arg ?? '') === focus[1]) {
        x.focus({ preventScroll: true });
        break;
      }
  return true;
}

export interface BtnOpts {
  icon?: IconName;
  cls?: string;
  arg?: string | number;
  /** 不能点的原因；给了就禁用 */
  why?: string | null;
  tip?: string;
  key?: string;
  pressed?: boolean;
  /** 只有图标时的无障碍名称 */
  label?: string;
}
export function btn(cmd: string, text: string, o: BtnOpts = {}): string {
  const tip = o.why ?? o.tip;
  return (
    `<button type="button" class="btn ${o.cls ?? ''}" data-cmd="${cmd}"${o.arg !== undefined ? ` data-arg="${esc(o.arg)}"` : ''}` +
    `${o.why ? ' aria-disabled="true"' : ''}${tip ? ` data-tip="${esc(tip)}"` : ''}${o.label ? ` aria-label="${esc(o.label)}"` : ''}` +
    `${o.pressed !== undefined ? ` aria-pressed="${o.pressed}"` : ''}>` +
    `${o.icon ? icon(o.icon, 18) : ''}${text ? `<span>${esc(text)}</span>` : ''}${o.key ? `<kbd>${esc(o.key)}</kbd>` : ''}</button>`
  );
}

/** 带正负号的整数，用真正的减号 */
export const signed = (n: number): string => {
  const r = Math.round(n);
  return r > 0 ? `+${r}` : r < 0 ? `−${-r}` : '±0';
};
export const int = (n: number): string => (Number.isFinite(n) ? String(Math.round(n)) : '∞');
/** 没有进账时除以零得到无穷：只会出现在全城睡着的时候 */
export const turns = (n: number): string => (Number.isFinite(n) ? `${n} 回合` : '天亮再说');
export const bar = (k: number, cls = ''): string =>
  `<i class="bar ${cls}"><b style="width:${(Math.max(0, Math.min(1, k)) * 100).toFixed(1)}%"></b></i>`;
export { icon, type IconName };
