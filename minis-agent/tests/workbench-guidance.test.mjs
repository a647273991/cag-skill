import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { bundleWeb } from '../scripts/build-web.mjs';

const assets = await bundleWeb();
function openPage(t) {
  const dom = new JSDOM(assets.html, { url: 'https://minis.test/', runScripts: 'outside-only' });
  t.after(() => dom.window.close());
  const win = dom.window;
  win.scrollTo = () => {};
  win.localStorage.setItem('minis.agent.1', JSON.stringify({
    projects: [], agents: [], spaces: [],
    chats: [{ n: 'Source', p: -1, a: -1, i: 'home', msg: [], order: 1 }],
    history: [], opts: { icons: true, summary: true, blur: 15, wall: 0 },
    tiles: [0, 1, 2, 3], wide: [2, 3], log: [],
  }));
  win.eval(assets.script);
  return win;
}

test('handoff form describes observed source text rather than automatic summaries', t => {
  const win = openPage(t);
  win.actOn('chat:0');
  win.actOn('forward');
  const text = win.document.querySelector('#panel').textContent;
  assert.match(text, /已读取的来源原文/);
  assert.match(text, /同一 Agent 与项目/);
  assert.match(text, /不会自动摘要/);
  assert.match(text, /预览关联资料/);
  assert.doesNotMatch(text, /仅带入交接摘要/);
});

test('disconnected composer does not claim to save offline notes', t => {
  const win = openPage(t);
  win.actOn('chat:0');
  const placeholder = win.document.querySelector('footer input').placeholder;
  assert.match(placeholder, /引擎未连接/);
  assert.doesNotMatch(placeholder, /本地笔记/);
});

test('system integration panel does not advertise unimplemented actions', t => {
  const win = openPage(t);
  win.actOn('links');
  const panel = win.document.querySelector('#panel');
  assert.match(panel.textContent, /尚未接入系统日历、系统分享和设备状态读取/);
  assert.equal(panel.querySelector('[data-a="calendar"]'), null);
  assert.doesNotMatch(panel.textContent, /在系统日历中确认保存/);
});

test('calendar shortcut explicitly reports that no event was created', t => {
  const win = openPage(t);
  win.actOn('calendar');
  assert.match(win.document.querySelector('output').textContent, /未创建日程/);
  assert.doesNotMatch(win.document.querySelector('output').textContent, /请使用 APK/);
});

test('device shortcut does not substitute a timestamp for unavailable device data', t => {
  const win = openPage(t);
  assert.match(win.document.querySelector('main').textContent, /设备状态尚未接入/);
  win.actOn('device');
  assert.match(win.document.querySelector('output').textContent, /尚未接入设备状态读取/);
});
