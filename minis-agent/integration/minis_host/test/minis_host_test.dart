import 'dart:async';

import 'package:dsh_client/dsh_client.dart';
import 'package:minis_host/minis_host.dart';
import 'package:test/test.dart';

class FakeClient extends DshClient {
  FakeClient() : super.withCarrier(_UnusedCarrier());
  var events = StreamController<DshEvent>();
  int watchCount = 0;
  final calls = <String>[];
  String? createdId;
  String? promptId;
  bool failPrompt = false;
  bool closed = false;
  HistoryPage historyPage = HistoryPage(const [], false);
  int historyCount = 0;
  ApprovalRequest? approval;
  List<QuestionAnswer>? answers;
  Completer<ModelSelectionResult>? selectionReply;

  @override
  Future<ModelSelectionResult> setModelResult(String sessionId, {
    required String provider, required String model, String? reasoningEffort,
  }) async {
    calls.add('model.set');
    if (selectionReply != null) return selectionReply!.future;
    return ModelSelectionResult(selected: ModelSelection(provider: provider,
      model: model, reasoningEffort: reasoningEffort));
  }

  @override
  Stream<DshEvent> watch(String sessionId, {WatchOptions options = const WatchOptions()}) {
    expect(options.includeSyncEvents, isTrue);
    watchCount++;
    return events.stream;
  }

  @override
  Future<SessionCreated> createSession({String? cwd, String? workspaceId,
      String? agentPreset, String? sessionId}) async {
    calls.add('create');
    createdId = sessionId;
    return SessionCreated(sessionId!, null);
  }

  @override
  Future<String> prompt(String sessionId, String text, {
    List<PromptImage> images = const [], List<String> fileReceiptIds = const [],
    String? requestId, PromptMode mode = PromptMode.queue, String? timeZone,
  }) async {
    calls.add('prompt');
    promptId = requestId;
    if (failPrompt) throw StateError('secret-token-do-not-leak');
    return requestId!;
  }

  @override
  Future<void> respondApproval(ApprovalRequest request, ApprovalDecision decision) async {
    calls.add('approval');
    approval = request;
  }

  @override
  Future<void> answerQuestion(UserQuestionRequest request, List<QuestionAnswer> answers) async {
    calls.add('question');
    this.answers = answers;
  }

  @override
  Future<HistoryPage> history(String sessionId, {required int throughSeq,
      int? beforeSeq, int? maxMessages, TurnWindow? turnWindow}) async {
    historyCount++;
    return historyPage;
  }

  @override
  Future<void> close() async { closed = true; }
}

class _UnusedCarrier extends DshCarrier {
  @override
  String get kind => 'unused';
  @override
  DshTracer? get tracer => null;
  @override
  Future<RpcResult> call(String endpoint, Map<String, Object?> args, {Duration? timeout}) =>
      throw UnsupportedError('No network in tests');
  @override
  Future<DshMuxLink> openLink(MuxOptions options) => throw UnsupportedError('No network in tests');
  @override
  Future<void> close() async {}
}

void main() {
  late FakeClient client;
  late MinisHost host;
  late List<Map<String, Object?>> output;
  Future<void> call(String method, [Map<String, Object?> params = const {}]) =>
      host.handle({'v': 1, 'id': 'call', 'method': method, 'params': params});
  Future<void> flush() => Future<void>.delayed(Duration.zero);
  Future<SessionFollowEpoch> ready({bool hasMore = false,
      SessionProjections projections = SessionProjections.empty,
      List<SessionLogEvent> events = const []}) async {
    await call('session.watch', {'sessionId': 's'});
    final epoch = SessionFollowEpoch();
    client.events.add(SessionSyncEvent(epoch));
    client.events.add(SessionSnapshotEvent(
      sessionId: 's', header: SessionHeader(id: 's', version: 4,
        createdAt: DateTime.fromMillisecondsSinceEpoch(0), isSeeded: false),
      cursor: projections.asOfSeq, events: events, hasMore: hasMore,
      projections: projections, assistantRevision: 0, followEpoch: epoch,
    ));
    await flush();
    return epoch;
  }

  setUp(() { client = FakeClient(); output = []; host = MinisHost(client, output.add); });
  tearDown(() async {
    await host.dispose();
    // A single-subscription controller's close waits until someone consumes done.
    final unused = client.watchCount == 0 ? client.events.stream.listen((_) {}) : null;
    await client.events.close();
    await unused?.cancel();
  });

  test('create requires and preserves explicit UUID', () async {
    await call('session.create');
    expect(client.calls, isEmpty);
    expect((output.last['error'] as Map)['outcome'], 'rejected');
    const id = '12345678-1234-4234-8234-123456789abc';
    await call('session.create', {'sessionId': id});
    expect(client.createdId, id);
    expect(output.last['ok'], isTrue);
  });

  test('model comes from the snapshot projection and live selection, not the catalog default', () async {
    const old = {'provider': 'deepseek-official', 'model': 'deepseek-chat'};
    const next = {'provider': 'AMD', 'model': 'chat-model'};
    await ready(hasMore: true, projections: const SessionProjections(10, {
      'modelSelection': {'next': old},
    }), events: [SessionLogEvent.fromJson({
      'seq': 2, 'time': 0, 'type': 'model/selection', 'data': next,
    })]);
    expect((output.last['value'] as Map)['selected'], old);
    client.events.add(SessionLogEvent.fromJson({
      'seq': 11, 'time': 0, 'type': 'model/selection', 'data': next,
    }));
    await flush();
    expect((output.last['value'] as Map)['selected'], next);
    host.refreshViews();
    expect((output.last['value'] as Map)['selected'], next);
    expect(client.calls, isEmpty);
    await ready();
    expect((output.last['value'] as Map)['selected'], isNull);
  });

  test('snapshot without projection uses latest selection and explicit set refreshes DTO', () async {
    await ready(events: [for (var seq = 0; seq < 2; seq++)
      SessionLogEvent.fromJson({'seq': seq, 'time': 0,
        'type': 'model/selection', 'data': {'provider': 'old', 'model': 'm$seq'}})]);
    expect(((output.last['value'] as Map)['selected'] as Map)['model'], 'm1');
    await call('model.set', {'sessionId': 's', 'provider': 'AMD', 'model': 'chat'});
    final view = output.where((frame) => frame['event'] == 'session').last['value'] as Map;
    expect(view['selected'], {'provider': 'AMD', 'model': 'chat'});
    expect(client.calls, ['model.set']);
  });

  test('missing-key live error is a safe hint, never a switch or resend', () async {
    await ready();
    client.events.add(const SessionErrorEvent('other', 'no API key'));
    await flush();
    expect((output.last['value'] as Map)['credentialMissing'], isFalse);
    client.events.add(const SessionErrorEvent('s', 'no API key: secret-token-do-not-leak'));
    await flush();
    expect((output.last['value'] as Map)['credentialMissing'], isTrue);
    expect(output.last.toString(), isNot(contains('secret-token')));
    expect(client.calls, isEmpty);
  });

  test('late selection receipt cannot overwrite a newer live selection', () async {
    await ready();
    client.selectionReply = Completer<ModelSelectionResult>();
    final pending = call('model.set', {'sessionId': 's', 'provider': 'AMD', 'model': 'chat'});
    client.events.add(SessionLogEvent.fromJson({
      'seq': 1, 'time': 0, 'type': 'model/selection',
      'data': {'provider': 'AMD', 'model': 'newer-chat'},
    }));
    await flush();
    client.selectionReply!.complete(const ModelSelectionResult(
      selected: ModelSelection(provider: 'AMD', model: 'chat')));
    await pending;
    final view = output.where((frame) => frame['event'] == 'session').last['value'] as Map;
    expect(view['selected'], {'provider': 'AMD', 'model': 'newer-chat'});
    expect(client.calls, ['model.set']);
  });

  test('durable missing credential code survives an old-session snapshot', () async {
    await ready(events: [SessionLogEvent.fromJson({
      'seq': 4, 'time': 0, 'type': 'turn/end', 'data': {
        'turn': 1, 'reason': {'kind': 'error', 'error': {
          'code': 'MISSING_CREDENTIAL', 'message': '需要配置凭据',
        }},
      },
    })]);
    final view = output.last['value'] as Map;
    expect((view['items'] as List).single['credentialMissing'], isTrue);
    expect(client.calls, isEmpty);
  });

  test('unwatched and unsynchronized actions are rejected without execution', () async {
    await call('session.prompt', {'sessionId': 's', 'text': 'hello', 'requestId': 'r'});
    expect(client.calls, isEmpty);
    final epoch = await ready();
    epoch.retire();
    await call('session.cancel', {'sessionId': 's'});
    expect((output.last['error'] as Map)['code'], 'not_ready');
    expect(client.calls, isEmpty);
  });

  test('prompt keeps requestId; unknown execution does not retry or leak', () async {
    await ready();
    client.failPrompt = true;
    await call('session.prompt', {'sessionId': 's', 'text': 'hello', 'requestId': 'r'});
    expect(client.promptId, 'r');
    expect(client.calls, ['prompt']);
    expect((output.last['error'] as Map)['outcome'], 'unknown');
    expect(output.last.toString(), isNot(contains('secret-token')));
  });

  test('approval uses pending identity and refuses other sessions', () async {
    await ready();
    final before = output.length;
    client.events.add(const ApprovalRequestedEvent(ApprovalRequest(
      eventId: 'foreign', sessionId: 'other', toolName: 'bash')));
    await flush();
    expect(output.length, before);
    const request = ApprovalRequest(eventId: 'approval', sessionId: 's', toolName: 'bash');
    client.events.add(const ApprovalRequestedEvent(request));
    await flush();
    await call('approval.respond', {'sessionId': 'other', 'eventId': 'approval', 'decision': 'approve-once'});
    expect(client.approval, isNull);
    await call('approval.respond', {'sessionId': 's', 'eventId': 'approval', 'decision': 'approve-once'});
    expect(identical(client.approval, request), isTrue);
    client.events.add(const HostRequestCancelledEvent('approval'));
    await flush();
    await call('approval.respond', {'sessionId': 's', 'eventId': 'approval', 'decision': 'deny'});
    expect((output.last['error'] as Map)['code'], 'not_pending');
  });

  test('questions map exact labels and reject unknown labels', () async {
    await ready();
    client.events.add(const UserQuestionRequestedEvent(UserQuestionRequest(
      eventId: 'q', sessionId: 's', questions: [UserQuestion(
        id: 'choice', question: 'Choose', options: [QuestionOption('A', null)],
      )],
    )));
    await flush();
    await call('question.respond', {'sessionId': 's', 'eventId': 'q',
      'answers': [{'id': 'choice', 'selected': ['bad']}]});
    expect(client.answers, isNull);
    await call('question.respond', {'sessionId': 's', 'eventId': 'q',
      'answers': [{'id': 'choice', 'selected': ['A']}]});
    expect(client.answers!.single.toJson(), {'id': 'choice', 'selected': ['A']});
  });

  test('DTO carries prompt echo; unwatch stops events; dispose borrows client', () async {
    await ready();
    client.events.add(SessionLogEvent.fromJson({'seq': 0, 'time': 0,
      'type': 'user/message', 'data': {'id': 'm', 'role': 'user',
        'content': [{'type': 'text', 'text': 'hello'}],
        'source': {'kind': 'user', 'rpcId': 'request-1'}}}));
    await flush();
    final view = output.last['value'] as Map;
    expect((view['items'] as List).single['requestId'], 'request-1');
    expect(view['ready'], isTrue);
    await call('session.unwatch', {'sessionId': 's'});
    final count = output.length;
    client.events.add(const SessionStatusEvent('s', true));
    await flush();
    expect(output.length, count);
    await host.dispose();
    expect(client.closed, isFalse);
  });

  test('manual watch reopens a stream that has definitively ended', () async {
    await ready();
    await client.events.close();
    await flush();
    expect((output.last['value'] as Map)['ready'], isFalse);
    client.events = StreamController<DshEvent>();
    await ready();
    expect(client.watchCount, 2);
    expect((output.last['value'] as Map)['ready'], isTrue);
  });

  test('history uses the existing read-only API and prepends durable records', () async {
    await ready(hasMore: true);
    SessionLogEvent message(int seq, String text) => SessionLogEvent.fromJson({
      'seq': seq, 'time': seq, 'type': 'user/message', 'data': {
        'id': 'm$seq', 'role': 'user', 'content': [{'type': 'text', 'text': text}],
        'source': {'kind': 'user', 'rpcId': 'r$seq'},
      },
    });
    client.events.add(message(100, 'newer'));
    await flush();
    client.historyPage = HistoryPage([message(1, 'older')], false);
    await call('session.history', {'sessionId': 's'});
    expect(client.historyCount, 1);
    final view = output.where((frame) => frame['event'] == 'session').last['value'] as Map;
    expect((view['items'] as List).map((item) => item['text']), ['older', 'newer']);
    expect(view['hasMoreHistory'], isFalse);
  });
}
