import test from 'node:test';
import assert from 'node:assert/strict';
import { AgentSessions } from '../web/agent-session.js';
import { HostError } from '../web/host-client.js';

function fixture(override = {}) {
  const calls = [], snapshots = [], db = { chats: [{ n: 'new', a: -1, p: 0, msg: [] }] };
  let listener, seq = 0;
  const emit = value => listener(value);
  const host = {
    onSession(fn) { listener = fn; return () => {}; },
    async call(method, params) {
      calls.push({ method, params });
      if (override[method]) return override[method](params, emit);
      if (method === 'session.create') return { sessionId: params.sessionId };
      if (method === 'session.watch') emit({ sessionId: params.sessionId, ready: true, running: false, items: [] });
      return {};
    },
  };
  const sessions = new AgentSessions({ host, db, persist: () => snapshots.push(structuredClone(db)), uuid: () => `id-${++seq}` });
  return { sessions, db, calls, snapshots, emit };
}

test('creates once, subscribes, and journals the request before sending', async () => {
  const f = fixture();
  await f.sessions.send(0, 'continue', 'project reference');
  assert.deepEqual(f.calls.map(x => x.method), ['session.create', 'session.watch', 'session.prompt']);
  const prompt = f.calls.at(-1).params;
  assert.equal(prompt.requestId, 'id-2');
  assert.equal(f.db.chats[0].engine.requests['id-2'].status, 'accepted');
  assert.ok(f.snapshots.some(x => x.chats[0].engine?.requests['id-2']?.status === 'sending'));
  assert.match(prompt.text, /project reference/);
  assert.equal(f.db.chats[0].sending, undefined);
});

test('lost prompt receipt blocks resubmission until a durable echo confirms admission', async () => {
  const f = fixture({ 'session.prompt': () => { throw new HostError('timeout', 'unknown', 'unknown'); } });
  await assert.rejects(f.sessions.send(0, 'do this'), { outcome: 'unknown' });
  await assert.rejects(f.sessions.send(0, 'do this'), { code: 'unconfirmed-prompt' });
  assert.equal(f.calls.filter(x => x.method === 'session.prompt').length, 1);
  f.emit({ sessionId: 'id-1', ready: true, items: [{ key: 'u1', kind: 'user', text: 'do this', requestId: 'id-2' }] });
  assert.equal(f.db.chats[0].engine.requests['id-2'].status, 'accepted');
});

test('snapshot echo wins over a late transport failure', async () => {
  const f = fixture({ 'session.prompt': (p, emit) => {
    emit({ sessionId: p.sessionId, ready: true, items: [{ key: 'u1', kind: 'user', text: p.text, requestId: p.requestId }] });
    throw new HostError('timeout', 'unknown', 'unknown');
  } });
  await f.sessions.send(0, 'hello');
  assert.equal(f.db.chats[0].engine.requests['id-2'].status, 'accepted');
});

test('unknown creation is not repeated, and read-only reconciliation can recover it', async () => {
  const f = fixture({ 'session.create': () => { throw new HostError('timeout', 'unknown', 'unknown'); } });
  await assert.rejects(f.sessions.send(0, 'hello'));
  await assert.rejects(f.sessions.send(0, 'hello'), { code: 'create-unconfirmed' });
  assert.equal(f.calls.length, 1);
  await f.sessions.watch(0);
  assert.equal(f.db.chats[0].engine.creation, 'confirmed');
});

test('changing project or agent cannot silently inherit the old engine context', async () => {
  const f = fixture();
  await f.sessions.send(0, 'first');
  f.db.chats[0].a = 5;
  await assert.rejects(f.sessions.send(0, 'second'), { code: 'scope-changed' });
  assert.equal(f.calls.filter(x => x.method === 'session.prompt').length, 1);
});

test('a smaller read window never erases previously observed original messages', async () => {
  const f = fixture();
  await f.sessions.ensure(0);
  f.emit({ sessionId: 'id-1', ready: true, items: [{ key: 'u1', seq: 1, kind: 'user', text: 'old original' }, { key: 'a2', seq: 2, kind: 'assistant', text: 'answer' }] });
  f.emit({ sessionId: 'id-1', ready: true, hasMoreHistory: true, items: [{ key: 'u3', seq: 3, kind: 'user', text: 'new original' }] });
  assert.deepEqual(f.db.chats[0].msg, ['old original', 'answer', 'new original']);
  assert.equal(f.db.chats[0].engine.hasMoreHistory, true);
});

test('cancel does not manufacture a stopped state', async () => {
  const f = fixture();
  await f.sessions.ensure(0);
  f.emit({ sessionId: 'id-1', ready: true, running: true, items: [] });
  await f.sessions.cancel(0);
  assert.equal(f.sessions.views.get('id-1').running, true);
});

test('current host model replaces stale local selection; unknown never means default', async () => {
  const f = fixture();
  await f.sessions.ensure(0);
  const old = { provider: 'deepseek-official', model: 'deepseek-chat' };
  f.emit({ sessionId: 'id-1', ready: true, selected: old, items: [] });
  assert.deepEqual(f.db.chats[0].engine.selected, old);
  f.emit({ sessionId: 'id-1', ready: false, selected: null, items: [] });
  assert.deepEqual(f.db.chats[0].engine.selected, old);
  const amd = { provider: 'AMD', model: 'chat' };
  f.emit({ sessionId: 'id-1', ready: true, selected: amd, items: [] });
  assert.deepEqual(f.db.chats[0].engine.selected, amd);
  f.emit({ sessionId: 'id-1', ready: true, selected: null, items: [] });
  assert.equal(f.db.chats[0].engine.selected, null);
  assert.deepEqual(f.calls.map(x => x.method), ['session.create', 'session.watch']);
});

test('admission and a stopped flag are not confused with a completed task', async () => {
  const f = fixture();
  await f.sessions.send(0, 'queued task');
  const receipt = f.db.chats[0].engine.requests['id-2'];
  f.emit({ sessionId: 'id-1', ready: true, running: false, queuedInputs: 1,
    queuedRequestIds: ['id-2'], lastCompletedSeq: 5, items: [] });
  assert.equal(receipt.status, 'accepted');
  assert.notEqual(receipt.settled, true);
  f.emit({ sessionId: 'id-1', ready: true, running: true, queuedInputs: 0,
    lastCompletedSeq: 5, items: [{ key: 'u10', kind: 'user', seq: 10, text: 'queued task', requestId: 'id-2' }] });
  assert.notEqual(receipt.settled, true);
  f.emit({ sessionId: 'id-1', ready: true, running: false, queuedInputs: 0, lastCompletedSeq: 20, items: [] });
  assert.equal(receipt.settled, true);
});

test('an ended but uncommitted streaming draft never contaminates permanent handoff history', async () => {
  const f = fixture();
  await f.sessions.ensure(0);
  f.emit({ sessionId: 'id-1', ready: true, items: [{ key: 'draft-1', kind: 'assistant', seq: null, streaming: false, text: 'abandoned draft' }] });
  assert.deepEqual(f.db.chats[0].msg, []);
  assert.deepEqual(f.db.chats[0].engine.cachedItems, []);
  f.emit({ sessionId: 'id-1', ready: true, items: [] });
  assert.deepEqual(f.db.chats[0].msg, []);
});

test('older history restores chronology and can settle a receipt missing from the tail window', async () => {
  const f = fixture();
  await f.sessions.send(0, 'old original');
  f.emit({ sessionId: 'id-1', ready: true, lastCompletedSeq: 200, hasMoreHistory: true,
    items: [{ key: 'a190', kind: 'assistant', seq: 190, text: 'latest answer' }] });
  const receipt = f.db.chats[0].engine.requests['id-2'];
  assert.notEqual(receipt.settled, true);
  f.emit({ sessionId: 'id-1', ready: true, lastCompletedSeq: 200, hasMoreHistory: false,
    items: [{ key: 'u10', kind: 'user', seq: 10, text: 'reference + old original', requestId: 'id-2' },
      { key: 'a190', kind: 'assistant', seq: 190, text: 'latest answer' }] });
  assert.equal(receipt.settled, true);
  assert.deepEqual(f.db.chats[0].msg, ['old original', 'latest answer']);
});
