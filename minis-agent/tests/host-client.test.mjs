import test from 'node:test';
import assert from 'node:assert/strict';
import { HostClient, HostError } from '../web/host-client.js';

test('transport carries an allowlisted call, not arbitrary RPC or secrets', async () => {
  const sent = [];
  const host = new HostClient({ transport: { postMessage: x => sent.push(JSON.parse(x)) }, uuid: () => 'r1' });
  const pending = host.call('session.prompt', { sessionId: 's1', text: 'hello', requestId: 'p1' });
  assert.deepEqual(sent[0], { v: 1, id: 'r1', method: 'session.prompt', params: { sessionId: 's1', text: 'hello', requestId: 'p1' } });
  host.receive({ v: 1, id: 'wrong', ok: true, value: 'ignored' });
  host.receive({ v: 1, id: 'r1', ok: true, value: { requestId: 'p1' } });
  assert.deepEqual(await pending, { requestId: 'p1' });
  await assert.rejects(host.call('rpc', { endpoint: 'settings/mutate' }), { code: 'method-not-allowed' });
  assert.equal(sent.length, 1);
});

test('a timed-out mutation is unknown and never retried', async () => {
  const sent = [];
  const host = new HostClient({ transport: { postMessage: x => sent.push(x) }, uuid: () => 'r2', timeoutMs: 5 });
  await assert.rejects(host.call('session.prompt', {}), { code: 'timeout', outcome: 'unknown' });
  assert.equal(sent.length, 1);
  host.receive({ v: 1, id: 'r2', ok: true, value: 'late' });
  assert.equal(host.pending.size, 0);
});

test('unavailable bridge refuses instead of manufacturing an AI response', async () => {
  const host = new HostClient();
  await assert.rejects(host.call('session.create'), { code: 'host-unavailable', outcome: 'rejected' });
});

test('malformed frames are ignored and host rejections are preserved', async () => {
  const host = new HostClient({ transport: { postMessage() {} }, uuid: () => 'r3' });
  const events = [];
  host.onSession(x => events.push(x));
  host.receive('not json');
  host.receive({ v: 2, event: 'session', value: { sessionId: 's', items: [] } });
  host.receive({ v: 1, event: 'session', value: { sessionId: 's', items: [] } });
  assert.equal(events.length, 1);
  const pending = host.call('approval.respond', {});
  host.receive({ v: 1, id: 'r3', ok: false, error: { code: 'stale-approval', message: '请求已撤回。', outcome: 'rejected' } });
  await assert.rejects(pending, error => error instanceof HostError && error.code === 'stale-approval' && error.outcome === 'rejected');
});
