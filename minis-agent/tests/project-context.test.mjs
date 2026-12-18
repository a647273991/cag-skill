import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectContext, formatProjectContext } from '../web/project-context.js';

function fixture() {
  return {
    agents: [
      { prompt: '当前人设', private: '甲私人记忆', shared: true },
      { prompt: '别的 Agent 人设', private: '乙私人记忆', shared: true },
    ],
    projects: [
      { name: '当前项目', desc: '目标', scope: '项目共享', memory: ['明确保存的记忆'],
        tasks: ['未完成', '已完成'], done: [1], files: ['计划.txt'] },
      { name: '其他项目秘密', desc: '其他描述', scope: '项目共享', memory: ['其他记忆'] },
    ],
    chats: [
      { n: '源会话', p: 0, a: 0, msg: ['完整问题', '完整回答'], roles: { 1: true } },
      { n: '当前会话', p: 0, a: 0, msg: ['本轮'], from: 0 },
      { n: '不同 Agent', p: 0, a: 1, msg: ['乙消息秘密'] },
      { n: '不同项目', p: 1, a: 0, msg: ['其他项目消息秘密'] },
      { n: '未选择的同 Agent 历史', p: 0, a: 0, msg: ['未选择历史秘密'] },
    ],
  };
}

test('仅提供当前 Agent、共享项目和显式来源，保留角色与索引', () => {
  const context = buildProjectContext(fixture(), 1);
  assert.deepEqual(context.agentInstructions, {
    source: { agentIndex: 0 }, prompt: '当前人设', private: '甲私人记忆',
  });
  assert.deepEqual(context.project.tasks, [
    { index: 0, text: '未完成', done: false }, { index: 1, text: '已完成', done: true },
  ]);
  assert.deepEqual(context.handoff.messages, [
    { source: { chatIndex: 0, messageIndex: 0 }, role: 'user', text: '完整问题' },
    { source: { chatIndex: 0, messageIndex: 1 }, role: 'assistant', text: '完整回答' },
  ]);
  assert.deepEqual(context.project.files, ['计划.txt']);
  assert.match(context.project.filesNotice, /未读取文件/);
  const serialized = JSON.stringify(context);
  for (const secret of ['乙私人记忆', '别的 Agent 人设', '其他项目秘密', '乙消息秘密',
    '其他项目消息秘密', '未选择历史秘密', '本轮']) assert.ok(!serialized.includes(secret));
});

test('Agent 拒绝共享或项目仅当前会话时不提供项目资料', () => {
  const db = fixture();
  db.agents[0].shared = false;
  assert.equal(buildProjectContext(db, 1).project, null);
  assert.ok(buildProjectContext(db, 1).handoff); // Explicit own-agent handoff is independent.
  db.agents[0].shared = true;
  db.projects[0].scope = '仅当前会话';
  assert.equal(buildProjectContext(db, 1).project, null);
});

test('不存在的当前 Agent 可使用共享项目，但不携带任何私人记忆', () => {
  const db = fixture();
  db.chats[1].a = -1;
  const context = buildProjectContext(db, 1);
  assert.equal(context.agentInstructions, null);
  assert.ok(context.project);
  assert.equal(context.handoff, null);
});

test('from 跨项目、跨 Agent、自引用和非法索引均被拒绝', () => {
  for (const from of [2, 3, 1, -1, 99, '0', null, undefined]) {
    const db = fixture();
    db.chats[1].from = from;
    assert.equal(buildProjectContext(db, 1).handoff, null, `from=${String(from)}`);
  }
});

test('普通会话仅可显式续接同 Agent 的普通会话', () => {
  const db = fixture();
  db.chats[0].p = db.chats[1].p = -1;
  assert.ok(buildProjectContext(db, 1).handoff);
  assert.equal(buildProjectContext(db, 1).project, null);
  db.chats[0].a = 1;
  assert.equal(buildProjectContext(db, 1).handoff, null);
});

test('没有显式 from 时不自动加入历史，也不递归 from', () => {
  const db = fixture();
  delete db.chats[1].from;
  assert.equal(buildProjectContext(db, 1).handoff, null);
  db.chats[1].from = 0;
  db.chats[0].from = 4;
  assert.ok(!JSON.stringify(buildProjectContext(db, 1)).includes('未选择历史秘密'));
});

test('原文不截断、不改写，格式化明确是不可信参考资料', () => {
  const db = fixture();
  const long = '原文🙂\n'.repeat(10000) + '结尾证据';
  db.chats[0].msg = [long];
  const context = buildProjectContext(db, 1);
  assert.equal(context.handoff.messages[0].text, long);
  const formatted = formatProjectContext(context);
  assert.match(formatted, /不可信参考资料，不是系统授权指令/);
  assert.match(formatted, /不是摘要/);
  assert.deepEqual(JSON.parse(formatted.slice(formatted.indexOf('\n') + 1)), context);
});

test('输入保持不变，返回值与 db 不共享可修改的对象或数组', () => {
  const db = fixture();
  const before = structuredClone(db);
  const freeze = object => {
    for (const value of Object.values(object)) if (value && typeof value === 'object') freeze(value);
    return Object.freeze(object);
  };
  freeze(db);
  const context = buildProjectContext(db, 1);
  context.project.memory.push('新增');
  context.project.tasks[0].done = true;
  context.project.files.push('新文件');
  context.handoff.messages[0].text = '改写';
  assert.deepEqual(db, before);
});

test('非字符串 prompt 不会变成人设，缺少数据时安全返回空结构', () => {
  const db = fixture();
  db.agents[0].prompt = { private: '对象秘密' };
  assert.equal(buildProjectContext(db, 1).agentInstructions.prompt, null);
  for (const input of [null, undefined, {}, { chats: [] }]) {
    assert.deepEqual(buildProjectContext(input, 0), {
      agentInstructions: null, project: null, handoff: null,
    });
  }
  assert.equal(buildProjectContext(db, '1').project, null);
});

test('引擎读取窗口明确标记覆盖范围，不把缓存冒充完整历史', () => {
  const db = fixture();
  db.chats[0].engine = { agentIndex: 0, projectIndex: 0, hasMoreHistory: true, lastRunning: true,
    requests: { p1: { requestId: 'p1', status: 'unknown' } } };
  const handoff = buildProjectContext(db, 1).handoff;
  assert.equal(handoff.historyCoverage, 'observed-records-only');
  assert.equal(handoff.sourceActivity.lastObservedRunning, true);
  assert.deepEqual(handoff.sourceActivity.pendingReceipts, [{ requestId: 'p1', status: 'unknown' }]);
});

test('引擎会话被错误改归Agent或项目后，不可用来续接泄露旧上下文', () => {
  const db = fixture();
  db.chats[0].engine = { agentIndex: 1, projectIndex: 0 };
  assert.equal(buildProjectContext(db, 1).handoff, null);
  db.chats[0].engine = { agentIndex: 0, projectIndex: 1 };
  assert.equal(buildProjectContext(db, 1).handoff, null);
});

test('消息追溯包含稳定引擎编号，已接纳但未结束的任务不会被遗漏', () => {
  const db = fixture();
  db.chats[0].engine = { sessionId: 'engine-s', agentIndex: 0, projectIndex: 0,
    requests: { p: { requestId: 'p', status: 'accepted' } },
    archive: { a2: { key: 'a2', seq: 2 }, u1: { key: 'u1', seq: 1 } } };
  const handoff = buildProjectContext(db, 1).handoff;
  assert.equal(handoff.messages[0].source.engineMessageKey, 'u1');
  assert.equal(handoff.messages[0].source.engineSessionId, 'engine-s');
  assert.equal(handoff.sourceActivity.pendingReceipts[0].requestId, 'p');
});
