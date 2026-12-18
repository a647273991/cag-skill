import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../lib/state/update_state.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('development fork exposes no upstream metadata endpoints', () {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    expect(container.read(minisUpdatesEnabledProvider), isFalse);
    final sources = container.read(updateSourcesProvider);
    expect(sources.useGithubApi, isFalse);
    expect(sources.mirrors, isEmpty);
    expect(sources.feed, isNull);
    expect(sources.metadataEndpoints(), isEmpty);
  });

  test('disabled update entry points touch no HTTP, cache or native installer', () async {
    SharedPreferences.setMockInitialValues({'update_auto_check': true});
    final touched = <String>[];
    Never unexpected(String service) {
      touched.add(service);
      throw StateError('Disabled updates must not access $service');
    }

    final container = ProviderContainer(overrides: [
      updateHttpProvider.overrideWith((ref) => unexpected('http')),
      updateInstallerProvider.overrideWith((ref) => unexpected('installer')),
      privilegedInstallerProvider.overrideWith((ref) => unexpected('privileged')),
      updateDirectoryProvider.overrideWith((ref) => unexpected('cache')),
    ]);
    addTearDown(container.dispose);
    final state = container.read(appUpdateProvider);
    final controller = container.read(appUpdateProvider.notifier);
    await controller.ready;
    expect(state.loaded, isTrue);
    expect(state.installable, isFalse);
    expect(state.checkable, isFalse);
    expect(state.autoCheck, isFalse);
    expect(state.latest, isNull);

    controller.selectInstallRoute(state.installRoute);
    expect(await controller.autoCheckIfDue(), isFalse);
    expect(await controller.check(), UpdateCheckPhase.idle);
    await controller.refreshInstallStatus();
    await controller.requestUpdateShizukuPermission();
    await controller.acknowledgeUnknownSelfUpdate();
    await controller.reconcileSelfUpdate();
    await controller.setAutoCheck(true);
    await controller.skipLatest();
    await controller.startDownload();
    await controller.retry();
    expect(await controller.installWithSystem(), isFalse);
    expect(await controller.exportApk(), isNull);
    await controller.install();
    await controller.requestInstallPermission();
    await controller.onAppResumed();
    expect(touched, isEmpty);
    expect(container.read(appUpdateProvider).autoCheck, isFalse);
    // The disabled fork must not rewrite even a previously enabled preference.
    final prefs = await SharedPreferences.getInstance();
    expect(prefs.getBool('update_auto_check'), isTrue);
  });
}
