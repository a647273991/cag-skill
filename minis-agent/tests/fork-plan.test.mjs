import test from 'node:test';
import assert from 'node:assert/strict';
import { transformPubspec, transformGradle, replaceOnce, disableUpstreamUpdates } from '../scripts/prepare-fork.mjs';

test('fork asset and package changes preserve the upstream dependency path', () => {
  const output = transformPubspec('dependencies:\n  dsh_client:\n    path: ../packages/dsh_client\nflutter:\n  assets:\n    - old/\n');
  assert.match(output, /minis_host:\n    path: ..\/packages\/minis_host/);
  assert.match(output, /dsh_client:\n    path: ..\/packages\/dsh_client/);
  assert.match(output, /assets:\n    - assets\/minis\//);
});

test('fork application ID changes without changing Kotlin namespace', () => {
  const output = transformGradle('    namespace = "io.github.ccch1mneyyy.dsh_app"\n        applicationId = "io.github.ccch1mneyyy.dsh_app"\n'
    + 'val main = "android:targetPackage=\\"io.github.ccch1mneyyy.dsh_app\\""\n'
    + '            runBuild -> "DSH Run"\n            sideBuild -> "DSH Go 测试"\n            else -> "DSH Go"');
  assert.match(output, /applicationId = "dev.minis.agent"/);
  assert.match(output, /namespace = "io.github.ccch1mneyyy.dsh_app"/);
  assert.match(output, /targetPackage=\\"dev.minis.agent/);
  assert.doesNotMatch(output, /else -> "DSH Go"/);
});

test('changed or ambiguous upstream seams are not silently rewritten', () => {
  assert.throws(() => replaceOnce('none', 'old', 'new'));
  assert.throws(() => replaceOnce('oldold', 'old', 'new'));
});

function updaterFixture() {
  const methods = [
    ['void', 'selectInstallRoute', 'UpdateInstallRoute route', ''],
    ['Future<void>', 'refreshInstallStatus', '', ' async'],
    ['Future<void>', 'requestUpdateShizukuPermission', '', ' async'],
    ['Future<void>', 'acknowledgeUnknownSelfUpdate', '', ' async'],
    ['Future<void>', 'reconcileSelfUpdate', '', ' async'],
    ['Future<bool>', 'autoCheckIfDue', '', ' async'],
    ['Future<UpdateCheckPhase>', 'check', '', ' async'],
    ['Future<void>', 'setAutoCheck', 'bool value', ' async'],
    ['Future<void>', 'skipLatest', '', ' async'],
    ['Future<void>', 'startDownload', '', ' async'],
    ['Future<void>', 'retry', '{int? port}', ' async'],
    ['Future<bool>', 'installWithSystem', '', ' async'],
    ['Future<String?>', 'exportApk', '', ' async'],
    ['Future<void>', 'install', '{UpdateInstallRoute route = UpdateInstallRoute.system, int? port}', ' async'],
    ['Future<void>', 'requestInstallPermission', '', ' async'],
    ['Future<void>', 'onAppResumed', '{Duration confirmGrace = const Duration(seconds: 3)}', ' async'],
  ];
  return 'final updateSourcesProvider = Provider<UpdateSources>((ref) => defaultUpdateSources());\n'
    + 'class Controller {\n  AppUpdateState build() {\n    ref.onDispose(() => _cancel?.cancel());\n    _loading = _load();\n  }\n'
    + methods.map(([type, name, args, async]) => `  ${type} ${name}(${args})${async} {\n    originalBody();\n  }\n`).join('') + '}';
}

test('fork disables initialization and every mutating update entry, not just the feed', () => {
  const output = disableUpstreamUpdates(updaterFixture());
  assert.match(output, /Provider<bool>\(\(ref\) => false\)/);
  assert.match(output, /useGithubApi: false, mirrors: \[\]/);
  assert.match(output, /if \(!ref.watch\(minisUpdatesEnabledProvider\)\) \{[\s\S]*?_loading = Future<void>\.value\(\);/);
  assert.equal(output.match(/if \(!ref.read\(minisUpdatesEnabledProvider\)\)/g).length, 16);
  assert.match(output, /Future<bool> installWithSystem\(\) async \{\n    if \(!ref.read\(minisUpdatesEnabledProvider\)\) return false;/);
  assert.match(output, /Future<String\?> exportApk\(\) async \{\n    if \(!ref.read\(minisUpdatesEnabledProvider\)\) return null;/);
  assert.equal(output.match(/originalBody\(\)/g).length, 16);
});

test('missing or ambiguous updater seams are rejected rather than partially disabled', () => {
  assert.throws(() => disableUpstreamUpdates(updaterFixture().replace('startDownload()', 'otherDownload()')));
  assert.throws(() => disableUpstreamUpdates(updaterFixture() + '\n  Future<void> startDownload() async {\n  }'));
});
