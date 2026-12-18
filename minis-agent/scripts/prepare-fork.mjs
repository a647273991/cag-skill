import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { bundleWeb } from './build-web.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const fork = resolve(root, 'upstream/dsh-go');
const hash = text => createHash('sha256').update(text).digest('hex');
const optionalRead = async path => { try { return await readFile(path, 'utf8'); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } };

export function replaceOnce(text, before, after) {
  if (text.split(before).length !== 2) throw new Error('上游接缝发生变化，停止以免错误覆盖。');
  return text.replace(before, after);
}

export function transformPubspec(source) {
  return replaceOnce(replaceOnce(source,
    '  dsh_client:\n    path: ../packages/dsh_client',
    '  minis_host:\n    path: ../packages/minis_host\n  dsh_client:\n    path: ../packages/dsh_client'),
  '  assets:\n', '  assets:\n    - assets/minis/\n');
}

export function transformGradle(source) {
  let result = replaceOnce(source, '        applicationId = "io.github.ccch1mneyyy.dsh_app"',
    '        applicationId = "dev.minis.agent"');
  // Keep Kotlin namespace and intent action names unchanged; only launcher targets move.
  result = result.replaceAll('targetPackage=\\"io.github.ccch1mneyyy.dsh_app', 'targetPackage=\\"dev.minis.agent');
  result = replaceOnce(result, '            runBuild -> "DSH Run"\n            sideBuild -> "DSH Go 测试"\n            else -> "DSH Go"',
    '            runBuild -> "个人 Agent 预览"\n            sideBuild -> "个人 Agent 测试"\n            else -> "个人 Agent 开发版"');
  return result;
}

export function disableUpstreamUpdates(source) {
  let result = replaceOnce(source,
    'final updateSourcesProvider = Provider<UpdateSources>((ref) => defaultUpdateSources());',
    '// This fork has no independently signed update feed yet.\n'
    + 'final minisUpdatesEnabledProvider = Provider<bool>((ref) => false);\n'
    + 'final updateSourcesProvider = Provider<UpdateSources>((ref) => const UpdateSources(useGithubApi: false, mirrors: []));');
  result = replaceOnce(result,
    '    ref.onDispose(() => _cancel?.cancel());\n    _loading = _load();',
    '    ref.onDispose(() => _cancel?.cancel());\n'
    + '    if (!ref.watch(minisUpdatesEnabledProvider)) {\n'
    + '      _loading = Future<void>.value();\n'
    + '      return AppUpdateState(\n'
    + '        current: AppVersion.tryParse(AppInfo.version) ?? const AppVersion(0, 0, 0),\n'
    + '        loaded: true, installable: false, noticeOnly: false, autoCheck: false,\n'
    + '      );\n'
    + '    }\n'
    + '    _loading = _load();');
  const returns = {
    selectInstallRoute: 'return;', refreshInstallStatus: 'return;',
    requestUpdateShizukuPermission: 'return;', acknowledgeUnknownSelfUpdate: 'return;',
    reconcileSelfUpdate: 'return;', autoCheckIfDue: 'return false;',
    check: 'return UpdateCheckPhase.idle;', setAutoCheck: 'return;', skipLatest: 'return;',
    startDownload: 'return;', retry: 'return;', installWithSystem: 'return false;',
    exportApk: 'return null;', install: 'return;', requestInstallPermission: 'return;',
    onAppResumed: 'return;',
  };
  for (const [method, stop] of Object.entries(returns)) {
    const signature = new RegExp(`^  (?:Future<[^>]+>|void) ${method}\\([\\s\\S]*?\\)(?: async)? \\{\\n`, 'gm');
    const matches = [...result.matchAll(signature)];
    if (matches.length !== 1) throw new Error(`上游更新入口已变化，停止处理：${method}`);
    result = result.replace(signature, match => `${match}    if (!ref.read(minisUpdatesEnabledProvider)) ${stop}\n`);
  }
  return result;
}

const home = `import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../runtime/android_background_turns.dart';
import '../minis/minis_workbench_page.dart';

// The fork has one workbench, not a nested official chat UI.
class ModeHome extends ConsumerWidget {
  const ModeHome({super.key});
  @override
  Widget build(BuildContext context, WidgetRef ref) {
    ref.watch(androidBackgroundTurnsProvider);
    return const MinisWorkbenchPage();
  }
}
`;

export async function prepareFork({ apply = false } = {}) {
  const lock = JSON.parse(await readFile(resolve(root, 'upstream.lock.json'), 'utf8'));
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: fork, encoding: 'utf8' }).trim();
  if (head !== lock.dshGo.commit) throw new Error('上游版本与锁定提交不同，停止接线。');
  const assets = await bundleWeb();
  const files = new Map();
  // Applying an overlay never hydrates missing Git blobs over the network.
  const original = path => execFileSync('git', ['-c', 'protocol.allow=never', 'show', `HEAD:${path}`], { cwd: fork, encoding: 'utf8' });
  files.set('app/pubspec.yaml', transformPubspec(original('app/pubspec.yaml')));
  files.set('app/lib/ui/web/mode_home.dart', home);
  files.set('app/lib/state/update_state.dart', disableUpstreamUpdates(original('app/lib/state/update_state.dart')));
  files.set('docs/architecture.md', replaceOnce(original('docs/architecture.md'),
    '## 0. 一页全景', `## 独立个人 Agent 工作台（改版）

Android 工作主页改为 ModeHome → app/lib/ui/minis/minis_workbench_page.dart → 本地 assets/minis/。
可信主页通过 MinisHost JavaScriptChannel 使用 packages/minis_host 的白名单桥；后者借用本机构建的 DshClient 与 ChatTranscript。
凭据仍由原生渠道页与本机引擎持有，不注入 HTML。此入口不用于远程主机，不新增任意 RPC 或 Shell 桥。
网页资产与桥包由外层 minis-agent 工程的 scripts/prepare-fork.mjs 生成；只修改外层源文件，再重新应用。
更新控制器默认关闭，更新源为空；检查、下载、安装和权限入口均受开关限制。未来启用更新前必须配置本应用的签名及发布通道。
本分支为开发集成，Android/Flutter 构建与真机验证必须单独执行；上游品牌与非目标模块尚需发布审查。

## 0. 一页全景`));
  files.set('app/android/app/build.gradle.kts', transformGradle(original('app/android/app/build.gradle.kts')));
  files.set('app/android/app/src/main/res/xml/shortcuts.xml',
    original('app/android/app/src/main/res/xml/shortcuts.xml').replaceAll('android:targetPackage="io.github.ccch1mneyyy.dsh_app"', 'android:targetPackage="dev.minis.agent"'));
  files.set('app/lib/ui/minis/minis_workbench_page.dart', await readFile(resolve(root, 'integration/flutter/minis_workbench_page.dart'), 'utf8'));
  files.set('app/test/minis_update_policy_test.dart', await readFile(resolve(root, 'integration/flutter/minis_update_policy_test.dart'), 'utf8'));
  files.set('packages/minis_host/lib/minis_host.dart', await readFile(resolve(root, 'integration/minis_host/lib/minis_host.dart'), 'utf8'));
  files.set('packages/minis_host/pubspec.yaml', replaceOnce(await readFile(resolve(root, 'integration/minis_host/pubspec.yaml'), 'utf8'),
    'path: ../../upstream/dsh-go/packages/dsh_client', 'path: ../dsh_client'));
  files.set('app/assets/minis/index.html', assets.html);
  files.set('app/assets/minis/app.js', assets.script);
  files.set('app/assets/minis/theme.css', assets.css);
  const statePath = resolve(root, 'build/fork-applied.json');
  const previous = JSON.parse(await optionalRead(statePath) || '{}');
  for (const [path, desired] of files) {
    const current = await optionalRead(resolve(fork, path));
    if (current === null || current === desired || hash(current) === previous[path]) continue;
    let base;
    try { base = original(path); } catch { throw new Error(`目标已存在且非本次工具创建：${path}`); }
    if (current !== base) throw new Error(`目标存在未接管的改动，停止覆盖：${path}`);
  }
  if (apply) {
    // Preflight every target before starting writes; never touch a running profile.
    for (const [path, text] of files) {
      const destination = resolve(fork, path);
      await mkdir(dirname(destination), { recursive: true });
      await writeFile(destination, text);
    }
    await mkdir(dirname(statePath), { recursive: true });
    await writeFile(statePath, JSON.stringify(Object.fromEntries([...files].map(([path, text]) => [path, hash(text)])), null, 2) + '\n');
  }
  return { applied: apply, commit: head, applicationId: 'dev.minis.agent', files: [...files.keys()] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(JSON.stringify(await prepareFork({ apply: process.argv.includes('--apply') }), null, 2));
}
