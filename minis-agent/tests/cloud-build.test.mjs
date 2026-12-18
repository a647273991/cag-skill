import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { checkoutPlan } from '../scripts/bootstrap-upstream.mjs';
import { flutterDefaults, sdkPackages } from '../scripts/ci-android.mjs';

test('upstream preparation checks out the immutable commit, never a moving main', () => {
  const commit = 'a'.repeat(40);
  const plan = checkoutPlan({ repository: 'https://github.com/ccch1mneyyy/dsh-Go.git', commit }, '/test/upstream');
  assert.deepEqual(plan[1], ['-C', '/test/upstream', 'fetch', '--depth', '1', 'origin', commit]);
  assert.equal(plan[2].at(-1), commit);
  assert.throws(() => checkoutPlan({ repository: 'https://example.com/repo', commit }, '/test'));
});

test('Android packages come from Flutter defaults plus the launcher NDK, without emulator', () => {
  const defaults = flutterDefaults('val compileSdkVersion: Int = 36\nval ndkVersion: String = "28.2.13676358"');
  const packages = sdkPackages(defaults, '29.0.12345678');
  assert.ok(packages.includes('ndk;28.2.13676358'));
  assert.ok(packages.includes('ndk;29.0.12345678'));
  assert.ok(packages.includes('platforms;android-36'));
  assert.ok(packages.every(p => !/emulator|system-images/.test(p)));
  assert.throws(() => flutterDefaults('unknown future format'));
});

test('workflow is manually triggered, read-only and has no signing secret or publishing step', async () => {
  const workflow = await readFile(new URL('../.github/workflows/android-test.yml', import.meta.url), 'utf8');
  const config = parse(workflow);
  assert.deepEqual(config.on, { workflow_dispatch: null });
  assert.deepEqual(config.permissions, { contents: 'read' });
  assert.equal(config.jobs.android['runs-on'], 'ubuntu-24.04');
  assert.ok(config.jobs.android.steps.every(step => !step.uses || /@[a-f0-9]{40}$/.test(step.uses)));
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /contents: read/);
  assert.match(workflow, /persist-credentials: false/);
  assert.doesNotMatch(workflow, /\b(push|pull_request|pull_request_target):|contents: write|secrets\./);
  assert.match(workflow, /构建完整 ARM64 引擎运行时/);
});

test('cloud npm downloads use the public registry and retain integrity pins', async () => {
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path) continue;
    assert.equal(new URL(pkg.resolved).hostname, 'registry.npmjs.org');
    assert.match(pkg.integrity, /^sha512-/);
  }
});
