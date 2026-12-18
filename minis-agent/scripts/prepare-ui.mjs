import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const root = new URL('../', import.meta.url);
const source = await readFile(new URL('reference/original-ui.html', root), 'utf8');
const provenance = JSON.parse(await readFile(new URL('reference/provenance.json', root), 'utf8'));
if (createHash('sha256').update(source).digest('hex') !== provenance.uiSha256) {
  throw new Error('Original UI changed: restore the reference before preparing a working copy.');
}
const scripts = [...source.matchAll(/<script>([\s\S]*?)<\/script>/g)];
if (scripts.length !== 1) throw new Error('Expected one original application script.');
const [block, javascript] = scripts[0];
const style = source.match(/<style>([\s\S]*?)<\/style>/);
if (!style) throw new Error('Original stylesheet not found.');
const html = source
  .replace(style[0], '<link rel="stylesheet" href="theme.css">')
  .replace(block, '<script src="app.js"></script>');
await mkdir(new URL('web/', root), { recursive: true });
// Exclusive creation: never overwrite later UI work by re-running preparation.
await writeFile(new URL('web/theme.css', root), style[1], { flag: 'wx' });
await writeFile(new URL('web/app.js', root), javascript, { flag: 'wx' });
await writeFile(new URL('web/index.html', root), html, { flag: 'wx' });
console.log('Prepared editable web UI; no engine is connected yet.');
