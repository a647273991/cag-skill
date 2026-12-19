import { execFileSync, spawnSync } from 'node:child_process';
import { readFile, writeFile, mkdir, copyFile } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const fork = resolve(root, 'upstream/dsh-go');

export function flutterDefaults(source) {
  const compileSdk = source.match(/compileSdkVersion\s*(?::[^=\n]+)?=\s*(\d+)/)?.[1];
  const ndk = source.match(/ndkVersion\s*(?::[^=\n]+)?=\s*["']([\d.]+)["']/)?.[1];
  if (!compileSdk || !ndk) throw new Error('Flutter Android 默认配置已变化，停止猜测 SDK 版本。');
  return { compileSdk, ndk };
}

export function sdkPackages(defaults, tawcNdk) {
  if (!/^\d+\.\d+\.\d+$/.test(tawcNdk)) throw new Error('启动库 NDK 版本无效。');
  return [...new Set(['platform-tools', `platforms;android-${defaults.compileSdk}`,
    `build-tools;${defaults.compileSdk}.0.0`, `ndk;${defaults.ndk}`, `ndk;${tawcNdk}`, 'cmake;3.22.1'])];
}

function run(command, args, { cwd = fork, input, env } = {}) {
  console.log(`执行：${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { cwd, input,
    env: { ...process.env, ...env }, stdio: input === undefined ? 'inherit' : ['pipe', 'inherit', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} 失败，退出码 ${result.status ?? result.signal}；未自动重试。`);
}

async function androidConfig() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  const flutter = process.env.FLUTTER_ROOT;
  if (!sdk || !flutter || !isAbsolute(sdk) || !isAbsolute(flutter) || /[\r\n]/.test(sdk + flutter)) {
    throw new Error('需要云构建步骤提供绝对 ANDROID_HOME 与 FLUTTER_ROOT。');
  }
  const extension = await readFile(resolve(flutter, 'packages/flutter_tools/gradle/src/main/kotlin/FlutterExtension.kt'), 'utf8');
  const defaults = flutterDefaults(extension);
  const tawc = JSON.parse(await readFile(resolve(fork, 'runtime/tawcroot/source.json'), 'utf8'));
  return { sdk, flutter, defaults, tawcNdk: tawc.ndkVersion };
}

export async function ciAndroid(stage) {
  if (process.platform !== 'linux' || process.arch !== 'x64') {
    throw new Error('此流程为 Linux x86_64 云端准备，不在 ARM64 手机上试跑大型 Android 工具链。');
  }
  const config = await androidConfig();
  if (stage === 'sdk') {
    const sdkmanager = resolve(config.sdk, 'cmdline-tools/latest/bin/sdkmanager');
    // Dispatching this workflow accepts the Android SDK licenses on its disposable runner.
    run(sdkmanager, ['--licenses'], { input: 'y\n'.repeat(100) });
    run(sdkmanager, [`--sdk_root=${config.sdk}`, ...sdkPackages(config.defaults, config.tawcNdk)]);
    await writeFile(resolve(fork, 'app/android/local.properties'),
      `sdk.dir=${config.sdk}\nflutter.sdk=${config.flutter}\n`);
    run('flutter', ['config', '--no-analytics', '--android-sdk', config.sdk]);
    run('flutter', ['precache', '--android']);
  } else if (stage === 'fonts') {
    // Upstream test config requires the exact Noto CJK faces.
    run('bash', ['-c',
      'set -euo pipefail\n'
      + 'sudo apt-get update -q\n'
      + 'apt-get download fonts-noto-cjk=1:20230817+repack1-3 fonts-noto-cjk-extra=1:20230817+repack1-3\n'
      + 'for deb in fonts-noto-cjk*.deb; do dpkg-deb -x "$deb" unpacked; done\n'
      + 'mkdir -p "$HOME/test-fonts"\n'
      + 'cp unpacked/usr/share/fonts/opentype/noto/NotoSansCJK-{Regular,Bold,Light}.ttc "$HOME/test-fonts/"\n',
    ], { cwd: resolve(fork, 'runtime') });
  } else if (stage === 'analyze') {
    // Initial npm tests run before upstream checkout; execute the native
    // phase projection again now that the pinned enum and Dart are present.
    run('node', ['--test', 'tests/flutter-integration.test.mjs'], { cwd: root });
    run('flutter', ['pub', 'get'], { cwd: resolve(fork, 'app') });
    // Old home-mode tests target the upstream UI intentionally replaced by this fork.
    run('flutter', ['analyze', '--no-pub', 'lib/ui/minis', 'test/minis_update_policy_test.dart'], { cwd: resolve(fork, 'app') });
    run('flutter', ['test', '--no-pub', '--reporter=github', 'test/minis_update_policy_test.dart'], {
      cwd: resolve(fork, 'app'),
      env: { DSH_TEST_FONT_DIR: resolve(process.env.HOME || '', 'test-fonts') },
    });
    const bridge = resolve(root, 'integration/minis_host');
    run('dart', ['pub', 'get'], { cwd: bridge });
    run('dart', ['analyze'], { cwd: bridge });
    run('dart', ['test'], { cwd: bridge });
  } else if (stage === 'runtime') {
    run('bash', ['runtime/build-runtime.sh', 'arm64-v8a']);
  } else if (stage === 'apk') {
    run('bash', ['tooling/build-apk.sh', '--release', '--no-companion', '--no-star',
      '--build-name', '0.1.0-dev', '-f', 'arm64'], {
      env: { ANDROID_NDK_HOME: resolve(config.sdk, 'ndk', config.tawcNdk) },
    });
  } else if (stage === 'collect') {
    const source = resolve(fork, 'app/build/app/outputs/flutter-apk/app-arm64-release.apk');
    const tools = resolve(config.sdk, 'build-tools', `${config.defaults.compileSdk}.0.0`);
    const badge = execFileSync(resolve(tools, 'aapt2'), ['dump', 'badging', source], { encoding: 'utf8' });
    if (!/^package: name='dev\.minis\.agent'/m.test(badge)) throw new Error('APK 包名不符，不作为独立应用交付。');
    run(resolve(tools, 'apksigner'), ['verify', '--verbose', source]);
    const destination = resolve(root, 'build/android');
    await mkdir(destination, { recursive: true });
    const apk = resolve(destination, 'minis-agent-arm64-test.apk');
    await copyFile(source, apk);
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(apk)) digest.update(chunk);
    const sha256 = digest.digest('hex');
    await writeFile(resolve(destination, 'SHA256SUMS'), `${sha256}  minis-agent-arm64-test.apk\n`);
    const lock = JSON.parse(await readFile(resolve(root, 'upstream.lock.json'), 'utf8'));
    await writeFile(resolve(destination, 'build-info.json'), JSON.stringify({
      applicationId: 'dev.minis.agent', sha256, upstreamCommit: lock.dshGo.commit,
      sourceCommit: process.env.GITHUB_SHA || null, developmentOnly: true,
      warning: '未做真机验收；无固定发布签名，不保证后续云构建可直接覆盖升级。',
    }, null, 2) + '\n');
  } else throw new Error('未知云编译阶段。');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await ciAndroid(process.argv[2]);
