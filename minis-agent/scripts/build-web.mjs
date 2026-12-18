import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
export const policy = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export async function bundleWeb() {
  const result = await build({ entryPoints: [fileURLToPath(new URL('web/app.js', root))],
    bundle: true, format: 'iife', target: 'chrome100', write: false, charset: 'utf8', legalComments: 'inline' });
  const source = await readFile(new URL('web/index.html', root), 'utf8');
  return {
    html: source.replace('<title>', `<meta http-equiv="Content-Security-Policy" content="${policy}"><title>`)
      .replace('<script type="module" src="app.js"></script>', '<script src="app.js"></script>'),
    script: result.outputFiles[0].text,
    css: await readFile(new URL('web/theme.css', root), 'utf8'),
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const assets = await bundleWeb();
  await mkdir(new URL('build/web/', root), { recursive: true });
  for (const [name, text] of Object.entries({ 'index.html': assets.html, 'app.js': assets.script, 'theme.css': assets.css })) {
    await writeFile(new URL(`build/web/${name}`, root), text);
  }
  console.log('已生成 WebView 本地资产；尚不代表 APK 或真机验证通过。');
}
