/**
 * 构建：esbuild 打包脚本，连同样式与贴图内联成一个自包含的 dist/index.html。
 * 用法：node tools/build.ts          构建一次
 *       node tools/build.ts --serve  起本地服务，每次刷新页面都重新构建
 *       node tools/build.ts --debug  另出一个调试版 dist/debug.html
 *       node tools/build.ts --toy    另出一包给 B 站 Toy 的 dist/toy/
 * 调试版和正式版只差一处：游戏实例挂在 window.__app 上，浏览器控制台里能直接查。test/ui/ 用的也是它。
 * Toy 那一包差在哪，见下面的 toy()。
 */
import { build, type BuildOptions } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const MAIN = path.join(ROOT, 'src/main.ts');
const STYLE = path.join(ROOT, 'src/ui/style.css');
const TOY = path.join(ROOT, 'dist/toy');
const page = (): Promise<string> => readFile(path.join(ROOT, 'src/index.html'), 'utf8');

const options = (toy: boolean): BuildOptions & { write: false } => ({
  bundle: true,
  write: false,
  format: 'iife',
  target: 'es2022',
  charset: 'utf8',
  legalComments: 'none',
  // 源码里的开关，说明在 src/assets.d.ts
  define: { 'globalThis.TOY': toy ? 'true' : 'undefined' },
  logLevel: 'warning',
});

export async function bundle(debug = false): Promise<string> {
  const r = await build({
    ...options(false),
    entryPoints: [MAIN],
    dropLabels: debug ? [] : ['DEBUG'],
    loader: { '.webp': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.css': 'text' },
  });
  // 脚本内联进 HTML 时，字符串里的 </script 会提前结束标签
  const js = r.outputFiles[0]!.text.replaceAll('</script', '<\\/script');
  const css = await readFile(STYLE, 'utf8');
  return (await page()).replace('/*__CSS__*/', () => css).replace('/*__JS__*/', () => js);
}

/**
 * 给 B 站 Toy 的那一包，返回文件名和内容。同一份源码，只按那边的规矩改几处：
 * - 入口 index.html 不能超过 1 MB：脚本、样式、贴图各自成文件，名字里带内容指纹，没改的下次不用重新下载
 * - 页面挂在 /toy/<名字>/ 底下：引用一律写相对地址
 * - 不许连外面的主机，不许有带人离开的链接：不挂网上的字体，出处只写网站名，数据里的网址去掉 https://
 */
export async function toy(): Promise<Map<string, Uint8Array>> {
  const { outputFiles } = await build({
    ...options(true),
    entryPoints: [MAIN, STYLE],
    outdir: TOY,
    entryNames: 'assets/[name]-[hash]',
    assetNames: 'assets/[name]-[hash]',
    // 贴图的地址由网页来解析，要从 index.html 算起；不写这个，esbuild 会从脚本所在的 assets/ 算起
    publicPath: './',
    dropLabels: ['DEBUG'],
    loader: { '.webp': 'file', '.png': 'file', '.jpg': 'file', '.css': 'copy' },
    // 开关折叠以后，?? 的左边必然有值，这正是要的
    logOverride: { 'suspicious-nullish-coalescing': 'silent' },
    plugins: [{
      name: 'bare-urls',
      setup: (b) => b.onLoad({ filter: /\.json$/ }, async (f) => ({ contents: (await readFile(f.path, 'utf8')).replace(/"https?:\/\//g, '"'), loader: 'json' })),
    }],
  });
  const files = new Map(outputFiles.map((f) => [path.relative(TOY, f.path).replaceAll('\\', '/'), f.contents]));
  const named = (ext: string): string => `./${[...files.keys()].find((f) => f.endsWith(ext))}`;
  const html = (await page())
    .replace(/<link rel="preconnect".*\n/g, '')
    .replace(/<style>.*<\/style>/s, `<link rel="stylesheet" href="${named('.css')}">`)
    .replace(/<script>.*<\/script>/s, `<script src="${named('.js')}"></script>`);
  return files.set('index.html', Buffer.from(html));
}

const mib = (bytes: number): string => `${(bytes / 1048576).toFixed(2)} MiB`;

if (import.meta.filename === process.argv[1]) {
  if (process.argv.includes('--serve')) {
    const port = Number(process.env.PORT ?? 5173);
    createServer(async (req, res) => {
      if (req.url !== '/' && !req.url?.startsWith('/?')) {
        res.writeHead(404).end();
        return;
      }
      try {
        const html = await bundle();
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html);
      } catch (e) {
        res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end(String(e));
      }
    }).listen(port, '127.0.0.1', () => console.log(`Serving http://127.0.0.1:${port}/`));
  } else if (process.argv.includes('--toy')) {
    const files = await toy();
    // 名字带指纹，旧的不会被盖掉，先整个清空
    await rm(TOY, { recursive: true, force: true });
    await mkdir(path.join(TOY, 'assets'), { recursive: true });
    for (const [name, body] of files) {
      await writeFile(path.join(TOY, name), body);
      console.log(`Wrote dist/toy/${name} (${mib(body.length)})`);
    }
  } else {
    const debug = process.argv.includes('--debug');
    const html = await bundle(debug);
    await mkdir(path.join(ROOT, 'dist'), { recursive: true });
    const out = path.join(ROOT, debug ? 'dist/debug.html' : 'dist/index.html');
    await writeFile(out, html);
    console.log(`Wrote ${path.relative(ROOT, out)} (${mib(Buffer.byteLength(html))})`);
  }
}
