// 极薄的 chrome.debugger 封装：附着/解附、发命令、等事件。

const ATTACH_HINTS = [
  [/another debugger is already attached/i, '这个标签页已经连着一个调试器（多半是 F12 DevTools 开着）。请先关掉 DevTools 再运行。'],
  [/cannot access a chrome|not allowed/i, 'Edge 不允许在内部页面上使用调试器，请切换到普通网页。'],
  [/no tab with given id/i, '标签页已经关闭了。'],
  [/detached/i, '调试器被断开了（页面跳转或被其他工具接管）。'],
];

function friendly(message) {
  for (const [re, hint] of ATTACH_HINTS) if (re.test(message)) return hint;
  return message;
}

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export class CdpSession {
  constructor() {
    this.tabId = null;
    this.attached = false;
    this._handlers = new Map();
    this._globalsBound = false;
    this.onDetach = null;
  }

  _bindGlobals() {
    if (this._globalsBound) return;
    this._globalsBound = true;
    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (source.tabId !== this.tabId) return;
      const set = this._handlers.get(method);
      if (!set) return;
      for (const fn of [...set]) {
        try {
          fn(params);
        } catch (e) {
          console.warn('[cdp] handler error', method, e);
        }
      }
    });
    chrome.debugger.onDetach.addListener((source, reason) => {
      if (source.tabId !== this.tabId) return;
      this.attached = false;
      const meta = { tabId: source.tabId, reason, deliberate: reason === 'target_closed' ? false : this._deliberate };
      this._deliberate = false;
      if (this.onDetach) this.onDetach(meta);
    });
  }

  async attach(tabId) {
    this._bindGlobals();
    if (this.attached && this.tabId === tabId) return;
    if (this.attached) await this.detach();
    this.tabId = tabId;
    await withTimeout(
      new Promise((resolve, reject) => {
        chrome.debugger.attach({ tabId }, '1.3', () => {
          const err = chrome.runtime.lastError;
          if (err) reject(new Error(friendly(err.message || 'attach failed')));
          else resolve();
        });
      }),
      15000,
      '附着调试器超时（标签页可能正在关闭或没有响应）',
    );
    this.attached = true;
    await this.send('Page.enable');
    await this.send('Runtime.enable');
    await this.send('Page.setLifecycleEventsEnabled', { enabled: true }).catch(() => {});
  }

  async detach() {
    if (!this.attached || this.tabId == null) return;
    this._deliberate = true;
    const tabId = this.tabId;
    this.attached = false;
    this.tabId = null;
    await withTimeout(
      new Promise((resolve) => {
        chrome.debugger.detach({ tabId }, () => {
          void chrome.runtime.lastError;
          resolve();
        });
      }),
      5000,
      '解附调试器超时',
    ).catch(() => {});
    this._handlers.clear();
  }

  async send(method, params = {}) {
    if (!this.attached || this.tabId == null) throw new Error('调试器没有附着到任何标签页');
    const tabId = this.tabId;
    const raw = new Promise((resolve, reject) => {
      chrome.debugger.sendCommand({ tabId }, method, params, (result) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(friendly(err.message || `${method} failed`)));
        else resolve(result);
      });
    });
    return withTimeout(raw, 30000, `CDP 命令超时：${method}`);
  }

  async evaluate(expression, { awaitPromise = true, returnByValue = true } = {}) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue,
      userGesture: false,
      includeCommandLineAPI: false,
    });
    if (res?.exceptionDetails) {
      const msg = res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面脚本执行出错';
      throw new Error(String(msg).split('\n')[0]);
    }
    return res?.result?.value;
  }

  on(method, fn) {
    let set = this._handlers.get(method);
    if (!set) {
      set = new Set();
      this._handlers.set(method, set);
    }
    set.add(fn);
    return () => set.delete(fn);
  }

  once(method, timeoutMs = 15000) {
    return new Promise((resolve) => {
      let done = false;
      const timer = setTimeout(() => finish(null), timeoutMs);
      const off = this.on(method, (params) => finish(params));
      const finish = (v) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        off();
        resolve(v);
      };
    });
  }
}
