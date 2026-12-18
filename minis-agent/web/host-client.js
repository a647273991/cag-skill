const methods = new Set([
  'host.status', 'host.configure', 'session.create', 'session.watch', 'session.unwatch',
  'session.prompt', 'session.cancel', 'session.history', 'approval.respond', 'question.respond',
  'models.list', 'model.set',
]);
const mutations = new Set([
  'session.create', 'session.prompt', 'session.cancel', 'approval.respond',
  'question.respond', 'model.set',
]);

export class HostError extends Error {
  constructor(code, message, outcome = 'rejected') {
    super(message);
    this.name = 'HostError';
    this.code = code;
    this.outcome = outcome;
  }
}

export function newId() {
  return globalThis.crypto.randomUUID();
}

/** The page never receives a token, cookie, provider key or arbitrary RPC capability. */
export class HostClient {
  constructor({ transport, uuid = newId, timeoutMs = 30000 } = {}) {
    this.transport = transport;
    this.uuid = uuid;
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.listeners = new Set();
    this.statusListeners = new Set();
  }

  get available() { return typeof this.transport?.postMessage === 'function'; }

  onSession(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onStatus(listener) {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  call(method, params = {}) {
    if (!methods.has(method)) return Promise.reject(new HostError('method-not-allowed', '未开放此操作。'));
    if (!this.available) return Promise.reject(new HostError('host-unavailable', '当前只是界面，尚未连接独立应用宿主。'));
    const id = this.uuid();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new HostError('timeout', mutations.has(method)
          ? '回执超时，结果待核对；不会自动重试。'
          : '读取超时，请稍后手动刷新。', mutations.has(method) ? 'unknown' : 'rejected'));
      }, this.timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.transport.postMessage(JSON.stringify({ v: 1, id, method, params }));
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new HostError('transport-failed', '通信失败，未取得宿主回执。', mutations.has(method) ? 'unknown' : 'rejected'));
      }
    });
  }

  receive(frame) {
    if (typeof frame === 'string') {
      try { frame = JSON.parse(frame); } catch { return; }
    }
    if (frame?.v !== 1) return;
    if (frame.event === 'host') {
      if (typeof frame.value?.connected !== 'boolean') return;
      for (const listener of this.statusListeners) listener(frame.value);
      return;
    }
    if (frame.event === 'session') {
      if (typeof frame.value?.sessionId !== 'string' || !Array.isArray(frame.value.items)) return;
      for (const listener of this.listeners) listener(frame.value);
      return;
    }
    const request = this.pending.get(frame.id);
    if (!request || typeof frame.ok !== 'boolean') return;
    clearTimeout(request.timer);
    this.pending.delete(frame.id);
    if (frame.ok) request.resolve(frame.value);
    else request.reject(new HostError(frame.error?.code || 'host-error',
      frame.error?.message || '宿主拒绝了请求。', frame.error?.outcome === 'unknown' ? 'unknown' : 'rejected'));
  }

  dispose() {
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(new HostError('page-closed', '页面已关闭，未完成请求的结果待核对。', 'unknown'));
    }
    this.pending.clear();
    this.listeners.clear();
    this.statusListeners.clear();
  }
}
