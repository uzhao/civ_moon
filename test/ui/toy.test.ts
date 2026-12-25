/** 给 B 站 Toy 的那一包：像那边一样挂在子目录底下，开得了局，刷新接着玩，不往外连，也不缺文件。 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import type { Page } from 'playwright';
import { toy } from '../../tools/build.ts';
import { SITE, SIZE, chrome } from './page.ts';

const HOME = `${SITE}toy/some-slug/`;
const TYPE: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.webp': 'image/webp', '.jpg': 'image/jpeg' };
const files = toy();

/** 开一页，记下它都要了什么。missing：这个文件当作没下载到 */
async function open(missing?: RegExp): Promise<{ page: Page; asked: Set<string>; errors: string[] }> {
  const pack = await files;
  const [width, height] = SIZE.window;
  const page = await (await chrome()).newPage({ viewport: { width, height } });
  page.setDefaultTimeout(15e3);
  const [asked, errors] = [new Set<string>(), [] as string[]];
  page.on('pageerror', (e) => errors.push(String(e.stack ?? e)));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('**/*', (r) => {
    const url = r.request().url();
    asked.add(url);
    const name = url.startsWith(HOME) ? url.slice(HOME.length) : '';
    const body = missing?.test(name) ? undefined : pack.get(name);
    return body ? r.fulfill({ body: Buffer.from(body), contentType: TYPE[path.extname(name)]! }) : r.fulfill({ status: 404 });
  });
  await page.goto(`${HOME}index.html`, { waitUntil: 'commit' });
  return { page, asked, errors };
}

describe('Toy 那一包', () => {
  test('挂在子目录底下：开局、过一回合、刷新后接着玩，要的文件正好是包里那几个', async () => {
    const { page, asked, errors } = await open();
    const turn = async (): Promise<string> => await page.locator('#sky h1').getAttribute('data-tip') ?? '';
    for (const q of ['[data-cmd=new-game]', '#unit [data-cmd=found]', '#city .opt:not(.off) .pick', '#turn [data-cmd=end-turn]']) await page.locator(q).first().click();
    assert.match(await turn(), /第 2 回合/);
    await page.reload({ waitUntil: 'commit' });
    await page.locator('[data-cmd=continue]').click();
    assert.match(await turn(), /第 2 回合/);
    for (const k of ['codex:how', 'codex:land', 'codex:true']) await page.locator(`:is(#menu, #modal) [data-arg="${k}"]`).last().click();
    assert.match(await page.locator('#modal .facts dd').first().innerText(), /出处\s[\w.-]+\.\w+$/);
    assert.equal(await page.locator('a').count(), 0, 'There is a link in the page');
    assert.deepEqual([...asked].sort(), [...(await files).keys()].map((f) => HOME + f).sort());
    assert.deepEqual(errors, [], 'The page threw errors');
    await page.close();
  });

  test('贴图没下载下来：说的是网络，不怪浏览器', async () => {
    const { page } = await open(/slope-x/);
    await page.waitForFunction(() => /网络/.test(document.querySelector('#boot')?.textContent ?? ''));
    await page.close();
  });
});
