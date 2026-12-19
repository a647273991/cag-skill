import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:minis_host/minis_host.dart';
import 'package:webview_flutter/webview_flutter.dart';

import '../../runtime/runtime_bridge.dart';
import '../../runtime/runtime_state.dart';
import '../../state/connection_state.dart';
import '../../state/hosts_state.dart';
import '../engine/engine_screen.dart';
import '../providers/providers_page.dart';

// Keep native runtime, client connection and document readiness distinct.
String? minisRuntimeNotice({
  required RuntimePhase phase,
  required bool available,
  required bool loaded,
  required bool connected,
  required bool connectionLoading,
  required bool connectionFailed,
  required bool workbenchReady,
}) {
  if (!available) return '此构建不提供本机引擎。';
  if (!loaded) return '正在读取本机引擎状态，请稍候。';
  return switch (phase) {
    RuntimePhase.notInstalled => '本机引擎尚未安装。请打开本机引擎完成安装。',
    RuntimePhase.installing => '正在安装本机引擎，请等待完成；可打开本机引擎查看进度。',
    RuntimePhase.installed => '本机引擎已停止。请打开本机引擎，手动点击“启动”。',
    RuntimePhase.starting => '本机引擎正在启动，请稍候；无需重复启动。',
    RuntimePhase.stopping => '本机引擎正在停止，请等待完成。',
    RuntimePhase.error => '本机引擎发生错误。请打开本机引擎查看原因，再决定是否重试。',
    RuntimePhase.running => connectionFailed
        ? '本机引擎已运行，但连接失败。请打开本机引擎检查；不会自动重发操作。'
        : connectionLoading
            ? '本机引擎已运行，正在建立连接；不会自动重发操作。'
            : !connected
                ? '本机引擎已运行，但连接尚未就绪。请打开本机引擎检查；不会自动重发操作。'
                : !workbenchReady
                    ? '本机引擎已连接，工作台尚未就绪；无需重新启动引擎。'
                    : null,
  };
}

/// The fork's bundled workbench; authentication stays in the native client.
class MinisWorkbenchPage extends ConsumerStatefulWidget {
  const MinisWorkbenchPage({super.key});

  @override
  ConsumerState<MinisWorkbenchPage> createState() => _MinisWorkbenchPageState();
}

class _MinisWorkbenchPageState extends ConsumerState<MinisWorkbenchPage> {
  static const _asset = 'assets/minis/index.html';
  static const _trustedUrl =
      'file:///android_asset/flutter_assets/assets/minis/index.html';
  static const _background = Color(0xFF10151F);

  WebViewController? _controller;
  MinisHost? _host;
  HostConnection? _connection;
  ProviderSubscription<AsyncValue<HostConnection?>>? _connectionSubscription;
  Timer? _loadTimer;
  Future<void> _delivery = Future<void>.value();
  int _generation = 0;
  int _viewGeneration = 0;
  bool _documentTrusted = false;
  bool _ready = false;
  bool _loading = true;
  bool _backBusy = false;
  bool _configuring = false;
  String? _error;

  bool get _supported =>
      !kIsWeb && defaultTargetPlatform == TargetPlatform.android;

  @override
  void initState() {
    super.initState();
    if (!_supported) return;
    _open();
    // Deliberately never use activeConnectionProvider: the fork's local
    // runtime and credential store are independent of another installed app.
    _connectionSubscription = ref.listenManual(
      localConnectionProvider,
      (_, next) {
        final connection = next.asData?.value;
        if (identical(connection?.client, _connection?.client)) return;
        _connection = connection;
        _replaceHost();
        if (mounted) setState(() {});
      },
      fireImmediately: true,
    );
  }

  void _retireHost() {
    _generation++;
    final host = _host;
    _host = null;
    // The provider owns the borrowed client. Dispose only our subscriptions.
    if (host != null) unawaited(host.dispose());
  }

  void _replaceHost() {
    _retireHost();
    final controller = _controller;
    final connection = _connection;
    if (_documentTrusted && _error == null && controller != null) {
      _emit(controller, _generation, {'v': 1, 'event': 'host',
        'value': {'connected': connection != null, 'generation': _generation}});
    }
    if (!_documentTrusted || _error != null ||
        controller == null || connection == null) {
      return;
    }
    final generation = _generation;
    _host = MinisHost(connection.client, (frame) {
      _emit(controller, generation, frame);
    });
  }

  void _open() {
    _loadTimer?.cancel();
    _documentTrusted = false;
    _retireHost();
    _ready = false;
    _loading = true;
    _error = null;
    _viewGeneration++;
    final controller = _controller = WebViewController();
    _startLoadTimer(controller);
    unawaited(_setUp(controller));
  }

  void _startLoadTimer(WebViewController controller) {
    _loadTimer?.cancel();
    _loadTimer = Timer(const Duration(seconds: 20), () {
      if (!_ready) _fail(controller, '工作台初始化超时，请重新打开。未自动重发任何操作。');
    });
  }

  Future<void> _setUp(WebViewController controller) async {
    try {
      await controller.setBackgroundColor(_background);
      await controller.setJavaScriptMode(JavaScriptMode.unrestricted);
      await controller.setNavigationDelegate(NavigationDelegate(
        onNavigationRequest: (request) =>
            request.isMainFrame && request.url == _trustedUrl
                ? NavigationDecision.navigate
                : NavigationDecision.prevent,
        onPageStarted: (url) {
          if (!mounted || !identical(controller, _controller)) return;
          if (url != _trustedUrl) {
            _fail(controller, '已阻止不受信任的页面，请重新打开工作台。');
            return;
          }
          _documentTrusted = true;
          _ready = false;
          _startLoadTimer(controller);
          _replaceHost();
          setState(() => _loading = true);
        },
        onPageFinished: (url) {
          if (!mounted || !identical(controller, _controller) ||
              url != _trustedUrl || _error != null) {
            return;
          }
          setState(() => _loading = false);
        },
        onWebResourceError: (error) {
          if (error.isForMainFrame ?? true) {
            _fail(controller, '工作台页面加载失败，请重新打开。');
          }
        },
      ));
      // Install before loading: the IIFE calls host.status during startup,
      // before onPageFinished, with minisHostReceive already registered.
      await controller.addJavaScriptChannel('MinisHost',
          onMessageReceived: (message) {
        unawaited(_receive(controller, message.message));
      });
      if (!mounted || !identical(controller, _controller)) return;
      await controller.loadFlutterAsset(_asset);
    } on Object {
      _fail(controller, '无法打开工作台，请重新打开。');
    }
  }

  void _fail(WebViewController controller, String message) {
    if (!mounted || !identical(controller, _controller)) return;
    _loadTimer?.cancel();
    _documentTrusted = false;
    _retireHost();
    setState(() {
      _loading = false;
      _error = message;
    });
  }

  bool _current(WebViewController controller, int generation) =>
      mounted && identical(controller, _controller) &&
      generation == _generation && _documentTrusted && _error == null &&
      (ModalRoute.of(context)?.isCurrent ?? true);

  Future<bool> _trusted(WebViewController controller, int generation) async {
    if (!_current(controller, generation)) return false;
    try {
      final url = await controller.currentUrl()
          .timeout(const Duration(seconds: 2));
      return _current(controller, generation) && url == _trustedUrl;
    } on Object {
      return false;
    }
  }

  void _emit(WebViewController controller, int generation,
      Map<String, Object?> frame) {
    // Preserve transcript event ordering across asynchronous URL checks.
    _delivery = _delivery.then((_) async {
      if (!await _trusted(controller, generation)) return;
      try {
        // Pass a JSON object, never a quoted nested JSON string or credentials.
        await controller.runJavaScript(
          'if (typeof window.minisHostReceive === "function") '
          'window.minisHostReceive(${jsonEncode(frame)});',
        ).timeout(const Duration(seconds: 2));
      } on Object {
        if (_current(controller, generation)) {
          _fail(controller, '工作台通信失败，请重新打开并核对会话。不会自动重发操作。');
        }
      }
    });
  }

  Map<String, Object?> _reply(String id, Object? value) =>
      {'v': 1, 'id': id, 'ok': true, 'value': value};

  Map<String, Object?> _reject(Object? id, String code, String message) => {
    'v': 1, 'id': id is String ? id : null, 'ok': false,
    'error': {'code': code, 'message': message, 'outcome': 'rejected'},
  };

  Future<void> _receive(WebViewController controller, String message) async {
    final generation = _generation;
    if (!await _trusted(controller, generation)) return;
    Object? decoded;
    try {
      decoded = jsonDecode(message);
    } on FormatException {
      _emit(controller, generation,
          _reject(null, 'invalid_request', '请求不是有效 JSON。'));
      return;
    }
    if (decoded is! Map<String, Object?>) return;
    final request = decoded;
    final id = request['id'];
    if (request['v'] != 1 || id is! String || id.isEmpty ||
        request['method'] is! String ||
        request['params'] is! Map<String, Object?>) {
      _emit(controller, generation,
          _reject(id, 'invalid_request', '需要 v1 请求信封。'));
      return;
    }
    // A connection or document replacement during currentUrl() retires this
    // call before any native navigation or host operation can be started.
    if (!_current(controller, generation)) return;
    switch (request['method']) {
      case 'host.status':
        _loadTimer?.cancel();
        setState(() {
          _ready = true;
          _loading = false;
        });
        _emit(controller, generation,
            _reply(id, {'connected': _host != null}));
      case 'host.configure':
        if (!ref.read(activeHostProvider).isLocal) {
          _emit(controller, generation, _reject(id, 'local_host_required',
              '当前选中远程主机，请先在原生界面切回本机；不会修改远程配置。'));
          return;
        }
        if (_configuring) {
          _emit(controller, generation,
              _reject(id, 'configuration_open', '模型渠道设置已经打开。'));
          return;
        }
        _configuring = true;
        _emit(controller, generation, _reply(id, {'opened': true}));
        await _delivery;
        try {
          await _openNative(const ProvidersPage());
        } finally {
          _configuring = false;
        }
      default:
        final host = _host;
        if (host == null) {
          _emit(controller, generation, _reject(id, 'engine_disconnected',
              '本机引擎未连接，请打开“本机引擎”检查并启动，再手动核对会话。'));
          return;
        }
        await host.handle(request);
    }
  }

  Future<void> _back() async {
    if (_backBusy) return;
    _backBusy = true;
    final controller = _controller;
    final generation = _generation;
    try {
      if (controller != null && await _trusted(controller, generation)) {
        try {
          final handled = await controller.runJavaScriptReturningResult(
              'window.backPlus ? window.backPlus() : false')
              .timeout(const Duration(seconds: 2));
          if (!mounted || !identical(controller, _controller) ||
              generation != _generation) {
            return;
          }
          if (handled == true || handled == 'true') return;
        } on Object {
          // A failed back query is not replayed; native back remains available.
        }
      }
      if (!mounted || !(ModalRoute.of(context)?.isCurrent ?? true)) return;
      if (Navigator.of(context).canPop()) {
        Navigator.of(context).pop();
      } else {
        await SystemNavigator.pop();
      }
    } finally {
      _backBusy = false;
    }
  }

  Future<void> _openNative(Widget page) async {
    final controller = _controller;
    final viewGeneration = _viewGeneration;
    if (controller != null) {
      _emit(controller, _generation, {'v': 1, 'event': 'host',
        'value': {'connected': false, 'generation': _generation}});
      await _delivery;
    }
    if (!mounted) return;
    try {
      await Navigator.of(context).push<void>(MaterialPageRoute<void>(
          builder: (_) => page));
    } finally {
      if (mounted && controller != null && identical(controller, _controller) &&
          viewGeneration == _viewGeneration && _documentTrusted && _error == null) {
        _emit(controller, _generation, {'v': 1, 'event': 'host',
          'value': {'connected': _host != null, 'generation': _generation}});
        _host?.refreshViews();
      }
    }
  }

  void _openEngine() {
    unawaited(_openNative(const EngineScreen()));
  }

  @override
  void dispose() {
    _loadTimer?.cancel();
    _connectionSubscription?.close();
    _documentTrusted = false;
    _retireHost();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final runtime = ref.watch(localRuntimeProvider);
    final connection = ref.watch(localConnectionProvider);
    final activeLocal = ref.watch(activeHostProvider.select((host) => host.isLocal));
    final controller = _controller;
    final notice = minisRuntimeNotice(
      phase: runtime.status.phase,
      available: runtime.available,
      loaded: runtime.loaded,
      connected: _connection != null,
      connectionLoading: connection.isLoading,
      connectionFailed: connection.hasError,
      workbenchReady: _host != null && _ready,
    );
    return PopScope(
      canPop: false,
      onPopInvokedWithResult: (didPop, _) {
        if (!didPop) unawaited(_back());
      },
      child: Scaffold(
        backgroundColor: _background,
        body: SafeArea(
          child: !_supported
              ? const Center(child: Text('工作台当前仅支持 Android。'))
              : Column(children: [
                  if (notice != null)
                    MaterialBanner(
                      content: Text(notice),
                      actions: [TextButton(
                          onPressed: _openEngine, child: const Text('打开本机引擎'))],
                    ),
                  if (!activeLocal)
                    const Padding(
                      padding: EdgeInsets.all(8),
                      child: Text('当前原生主机为远程：工作台仍只连接本机，模型渠道设置暂不可用。'),
                    ),
                  if (_loading) const LinearProgressIndicator(),
                  Expanded(child: _error != null
                      ? Center(child: Padding(
                          padding: const EdgeInsets.all(24),
                          child: Column(mainAxisSize: MainAxisSize.min, children: [
                            Text(_error!, textAlign: TextAlign.center),
                            const SizedBox(height: 16),
                            FilledButton(
                              onPressed: () => setState(_open),
                              child: const Text('重新打开工作台'),
                            ),
                            TextButton(onPressed: _openEngine,
                                child: const Text('检查本机引擎')),
                          ]),
                        ))
                      : controller == null ? const SizedBox.shrink()
                      : WebViewWidget(key: ValueKey(_viewGeneration),
                          controller: controller)),
                ]),
        ),
      ),
    );
  }
}
