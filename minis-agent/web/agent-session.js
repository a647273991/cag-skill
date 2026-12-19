import { HostError, newId } from './host-client.js';

/** Local records are receipts/projections; tool success comes only from DSH events. */
export class AgentSessions {
  constructor({ host, db, persist, onChange = () => {}, uuid = newId, readyTimeoutMs = 20000 }) {
    Object.assign(this, { host, db, persist, onChange, uuid, readyTimeoutMs });
    this.views = new Map();
    this.waiters = new Map();
    this.sending = new Set();
    this.unsubscribe = host.onSession(view => this.receive(view));
  }

  receive(view) {
    const chat = this.db.chats.find(c => c.engine?.sessionId === view.sessionId);
    if (!chat) return;
    this.views.set(view.sessionId, view);
    // A durable request echo is stronger evidence than a missing HTTP reply.
    for (const item of view.items) {
      if (item.kind !== 'user' || !item.requestId) continue;
      const receipt = chat.engine.requests[item.requestId];
      if (receipt) {
        receipt.status = 'accepted';
        if (Number.isInteger(item.seq)) receipt.messageSeq = item.seq;
      }
    }
    for (const requestId of view.queuedRequestIds || []) {
      const receipt = chat.engine.requests[requestId];
      if (receipt) receipt.status = 'accepted';
    }
    for (const receipt of Object.values(chat.engine.requests)) {
      if (Number.isInteger(receipt.messageSeq) && Number.isInteger(view.lastCompletedSeq)
          && view.lastCompletedSeq > receipt.messageSeq) receipt.settled = true;
    }
    if (view.ready) {
      chat.engine.creation = 'confirmed';
      // Only a current host snapshot is authoritative, including an unknown model.
      chat.engine.selected = view.selected ?? null;
      for (const resolve of this.waiters.get(view.sessionId) || []) resolve(view);
      this.waiters.delete(view.sessionId);
      // This is the current render window, not the complete permanent archive.
      chat.engine.cachedItems = view.items.filter(x => ['tool', 'notice'].includes(x.kind)
        || (!x.streaming && Number.isInteger(x.seq)));
      chat.engine.hasMoreHistory = view.hasMoreHistory === true;
      chat.engine.cachedAt = new Date().toISOString();
      chat.engine.lastRunning = view.running ?? null;
      chat.engine.lastQueuedInputs = view.queuedInputs ?? null;
      const archive = chat.engine.archive;
      for (const item of view.items) {
        if (['user', 'assistant'].includes(item.kind) && Number.isInteger(item.seq)) archive[item.key] = item;
      }
      const messages = Object.values(archive).sort((a, b) => (a.seq ?? -1) - (b.seq ?? -1));
      chat.msg = messages.map(x =>
        x.kind === 'user' ? chat.engine.requests[x.requestId]?.displayText ?? x.text : x.text);
      chat.roles = Object.fromEntries(messages.map((x, i) => [i, x.kind === 'assistant']));
    }
    this.persist();
    this.onChange(view);
  }

  ready(sessionId) {
    const view = this.views.get(sessionId);
    if (view?.ready) return Promise.resolve(view);
    return new Promise((resolve, reject) => {
      const done = value => { clearTimeout(timer); resolve(value); };
      const waiting = this.waiters.get(sessionId) || new Set();
      const timer = setTimeout(() => {
        waiting.delete(done);
        if (!waiting.size) this.waiters.delete(sessionId);
        reject(new HostError('snapshot-timeout', '尚未读到会话快照，请手动核对；未发送消息。'));
      }, this.readyTimeoutMs);
      waiting.add(done);
      this.waiters.set(sessionId, waiting);
    });
  }

  async watch(index) {
    const engine = this.db.chats[index]?.engine;
    if (!engine) return null;
    // Never reuse a pre-disconnect ready flag as evidence of fresh control state.
    this.views.delete(engine.sessionId);
    await this.host.call('session.watch', { sessionId: engine.sessionId });
    return this.ready(engine.sessionId);
  }

  async ensure(index) {
    const chat = this.db.chats[index];
    if (!chat) throw new HostError('missing-chat', '会话不存在。');
    if (chat.engine && (chat.engine.agentIndex !== chat.a || chat.engine.projectIndex !== chat.p)) {
      throw new HostError('scope-changed', '该会话已有引擎历史。切换 Agent 或项目后请新建对话，避免旧上下文泄露。');
    }
    if (!chat.engine) {
      chat.engine = { sessionId: this.uuid(), agentIndex: chat.a, projectIndex: chat.p,
        creation: 'pending', requests: {}, cachedItems: [], archive: Object.fromEntries(chat.msg.map((text, i) =>
          [`local-${i}`, { key: `local-${i}`, kind: chat.roles?.[i] ? 'assistant' : 'user', text }])) };
      this.persist();
      try {
        const result = await this.host.call('session.create', { sessionId: chat.engine.sessionId });
        if (result?.sessionId !== chat.engine.sessionId) throw new HostError('session-mismatch', '宿主返回的会话标识不一致。', 'unknown');
        chat.engine.creation = 'confirmed';
        this.persist();
      } catch (error) {
        chat.engine.creation = error.outcome === 'unknown' ? 'unknown' : 'rejected';
        this.persist();
        throw error;
      }
    } else if (chat.engine.creation !== 'confirmed') {
      throw new HostError('create-unconfirmed', '会话创建未确认，请先点“核对会话”；不会另建一个重复会话。', 'unknown');
    }
    return this.views.get(chat.engine.sessionId)?.ready
      ? this.views.get(chat.engine.sessionId) : this.watch(index);
  }

  async send(index, displayText, contextText = '') {
    const chat = this.db.chats[index];
    if (!displayText.trim()) throw new HostError('empty-prompt', '消息不能为空。');
    // Install the local journal before any asynchronous work, including creation.
    if (this.sending.has(index) || Object.values(chat.engine?.requests || {}).some(r => ['sending', 'unknown'].includes(r.status))) {
      throw new HostError('unconfirmed-prompt', '上次发送尚待确认，请先核对会话，不会重复发送。', 'unknown');
    }
    this.sending.add(index);
    try {
      await this.ensure(index);
      const requestId = this.uuid();
      const receipt = { requestId, displayText, status: 'sending', createdAt: new Date().toISOString() };
      chat.engine.requests[requestId] = receipt;
      this.persist();
      try {
        await this.host.call('session.prompt', {
          sessionId: chat.engine.sessionId, requestId,
          text: contextText ? `${contextText}\n\n用户本次消息：\n${displayText}` : displayText,
        });
        receipt.status = 'accepted';
      } catch (error) {
        // An echo may already have proved admission while the reply was lost.
        if (receipt.status !== 'accepted') receipt.status = error.outcome === 'unknown' ? 'unknown' : 'rejected';
        if (receipt.status !== 'accepted') throw error;
      } finally { this.persist(); }
    } finally {
      this.sending.delete(index);
      this.persist();
      this.onChange();
    }
  }

  async cancel(index) {
    const sessionId = this.db.chats[index]?.engine?.sessionId;
    if (!sessionId) throw new HostError('missing-session', '尚未建立引擎会话。');
    await this.host.call('session.cancel', { sessionId });
    // Do not mark the turn stopped until the engine's state confirms it.
  }

  dispose() { this.unsubscribe(); }
}
