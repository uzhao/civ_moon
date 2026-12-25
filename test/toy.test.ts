/** 给 B 站 Toy 的那一包：入口够小，引用都是相对的而且都在，不连外面、没有链接，文件类型不出格。只查打出来的文件，不开浏览器。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { bundle, toy } from '../tools/build.ts';

const [files, usual] = await Promise.all([toy(), bundle()]);
const text = (name: string): string => Buffer.from(files.get(name)!).toString('utf8');
const named = (ext: string): string[] => [...files.keys()].filter((f) => path.extname(f) === ext);
const html = text('index.html');
const [js, css] = ['.js', '.css'].map((ext) => named(ext).map(text).join('\n')) as [string, string];

test('入口不超过 1 MB；除它以外都在 assets/ 里，名字带内容指纹，类型只有这几种', () => {
  assert.ok(files.get('index.html')!.length <= 1024 * 1024, `index.html is ${files.get('index.html')!.length} bytes`);
  for (const f of files.keys()) if (f !== 'index.html') assert.match(f, /^assets\/[a-z-]+-[A-Z0-9]{8}\.(js|css|webp|jpg)$/);
  assert.deepEqual(['.html', '.js', '.css', '.webp', '.jpg'].map((ext) => named(ext).length), [1, 1, 1, 1, 4]);
});

test('引用一律是相对地址，指着的文件都在，也没有谁都用不着的文件', () => {
  const refs = [
    ...[...html.matchAll(/\b(?:src|href)="([^"]*)"/g)].map((m) => m[1]!),
    // 脚本里贴图的地址也从 index.html 算起。不带斜杠的是地图数据里记着的原始文件名，不会去要
    ...[...js.matchAll(/"([^"\n]*\/[^"\n]*\.(?:webp|jpg|png|json|css|js))"/g)].map((m) => m[1]!),
  ];
  for (const r of refs) assert.ok(r.startsWith('./') && files.has(r.slice(2)), `Broken reference: ${r}`);
  assert.deepEqual([...new Set(refs)].sort(), [...files.keys()].filter((f) => f !== 'index.html').map((f) => `./${f}`).sort());
  assert.doesNotMatch(css, /url\(|@import/);
});

test('不连外面的主机，没有带人离开的链接，出处写明是哪个网站', () => {
  for (const f of ['index.html', ...named('.js'), ...named('.css')]) {
    // SVG 的命名空间只是个名字，不会去连
    assert.deepEqual(text(f).replaceAll('http://www.w3.org/2000/svg', '').match(/.{0,60}\b(?:https?|wss?):\/\/.{0,60}/g), null, f);
    assert.doesNotMatch(text(f), /<a\b|preconnect|googleapis/, f);
  }
  assert.match(js, /出处&nbsp;/);
  assert.match(js, /"en\.wikipedia\.org\//);
});

test('平常那一包不受影响：还是一个文件，字体和链接都在', () => {
  assert.ok(usual.includes('https://fonts.googleapis.com/css2') && usual.includes('rel="noopener noreferrer">出处</a>') && usual.includes('"https://en.wikipedia.org/'));
  assert.doesNotMatch(usual, /出处&nbsp;|\.\/assets\/|globalThis\.TOY/);
});
