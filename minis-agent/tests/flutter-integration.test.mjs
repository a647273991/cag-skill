import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const page = await readFile(join(root, 'integration/flutter/minis_workbench_page.dart'), 'utf8');
const dart = process.env.DART_BIN || (existsSync(join(root, '.tools/dart-sdk/bin/dart'))
  ? join(root, '.tools/dart-sdk/bin/dart') : 'dart');

// Execute the actual pure projection and actual upstream enum, not a JS rewrite.
// This does not replace Flutter analysis, widget tests or an Android launch.
test('runtime notice distinguishes every native phase and connection readiness', async t => {
  let bridge;
  try {
    bridge = await readFile(join(root, 'upstream/dsh-go/app/lib/runtime/runtime_bridge.dart'), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return t.skip('Upstream runtime is not bootstrapped');
    throw error;
  }
  const probe = spawnSync(dart, ['--version'], { encoding: 'utf8' });
  if (probe.error?.code === 'ENOENT') return t.skip('Dart SDK is not installed');
  assert.equal(probe.status, 0, probe.stderr || String(probe.error));
  const phases = bridge.match(/enum RuntimePhase \{[\s\S]*?\n\}/)?.[0];
  const projection = page.match(/String\? minisRuntimeNotice\(\{[\s\S]*?\n\}(?=\n)/)?.[0];
  assert.ok(phases, 'upstream runtime enum must remain readable');
  assert.ok(projection, 'use the production projection');
  const dir = await mkdtemp(join(tmpdir(), 'minis-runtime-notice-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const harness = join(dir, 'notice.dart');
  await writeFile(harness, `import 'dart:convert';
${phases}
${projection}
void main() {
  String? notice(RuntimePhase phase, {bool available = true, bool loaded = true,
      bool connected = false, bool loading = false, bool failed = false, bool ready = false}) =>
    minisRuntimeNotice(phase: phase, available: available, loaded: loaded,
      connected: connected, connectionLoading: loading, connectionFailed: failed,
      workbenchReady: ready);
  print(jsonEncode({
    'phases': {for (final phase in RuntimePhase.values) phase.name: notice(phase)},
    'unavailable': notice(RuntimePhase.running, available: false, connected: true, ready: true),
    'unknown': notice(RuntimePhase.notInstalled, loaded: false),
    'connecting': notice(RuntimePhase.running, loading: true),
    'failed': notice(RuntimePhase.running, failed: true),
    'retryingFailure': notice(RuntimePhase.running, failed: true, loading: true),
    'documentPending': notice(RuntimePhase.running, connected: true),
    'ready': notice(RuntimePhase.running, connected: true, ready: true),
    'staleConnection': notice(RuntimePhase.stopping, connected: true, ready: true),
  }));
}
`);
  const result = spawnSync(dart, [harness], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const output = JSON.parse(result.stdout);
  const expected = {
    notInstalled: /尚未安装/, installing: /正在安装/, installed: /已停止.*手动/,
    starting: /正在启动/, running: /已运行.*连接尚未就绪/,
    stopping: /正在停止/, error: /发生错误/,
  };
  assert.deepEqual(Object.keys(output.phases).sort(), Object.keys(expected).sort());
  for (const [phase, pattern] of Object.entries(expected)) assert.match(output.phases[phase], pattern);
  assert.match(output.unavailable, /不提供本机引擎/);
  assert.match(output.unknown, /正在读取/);
  assert.match(output.connecting, /已运行.*正在建立连接/);
  assert.match(output.failed, /已运行.*连接失败/);
  assert.equal(output.retryingFailure, output.failed);
  assert.match(output.documentPending, /已连接.*工作台尚未就绪/);
  assert.equal(output.ready, null);
  assert.match(output.staleConnection, /正在停止/);
});

test('native engine navigation stays explicit and does not mutate runtime policy', () => {
  assert.match(page, /final connection = ref\.watch\(localConnectionProvider\)/);
  assert.match(page, /connectionLoading: connection\.isLoading/);
  assert.match(page, /connectionFailed: connection\.hasError/);
  assert.match(page, /workbenchReady: _host != null && _ready/);
  assert.match(page, /onPressed: _openEngine, child: const Text\('打开本机引擎'\)/);
  assert.match(page, /unawaited\(_openNative\(const EngineScreen\(\)\)\)/);
  assert.doesNotMatch(page, /\.start\(|\.install\(|\.reset\(|setAutoStart|settingsProvider\.notifier/);
});

test('trusted document, local host ownership and lifecycle protections remain', () => {
  assert.match(page, /request\.isMainFrame && request\.url == _trustedUrl/);
  assert.match(page, /return _current\(controller, generation\) && url == _trustedUrl/);
  assert.match(page, /if \(!await _trusted\(controller, generation\)\) return/);
  assert.match(page, /generation == _generation && _documentTrusted && _error == null/);
  assert.match(page, /ModalRoute\.of\(context\)\?\.isCurrent/);
  assert.match(page, /viewGeneration == _viewGeneration && _documentTrusted && _error == null/);
  assert.match(page, /_connectionSubscription\?\.close\(\)/);
  assert.match(page, /host\.dispose\(\)/);
  assert.doesNotMatch(page, /client\.close\(|ref\.(?:watch|read)\(activeConnectionProvider/);
});
