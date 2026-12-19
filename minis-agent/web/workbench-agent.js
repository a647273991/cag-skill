import { HostClient, HostError } from './host-client.js';
import { AgentSessions } from './agent-session.js';
import { buildProjectContext, formatProjectContext } from './project-context.js';

export function attachAgentWorkbench(ui) {
  const { db, escape: e, button: b, hint, box, cap, sheet, toast } = ui;
  const host = new HostClient({ transport: globalThis.MinisHost });
  globalThis.minisHostReceive = frame => host.receive(frame);
  let status = { connected: false };
  const errors = new Map();
  const deciding = new Set();
  const repaint = () => { if (!ui.isSheetOpen()) ui.render(); };
  const sessions = new AgentSessions({ host, db, persist: ui.persist, onChange: repaint });
  const current = () => ui.location();
  const chatAt = () => db.chats[current().id];
  const viewAt = () => sessions.views.get(chatAt()?.engine?.sessionId);
  const sessionModelLabel = () => {
    const selected = chatAt()?.engine?.selected;
    if (!selected) return chatAt()?.engine ? '尚未确认，请核对会话' : '创建后由引擎确认';
    return `${selected.provider} · ${selected.model}${viewAt()?.ready ? '' : '（上次确认）'}`;
  };
  const credentialHint = '该错误表示当时所用渠道缺少 API Key。配置其他渠道不会自动切换旧会话；请切换本会话模型，或到模型渠道设置补充对应凭据。不会自动切换或重发。';
  const report = (error, index = current().id) => {
    const message = error instanceof HostError ? error.message : '本机保存或界面处理失败；请先核对，不会自动重发。';
    errors.set(index, message);
    toast(message);
    repaint();
  };
  const run = fn => Promise.resolve().then(fn).catch(error => report(error));
  host.onStatus(next => {
    status = next;
    sessions.views.clear();
    repaint();
    const { page, id } = current();
    if (next.connected && page === 'chat' && db.chats[id]?.engine) run(() => sessions.watch(id));
  });
  const requireHost = () => {
    if (!host.available) throw new HostError('host-unavailable', '当前只是开发界面，独立应用宿主尚未接入；不会生成假回复。');
  };

  async function refreshStatus() {
    requireHost();
    status = await host.call('host.status');
    repaint();
  }

  async function send() {
    const { id } = current(), chat = db.chats[id];
    const input = document.querySelector('footer input');
    const text = input?.value.trim();
    if (!text) return;
    try {
      requireHost();
      if (chat.a >= 0 && db.agents[chat.a]?.model && !chat.engine?.selected) {
        throw new HostError('model-not-selected', '此 Agent 指定了模型，请先在“本会话模型”中选择目录里的实际模型。');
      }
      const context = buildProjectContext(db, id);
      const source = context.handoff?.sourceActivity;
      if (source?.lastObservedRunning || source?.lastObservedQueuedInputs > 0 || source?.pendingReceipts.length) {
        throw new HostError('handoff-unconfirmed', '来源任务尚未确认结束，请先核对原会话，避免重复执行。');
      }
      await sessions.send(id, text, formatProjectContext(context));
      ui.clearDraft(id);
      errors.delete(id);
      if (chat.n === '新对话') chat.n = text.slice(0, 20);
      chat.order = Date.now();
      ui.persist();
    } catch (error) { report(error, id); }
    repaint();
  }

  function conversation() {
    const { id } = current(), c = chatAt(), a = db.agents[c.a], view = viewAt();
    const items = view?.items ?? c.engine?.cachedItems;
    const rows = items ? items.map(item => {
      const text = item.kind === 'user'
        ? c.engine.requests[item.requestId]?.displayText ?? item.text : item.text;
      if (item.kind === 'tool') return box(`<details><summary>${e(item.name)} · ${e(item.status)}</summary>`
        + `<small>调用参数</small><pre class="txt">${e(item.arguments)}</pre><small>宿主结果</small><pre class="txt">${e(text)}</pre></details>`);
      if (item.kind === 'notice') return hint(e(text))
        + (item.credentialMissing || /\bno api key\b|\bmissing api key\b/i.test(text) ? hint(credentialHint) : '');
      return `<p class="txt ${item.kind === 'user' ? 'mine' : ''}">${e(text)}</p>`
        + (item.streaming ? hint('正在生成…') : '');
    }).join('') : c.msg.map((text, i) => `<p class="txt ${c.roles?.[i] ? '' : 'mine'}">${e(text)}</p>`).join('');
    const echoed = new Set((items || []).filter(x => x.kind === 'user').map(x => x.requestId));
    const receipts = Object.values(c.engine?.requests || {}).filter(r => !echoed.has(r.requestId) && r.status !== 'rejected');
    const approvals = (view?.pendingApprovals || []).map(r => box(
      `<b>${e(r.toolName)}</b><p class="txt">${e(r.reason)}</p>`
      + (view.ready && !deciding.has(r.eventId)
        ? cap(b(`approve:${encodeURIComponent(r.eventId)}`, '仅允许这一次', 'ok'), b(`deny:${encodeURIComponent(r.eventId)}`, '拒绝'))
        : hint('等待宿主确认或重新同步；不自动授权。')))).join('');
    const questions = (view?.pendingQuestions || []).map(r =>
      box(hint(e(r.questions.map(q => q.question).join('；')))
        + b(`question:${encodeURIComponent(r.eventId)}`, '回答问题'))).join('');
    return cap(b('switch', e(a?.name || '选择 Agent') + ' ˅'), b('context', '对话管理'))
      + ui.line('engine-model', 'bot', '切换本会话模型', sessionModelLabel())
      + (c.p >= 0 ? ui.line(`project:${c.p}`, 'folder', db.projects[c.p]?.name || '项目') : '')
      + hint(host.available ? '对话与工具结果由 DSH 引擎保存；关联资料会发给你配置的模型。' : '开发界面 · 尚未接入宿主，不可执行 Agent 任务。')
      + (c.from != null ? ui.line(`chat:${c.from}`, 'back', `续接自 ${db.chats[c.from]?.n || '原会话'}`) : '')
      + rows + receipts.map(r => `<p class="txt mine">${e(r.displayText)}</p>` + hint(
        r.status === 'unknown' ? '发送结果待核对，未重发。' : r.status === 'accepted' ? '已进入引擎队列。' : '正在提交…')).join('')
      + approvals + questions
      + (view?.running ? cap(hint('Agent 正在工作'), b('engine-stop', '停止')) : '')
      + (c.engine && !view?.ready ? hint('当前显示本地缓存；请核对会话后再操作。') : '')
      + (c.engine?.hasMoreHistory ? hint('还有更早的引擎历史，当前只是已读取窗口；未删除原始档案。') + b('engine-history', '读取更早原文') : '')
      + (errors.has(id) ? hint(e(errors.get(id))) : '')
      + (view?.credentialMissing ? hint(credentialHint) + b('config', '模型渠道设置') : '')
      + (c.engine ? b('engine-check', '核对会话') : '');
  }

  function context() {
    sheet('对话管理', hint('长期历史由引擎保留。续接只携带允许共享的项目状态和显式来源原文；尚未实现语义检索或自动压缩。')
      + ui.line('forward', 'new', '续接新对话') + ui.line('rename', 'edit', '重命名')
      + ui.line('context-preview', 'note', '查看将发送的关联资料')
      + ui.line('engine-model', 'bot', '本会话模型', sessionModelLabel())
      + ui.line('engine-check', 'search', '核对会话回执') + ui.line('config', 'prefs', '模型渠道设置'));
  }

  async function models() {
    requireHost();
    const catalog = await host.call('models.list');
    const list = catalog.models || [];
    sheet('选择本会话模型', hint('当前会话：' + e(sessionModelLabel()))
      + hint('目录来自当前引擎；配置渠道不会自动切换旧会话。选择后只切换模型，不重发消息；引擎也可能将其保存为新会话默认。此处不读取或填写密钥。')
      + (list.length ? list.map((m, i) => ui.line(`pick-model:${i}`, 'bot', m.name, `${m.provider} · ${m.model}`)).join('') : hint('没有可用模型，请先配置渠道。')));
    modelChoices = list;
  }
  let modelChoices = [];

  function showQuestion(eventId) {
    const request = viewAt()?.pendingQuestions?.find(r => r.eventId === eventId);
    if (!request || !viewAt()?.ready) throw new HostError('not-pending', '问题已撤回或会话未同步，请先核对。');
    const options = request.questions.map((q, i) => `<fieldset><legend>${e(q.question)}</legend>`
      + q.options.map((o, j) => `<label><input type="${q.multiSelect ? 'checkbox' : 'radio'}" name="answer-${i}" value="${j}">${e(o.label)}<small>${e(o.description || '')}</small></label>`).join('')
      + `<label>补充（不要填写密钥、密码或验证码）<textarea name="custom-${i}"></textarea></label></fieldset>`).join('');
    sheet('Agent 向你提问', `<form id="agent-question">${options}<button type="submit" class="ok wide">提交回答</button></form>`
      + b(`reject-question:${encodeURIComponent(eventId)}`, '拒绝回答'));
    document.querySelector('#agent-question').onsubmit = event => {
      event.preventDefault();
      const data = new FormData(event.target);
      const answers = request.questions.map((q, i) => ({ id: q.id,
        selected: data.getAll(`answer-${i}`).map(n => q.options[Number(n)].label), custom: String(data.get(`custom-${i}`) || '') }));
      run(() => decide('question.respond', eventId, { answers }));
    };
  }

  async function decide(method, eventId, extra) {
    if (deciding.has(eventId)) throw new HostError('decision-pending', '此决定已提交，等待宿主核对，不会重复发送。', 'unknown');
    const sessionId = chatAt()?.engine?.sessionId;
    if (!viewAt()?.ready) throw new HostError('not-ready', '会话尚未同步，请先核对。');
    deciding.add(eventId);
    ui.closeSheet();
    repaint();
    try { await host.call(method, { sessionId, eventId, ...extra }); }
    catch (error) {
      if (error.outcome !== 'unknown') deciding.delete(eventId);
      throw error;
    }
    // Pending UI is removed only by host events, not by an optimistic click.
  }

  function handleAction(action, fallback) {
    const colon = action.indexOf(':');
    const k = colon < 0 ? action : action.slice(0, colon), value = action.slice(colon + 1);
    if (k === 'send') return send();
    if (k === 'context') return context();
    if (k === 'use' && chatAt()?.engine && Number(value) !== chatAt().engine.agentIndex) {
      return toast('已有引擎历史的会话不能直接换 Agent；请新建对话，避免混入私人上下文。');
    }
    if (k === 'join' && db.chats[Number(value)]?.engine
        && db.chats[Number(value)].engine.projectIndex !== current().id) {
      return toast('已有引擎历史的会话不能直接移到其他项目；请新建对应项目对话。');
    }
    if (k === 'forward' || k === 'resume') {
      const source = k === 'forward' ? chatAt() : db.chats.filter(c => c.p === Number(value))
        .sort((a, b) => b.order - a.order)[0];
      if (source?.engine?.lastRunning || source?.engine?.lastQueuedInputs > 0 || Object.values(source?.engine?.requests || {})
        .some(r => ['sending', 'unknown'].includes(r.status) || (r.status === 'accepted' && !r.settled))) {
        return toast('来源任务尚未确认结束，请先打开原会话核对，避免新会话重复执行。');
      }
    }
    if (k === 'config') return run(async () => { requireHost(); await host.call('host.configure'); });
    if (k === 'context-preview') return sheet('关联资料预览', `<pre class="txt">${e(formatProjectContext(buildProjectContext(db, current().id)))}</pre>`);
    if (k === 'engine-model') return run(models);
    if (k === 'engine-history') return run(async () => {
      requireHost();
      const index = current().id;
      await sessions.ensure(index);
      await host.call('session.history', { sessionId: db.chats[index].engine.sessionId });
      toast('已合并读取到的更早原文；未调用模型。');
    });
    if (k === 'pick-model') return run(async () => {
      const index = current().id, choice = modelChoices[Number(value)];
      if (!choice) throw new HostError('missing-model', '请重新读取模型目录。');
      ui.closeSheet();
      await sessions.ensure(index);
      const result = await host.call('model.set', { sessionId: db.chats[index].engine.sessionId,
        provider: choice.provider, model: choice.model, ...(choice.defaultEffort ? { reasoningEffort: choice.defaultEffort } : {}) });
      // The host emits the reconciled view; a late receipt must not replace it.
      if (result.defaultSave && result.defaultSave.status !== 'saved') toast('本会话已切换；默认模型未确认保存。');
      repaint();
    });
    if (k === 'engine-check' || k === 'retry') return run(async () => {
      const index = current().id;
      requireHost();
      if (!db.chats[index]?.engine) { await refreshStatus(); return; }
      await sessions.watch(index);
      errors.delete(index);
      toast('已读取宿主状态；未重新发送消息。');
      repaint();
    });
    if (k === 'engine-stop') return run(async () => { await sessions.cancel(current().id); toast('已提交停止请求，等待引擎状态确认。'); });
    if (k === 'approve' || k === 'deny') return run(() => decide('approval.respond', decodeURIComponent(value), { decision: k === 'approve' ? 'approve-once' : 'deny' }));
    if (k === 'question') return run(() => showQuestion(decodeURIComponent(value)));
    if (k === 'reject-question') return run(() => decide('question.respond', decodeURIComponent(value), { reject: true }));
    return fallback(action);
  }

  function openedChat() {
    const { page, id } = current();
    if (page === 'chat' && db.chats[id]?.engine && host.available) run(() => sessions.watch(id));
  }
  if (host.available) run(refreshStatus);
  return { send, conversation, context, handleAction, openedChat,
    modelLabel: () => status.connected ? 'DSH 引擎' : '', sessions, host };
}
