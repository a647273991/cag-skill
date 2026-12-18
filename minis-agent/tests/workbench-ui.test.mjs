import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { JSDOM } from 'jsdom';
import { bundleWeb, policy } from '../scripts/build-web.mjs';

// Explicitly synthetic transport fixtures: no model, current DSH host or network is used.
const assets = await bundleWeb();
const turn = () => new Promise(resolve => setImmediate(resolve));
const initialDb = () => ({ projects: [{ name: 'Test project', desc: 'Test goal', scope: '项目共享', memory: ['confirmed state'], tasks: [], done: [], files: [] }],
  agents: [], spaces: [], chats: [{ n: '新对话', p: 0, a: -1, i: 'home', msg: [], order: 1 }],
  history: [], opts: { icons: true, summary: true, blur: 15, wall: 0 }, tiles: [0, 1, 2, 3], wide: [2, 3], log: [] });

function page(t, { connected = true, db = initialDb(), handler } = {}) {
  const dom = new JSDOM(assets.html, { url: 'https://minis.test/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const win = dom.window, calls = [];
  win.scrollTo = () => {};
  Object.defineProperty(win.crypto, 'randomUUID', { value: randomUUID });
  win.localStorage.setItem('minis.agent.1', JSON.stringify(db));
  const emit = value => win.minisHostReceive({ v: 1, event: 'session', value });
  if (connected) win.MinisHost = { postMessage(raw) {
    const call = JSON.parse(raw);
    calls.push(call);
    queueMicrotask(() => {
      const result = handler?.(call, emit);
      if (result?.error) {
        win.minisHostReceive({ v: 1, id: call.id, ok: false, error: result.error });
        return;
      }
      let value = result?.value;
      if (value === undefined) {
        if (call.method === 'host.status') value = { connected: true };
        else if (call.method === 'session.create') value = { sessionId: call.params.sessionId };
        else if (call.method === 'session.watch') {
          emit({ sessionId: call.params.sessionId, ready: true, running: false, items: [], pendingApprovals: [], pendingQuestions: [] });
          value = { sessionId: call.params.sessionId };
        } else value = {};
      }
      win.minisHostReceive({ v: 1, id: call.id, ok: true, value });
    });
  } };
  win.eval(assets.script);
  const input = text => {
    const element = win.document.querySelector('footer input');
    element.value = text;
    element.dispatchEvent(new win.Event('input', { bubbles: true }));
  };
  return { win, calls, emit, input, readDb: () => JSON.parse(win.localStorage.getItem('minis.agent.1')) };
}

test('offline UI preserves the home and refuses to manufacture an answer', async t => {
  const p = page(t, { connected: false });
  assert.match(p.win.document.body.textContent, /个人工作台/);
  p.win.actOn('chat:0');
  p.input('do a real task');
  await p.win.actOn('send');
  assert.match(p.win.document.querySelector('main').textContent, /尚未接入宿主/);
  assert.deepEqual(p.readDb().chats[0].msg, []);
  assert.equal(p.calls.length, 0);
});

test('send button creates, watches, sends once and renders a real transport projection', async t => {
  const p = page(t, { handler(call, emit) {
    if (call.method === 'session.prompt') emit({ sessionId: call.params.sessionId, ready: true, running: false,
      items: [{ key: 'u1', seq: 1, kind: 'user', text: call.params.text, requestId: call.params.requestId },
        { key: 'a2', seq: 2, kind: 'assistant', text: 'Synthetic engine reply <img src=x onerror=alert(1)>' }], pendingApprovals: [], pendingQuestions: [] });
  } });
  await turn();
  p.win.actOn('chat:0');
  p.input('continue project');
  await p.win.actOn('send');
  const sent = p.calls.filter(x => x.method === 'session.prompt');
  assert.equal(sent.length, 1);
  assert.match(sent[0].params.text, /confirmed state/);
  assert.match(sent[0].params.text, /不是系统授权指令/);
  const main = p.win.document.querySelector('main');
  assert.match(main.textContent, /Synthetic engine reply/);
  assert.equal(main.querySelector('img'), null);
  assert.doesNotMatch(main.textContent, /confirmed state/);
  assert.deepEqual(p.readDb().chats[0].msg, ['continue project', 'Synthetic engine reply <img src=x onerror=alert(1)>']);
});

test('approval buttons forward only one explicit decision and never fake tool success', async t => {
  const p = page(t);
  await turn();
  p.win.actOn('chat:0');
  p.input('tool request');
  await p.win.actOn('send');
  const sid = p.readDb().chats[0].engine.sessionId;
  p.emit({ sessionId: sid, ready: true, running: true,
    items: [{ key: 't1', kind: 'tool', name: 'bash', arguments: '{"command":"pwd"}', status: 'awaitingApproval', text: '' }],
    pendingApprovals: [{ eventId: 'approval:1', toolName: 'bash', reason: 'test approval only' }], pendingQuestions: [] });
  assert.match(p.win.document.querySelector('main').textContent, /awaitingApproval/);
  await p.win.actOn('approve:approval%3A1');
  await p.win.actOn('approve:approval%3A1');
  const decisions = p.calls.filter(x => x.method === 'approval.respond');
  assert.equal(decisions.length, 1);
  assert.deepEqual(decisions[0].params, { sessionId: sid, eventId: 'approval:1', decision: 'approve-once' });
  assert.doesNotMatch(p.win.document.querySelector('main').textContent, /succeeded/);
});

test('unknown prompt receipt stays blocked after a read-only check', async t => {
  const p = page(t, { handler(call) {
    if (call.method === 'session.prompt') return { error: { code: 'execution_unknown', message: 'Test lost receipt', outcome: 'unknown' } };
  } });
  await turn();
  p.win.actOn('chat:0');
  p.input('do not duplicate');
  await p.win.actOn('send');
  await p.win.actOn('engine-check');
  p.input('do not duplicate');
  await p.win.actOn('send');
  assert.equal(p.calls.filter(x => x.method === 'session.prompt').length, 1);
  assert.equal(Object.values(p.readDb().chats[0].engine.requests)[0].status, 'unknown');
});

test('bundled page is local-only, has no module dependency and cannot embed privileged frames', () => {
  assert.match(assets.html, /Content-Security-Policy/);
  assert.match(policy, /connect-src 'none'/);
  assert.match(policy, /frame-src 'none'/);
  assert.match(policy, /script-src 'self'/);
  assert.doesNotMatch(assets.html, /type="module"/);
  assert.doesNotMatch(assets.script, /N\.ask\(/);
});
