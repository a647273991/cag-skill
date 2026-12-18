import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

test('preserve the exact UI extracted from the user APK', async () => {
  const root = new URL('../reference/', import.meta.url);
  const provenance = JSON.parse(await readFile(new URL('provenance.json', root), 'utf8'));
  const ui = await readFile(new URL('original-ui.html', root));
  assert.equal(createHash('sha256').update(ui).digest('hex'), provenance.uiSha256);
  assert.equal(provenance.apkSha256, '4b1a1f0b68ae0f3cd22255a11682d4af72512d39f54430cacfcc505c72a517fa');
});

test('working UI retains the original stylesheet and document skeleton', async () => {
  const root = new URL('../', import.meta.url);
  const original = await readFile(new URL('reference/original-ui.html', root), 'utf8');
  const html = await readFile(new URL('web/index.html', root), 'utf8');
  const css = await readFile(new URL('web/theme.css', root), 'utf8');
  assert.equal(css, original.match(/<style>([\s\S]*?)<\/style>/)[1]);
  const oldSkeleton = original.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<script>[\s\S]*?<\/script>/, '');
  const skeleton = html.replace('<link rel="stylesheet" href="theme.css">', '').replace('<script type="module" src="app.js"></script>', '');
  assert.equal(skeleton.trimEnd(), oldSkeleton.trimEnd());
  const script = await readFile(new URL('web/app.js', root), 'utf8');
  assert.doesNotMatch(script, /N\.ask\(|window\.onAI\s*=/);
});
