import 'dart:async';

import 'package:dsh_client/dsh_client.dart';

class _Rejected implements Exception {
  const _Rejected(this.code, this.message);
  final String code;
  final String message;
}

class _Watch {
  final transcript = ChatTranscript();
  ModelSelection? selected;
  bool credentialMissing = false;
  StreamSubscription<DshEvent>? subscription;
  SessionFollowEpoch? epoch;
  bool ready = false;
  bool ended = false;
  bool get current => !ended && ready && (epoch?.isCurrent ?? false);
}

/// Owns subscriptions, not the authenticated client supplied by Flutter.
class MinisHost {
  MinisHost(this.client, this.emit);

  final DshClient client;
  final void Function(Map<String, Object?>) emit;
  final Map<String, _Watch> _watches = {};
  bool _disposed = false;
  static final _uuid = RegExp(
    r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
  );

  Future<void> handle(Map<String, Object?> request) async {
    final id = request['id'];
    try {
      if (_disposed) throw const _Rejected('disposed', 'Bridge is closed.');
      if (request['v'] != 1 || id is! String || id.isEmpty ||
          request['method'] is! String || request['params'] is! Map<String, Object?>) {
        throw const _Rejected('invalid_request', 'Expected a v1 call envelope.');
      }
      final value = await _call(request['method']! as String,
          request['params']! as Map<String, Object?>);
      if (!_disposed) emit({'v': 1, 'id': id, 'ok': true, 'value': value});
    } on _Rejected catch (e) {
      if (!_disposed) emit({'v': 1, 'id': id is String ? id : null, 'ok': false,
        'error': {'code': e.code, 'message': e.message, 'outcome': 'rejected'}});
    } on Object {
      // A lost response is not evidence that a mutating operation did not run.
      if (!_disposed) emit({'v': 1, 'id': id is String ? id : null, 'ok': false,
        'error': {'code': 'execution_unknown',
          'message': 'Operation outcome could not be confirmed.', 'outcome': 'unknown'}});
    }
  }

  String _string(Map<String, Object?> p, String key) {
    final value = p[key];
    if (value is! String || value.trim().isEmpty) {
      throw _Rejected('invalid_params', 'Expected non-empty $key.');
    }
    return value;
  }

  String? _optional(Map<String, Object?> p, String key) {
    if (!p.containsKey(key)) return null;
    return _string(p, key);
  }

  _Watch _watched(String sessionId, {bool ready = false}) {
    final watch = _watches[sessionId];
    if (watch == null) throw const _Rejected('not_watched', 'Watch this session first.');
    if (ready && !watch.current) {
      throw const _Rejected('not_ready', 'Wait for a current session snapshot.');
    }
    return watch;
  }

  Future<Object?> _call(String method, Map<String, Object?> p) async {
    switch (method) {
      case 'session.create':
        final sid = _string(p, 'sessionId');
        if (!_uuid.hasMatch(sid)) {
          throw const _Rejected('invalid_params', 'sessionId must be an explicit UUID.');
        }
        final created = await client.createSession(sessionId: sid,
          cwd: _optional(p, 'cwd'), workspaceId: _optional(p, 'workspaceId'));
        return {'sessionId': created.sessionId};
      case 'session.watch':
        final sid = _string(p, 'sessionId');
        final previous = _watches[sid];
        if (previous?.ended == true) {
          _watches.remove(sid);
          await previous?.subscription?.cancel();
        }
        if (!_watches.containsKey(sid)) {
          final watch = _Watch();
          _watches[sid] = watch;
          watch.subscription = client.watch(sid,
            options: const WatchOptions(includeSyncEvents: true),
          ).listen((event) {
            if (_disposed || !identical(_watches[sid], watch)) return;
            final eventSession = switch (event) {
              SessionSnapshotEvent() => event.sessionId,
              ApprovalRequestedEvent() => event.request.sessionId,
              UserQuestionRequestedEvent() => event.request.sessionId,
              SessionStatusEvent() => event.sessionId,
              SessionErrorEvent() => event.sessionId,
              SessionRemovedEvent() => event.sessionId,
              _ => null,
            };
            if (eventSession != null && eventSession != sid) return;
            if (event is SessionSyncEvent) {
              watch.epoch = event.epoch;
              watch.ready = false;
            } else if (event is SessionSnapshotEvent) {
              watch.epoch = event.followEpoch;
              watch.ended = false;
              watch.ready = true;
              watch.selected = event.projections.nextModel;
              // A bounded history window may omit selection records. The
              // projection covers its cut; only newer records can supersede it.
              for (final record in event.events.whereType<ModelSelectedEvent>()) {
                if (record.selection != null &&
                    (event.projections.nextModel == null || record.seq > event.projections.asOfSeq)) {
                  watch.selected = record.selection;
                }
              }
              watch.credentialMissing = false;
            } else if (event is ModelSelectedEvent && event.selection != null) {
              watch.selected = event.selection;
              watch.credentialMissing = false;
            } else if (event is SessionErrorEvent) {
              watch.credentialMissing = _missingCredential(event.message);
            } else if (event is ConnectionStateEvent &&
                event.state != DshConnectionState.connected) {
              watch.ready = false;
            }
            watch.transcript.apply(event);
            emit(_view(sid, watch));
          }, onError: (Object error, StackTrace stack) {
            if (_disposed || !identical(_watches[sid], watch)) return;
            watch.ready = false;
            watch.ended = true;
            emit(_view(sid, watch));
          }, onDone: () {
            if (_disposed || !identical(_watches[sid], watch)) return;
            watch.ready = false;
            watch.ended = true;
            emit(_view(sid, watch));
           });
        } else {
          emit(_view(sid, _watches[sid]!));
        }
        return {'sessionId': sid};
      case 'session.unwatch':
        final sid = _string(p, 'sessionId');
        final watch = _watches.remove(sid);
        await watch?.subscription?.cancel();
        return null;
      case 'session.history':
        final sid = _string(p, 'sessionId');
        final watch = _watched(sid, ready: true);
        final t = watch.transcript;
        if (!t.hasMoreHistory || t.oldestSeq == null) return {'loaded': 0};
        final epoch = watch.epoch;
        final page = await client.history(sid, throughSeq: t.cursor,
          beforeSeq: t.oldestSeq, maxMessages: 500);
        if (!identical(_watches[sid], watch) || !watch.current || !identical(epoch, watch.epoch)) {
          throw const _Rejected('snapshot_changed', 'Session changed while reading history.');
        }
        t.prependHistory(page);
        emit(_view(sid, watch));
        return {'loaded': page.events.length};
      case 'session.prompt':
        final sid = _string(p, 'sessionId');
        _watched(sid, ready: true);
        final text = _string(p, 'text');
        final requestId = _string(p, 'requestId');
        return {'requestId': await client.prompt(sid, text, requestId: requestId)};
      case 'session.cancel':
        final sid = _string(p, 'sessionId');
        _watched(sid, ready: true);
        await client.cancel(sid);
        return null;
      case 'approval.respond':
        final watch = _watched(_string(p, 'sessionId'), ready: true);
        final request = watch.transcript.pendingApprovals[_string(p, 'eventId')];
        if (request == null) throw const _Rejected('not_pending', 'Approval is no longer pending.');
        final decision = switch (_string(p, 'decision')) {
          'approve-once' => ApprovalDecision.allowOnce,
          'deny' => ApprovalDecision.reject,
          _ => throw const _Rejected('invalid_params', 'Unsupported approval decision.'),
        };
        await client.respondApproval(request, decision);
        return null;
      case 'question.respond':
        final watch = _watched(_string(p, 'sessionId'), ready: true);
        final request = watch.transcript.pendingQuestions[_string(p, 'eventId')];
        if (request == null) throw const _Rejected('not_pending', 'Question is no longer pending.');
        if (p.containsKey('reject') && p['reject'] is! bool) {
          throw const _Rejected('invalid_params', 'reject must be boolean.');
        }
        if (p['reject'] == true) {
          await client.rejectQuestion(request);
        } else {
          final raw = p['answers'];
          if (raw is! List) throw const _Rejected('invalid_params', 'Expected answers.');
          final answers = <QuestionAnswer>[];
          final ids = <String>{};
          for (final value in raw) {
            if (value is! Map<String, Object?>) {
              throw const _Rejected('invalid_params', 'Invalid answer.');
            }
            final id = _string(value, 'id');
            final question = request.questions.where((q) => q.id == id).firstOrNull;
            final selected = value['selected'];
            final custom = value['custom'];
            if (question == null || !ids.add(id) || selected is! List ||
                selected.any((v) => v is! String) ||
                (custom != null && custom is! String)) {
              throw const _Rejected('invalid_params', 'Invalid answer fields.');
            }
            final labels = selected.cast<String>();
            if ((!question.multiSelect && labels.length > 1) ||
                labels.toSet().length != labels.length ||
                labels.any((label) => !question.options.any((o) => o.label == label))) {
              throw const _Rejected('invalid_params', 'Invalid selected options.');
            }
            answers.add(QuestionAnswer(id, selected: labels, custom: custom as String?));
          }
          if (ids.length != request.questions.length) {
            throw const _Rejected('invalid_params', 'Answer each question, including skipped ones.');
          }
          await client.answerQuestion(request, answers);
        }
        return null;
      case 'models.list':
        final catalog = await client.listModels();
        return {'defaultSelection': catalog.defaultSelection?.toJson(),
          'models': [for (final model in catalog.models) {
            'provider': model.provider, 'model': model.id, 'name': model.name,
            'defaultEffort': model.defaultEffort,
            'efforts': [for (final effort in model.efforts)
              {'id': effort.id, 'name': effort.name}],
          }]};
      case 'model.set':
        final sid = _string(p, 'sessionId');
        final watch = _watched(sid, ready: true);
        final epoch = watch.epoch;
        final previousSelection = watch.selected;
        final result = await client.setModelResult(sid,
          provider: _string(p, 'provider'), model: _string(p, 'model'),
          reasoningEffort: _optional(p, 'reasoningEffort'));
        if (identical(_watches[sid], watch) && watch.current) {
          // A newer event or resync is stronger evidence than a late RPC reply.
          if (identical(watch.epoch, epoch) && identical(watch.selected, previousSelection)) {
            watch.selected = result.selected;
            watch.credentialMissing = false;
          }
          emit(_view(sid, watch));
        }
        return {'selected': result.selected.toJson(),
          'defaultSave': result.defaultSave == null ? null :
            {'status': result.defaultSave!.status.name}};
      default:
        throw const _Rejected('method_not_allowed', 'Unsupported bridge method.');
    }
  }

  Map<String, Object?> _view(String sid, _Watch watch) {
    final t = watch.transcript;
    final inbox = t.inbox;
    return {'v': 1, 'event': 'session', 'value': {
      'sessionId': sid, 'running': t.running, 'ready': watch.current,
      'selected': watch.selected?.toJson(),
      'credentialMissing': watch.credentialMissing,
      'hasMoreHistory': t.hasMoreHistory,
      'queuedInputs': inbox.length,
      'queuedRequestIds': [for (final queued in inbox)
        if (queued.requestId != null) queued.requestId],
      'lastCompletedSeq': t.events.whereType<TurnEndedEvent>().lastOrNull?.seq,
      'connectionState': t.connectionState?.name,
      'items': [for (final item in t.items) switch (item) {
        UserChatItem() => {'key': item.key, 'kind': 'user', 'text': item.text,
          'seq': item.seq, 'requestId': item.requestId},
        AssistantChatItem() => {'key': item.key, 'kind': 'assistant', 'text': item.text,
          'seq': item.seq, 'reasoning': item.reasoning, 'streaming': item.streaming},
        ToolChatItem() => {'key': item.key, 'kind': 'tool', 'text': item.resultText,
          'name': item.name, 'arguments': item.arguments, 'status': item.status.name},
        NoticeChatItem() => {'key': item.key, 'kind': 'notice', 'text': item.text,
          'credentialMissing': item.kind == 'error' &&
            (item.failure?.code == 'MISSING_CREDENTIAL' || _missingCredential(item.text))},
      }],
      'pendingApprovals': [for (final r in t.pendingApprovals.values)
        {'eventId': r.eventId, 'toolName': r.toolName, 'reason': r.describe('zh')}],
      'pendingQuestions': [for (final r in t.pendingQuestions.values)
        {'eventId': r.eventId, 'questions': [for (final q in r.questions)
          {'id': q.id, 'question': q.question, 'header': q.header,
            'options': [for (final o in q.options)
              {'label': o.label, 'description': o.description}],
            'multiSelect': q.multiSelect}]}],
    }};
  }

  static bool _missingCredential(String message) =>
      RegExp(r'\bno api key\b|\bmissing api key\b|\bapi key (?:is )?not (?:set|configured)\b',
        caseSensitive: false).hasMatch(message);

  Future<void> dispose() async {
    _disposed = true;
    final watches = _watches.values.toList();
    _watches.clear();
    for (final watch in watches) {
      await watch.subscription?.cancel();
    }
  }

  /// Native settings routes may hide the workbench while the transcript advances.
  void refreshViews() {
    if (_disposed) return;
    for (final entry in _watches.entries) {
      emit(_view(entry.key, entry.value));
    }
  }
}
