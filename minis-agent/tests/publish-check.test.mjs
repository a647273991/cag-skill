import test from 'node:test';
import assert from 'node:assert/strict';
import { credentialFindings, publishFiles } from '../scripts/check-publish.mjs';

test('source upload list excludes toolchains, caches, historical handoff and current engine files', async () => {
  const files = await publishFiles();
  assert.ok(files.includes('.github/workflows/android-test.yml'));
  assert.ok(files.includes('web/app.js'));
  assert.ok(files.includes('integration/minis_host/lib/minis_host.dart'));
  assert.ok(files.includes('LICENSE'));
  assert.ok(files.includes('UPSTREAM-NOTICE.md'));
  assert.ok(files.every(path => !/(?:^|\/)(?:node_modules|upstream|\.tools|\.dart_tool|build)\//.test(path)));
  assert.ok(!files.includes('reference/requirements-handoff.md'));
  assert.ok(!files.some(path => /\.(?:apk|jks|keystore)$/.test(path)));
});

test('known credential formats are reported by type, not by leaking the value', () => {
  assert.deepEqual(credentialFindings('ghp_' + 'x'.repeat(40)), ['github-token']);
  assert.deepEqual(credentialFindings('sk-' + 'x'.repeat(40)), ['provider-key']);
  assert.deepEqual(credentialFindings('-----BEGIN ' + 'PRIVATE KEY-----'), ['private-key']);
  assert.deepEqual(credentialFindings('regular source code; no credentials'), []);
});
