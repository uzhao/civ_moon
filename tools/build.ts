/**
 * 构建：esbuild 打包脚本，连同样式与贴图内联成一个自包含的 dist/index.html。
 * 用法：node tools/build.ts          构建一次
 *       node tools/build.ts --serve  起本地服务，每次刷新页面都重新构建
 *       node tools/build.ts --debug  另出一个调试版 dist/debug.html
 * 调试版和正式版只差一处：游戏实例挂在 window.__app 上，浏览器控制台里能直接查。test/ui/ 用的也是它。
 */
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

export async function bundle(debug = false): Promise<string> {
  const r = await build({
    entryPoints: [path.join(ROOT, 'src/main.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    target: 'es2022',
    charset: 'utf8',
    legalComments: 'none',
    dropLabels: debug ? [] : ['DEBUG'],
    loader: { '.webp': 'dataurl', '.png': 'dataurl', '.jpg': 'dataurl', '.css': 'text' },
    logLevel: 'warning',
  });
  // 脚本内联进 HTML 时，字符串里的 </script 会提前结束标签
  const js = r.outputFiles[0]!.text.replaceAll('</script', '<\\/script');
  const css = await readFile(path.join(ROOT, 'src/ui/style.css'), 'utf8');
  const html = await readFile(path.join(ROOT, 'src/index.html'), 'utf8');
  return html.replace('/*__CSS__*/', () => css).replace('/*__JS__*/', () => js);
}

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
  } else {
    const debug = process.argv.includes('--debug');
    const html = await bundle(debug);
    await mkdir(path.join(ROOT, 'dist'), { recursive: true });
    const out = path.join(ROOT, debug ? 'dist/debug.html' : 'dist/index.html');
    await writeFile(out, html);
    console.log(`Wrote ${path.relative(ROOT, out)} (${(Buffer.byteLength(html) / 1048576).toFixed(2)} MiB)`);
  }
}
