// MCP 桥接：让外部 agent（opencode / DSH / Claude Code）通过 MCP 工具驱动这个浏览器。
// 这里跑在 service worker 里，负责「执行一条命令」；网络长轮询在 offscreen 文档里。

import { CdpSession } from './cdp.js';
import { createPage } from './page.js';
import { captureViewport, cropImage } from './capture.js';
import { executeTool } from './tools.js';
import { getSettings } from './settings.js';

const TOOL_MAP = {
  browser_observe: 'observe',
  browser_read_text: 'read_text',
  browser_click: 'click',
  browser_type: 'type',
  browser_press: 'press',
  browser_scroll: 'scroll',
  browser_navigate: 'navigate',
  browser_history: 'history',
  browser_select_option: 'select_option',
  browser_open_tab: 'open_tab',
  browser_switch_tab: 'switch_tab',
  browser_close_tab: 'close_tab',
  browser_wait: 'wait',
};

const RESTRICTED = /^(chrome|edge|about|devtools|view-source|chrome-extension|edge-extension|extension):/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Bridge {
  constructor() {
    this.cdp = new CdpSession();
    this.page = createPage(this.cdp);
    this.state = { refs: new Map(), info: null, shotScale: 1, currentTabId: null };
    this.queue = Promise.resolve();
    this.lastActivity = 0;
    this.lastError = '';
  }

  isAttached() {
    return this.cdp.attached;
  }

  async currentTab() {
    if (this.state.currentTabId == null) return null;
    try {
      return await chrome.tabs.get(this.state.currentTabId);
    } catch {
      return null;
    }
  }

  async status() {
    const tab = await this.currentTab();
    const lines = [];
    if (this.cdp.attached && tab) {
      lines.push(`已接管标签页 #${tab.id}：「${tab.title || '(无标题)'}」 ${tab.url || ''}`);
      lines.push('外部 agent 可以直接开始操作；先 browser_observe 看页面。');
    } else {
      lines.push('还没接管标签页。第一条操作命令会自动接管当前活动的普通网页。');
    }
    lines.push('注意：接管期间 Edge 顶部会有「正在调试此浏览器」提示条；这条通道和侧边栏的内置助手不能同时占用同一个标签页。');
    return { ok: true, text: lines.join('\n') };
  }

  async attachActiveTab() {
    if (this.cdp.attached) return this.cdp.tabId;

    const usable = (tabs) => tabs.find((t) => t.id != null && !RESTRICTED.test(t.url || ''));
    let tab = usable(await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []));
    if (!tab) tab = usable(await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []));
    if (!tab) tab = usable(await chrome.tabs.query({}).catch(() => []));
    if (!tab?.id) throw new Error('找不到可操作的普通网页，请先在 Edge 里打开一个页面');

    await this.cdp.attach(tab.id);
    this.state.currentTabId = tab.id;
    this.state.refs = new Map();
    this.state.info = null;
    return tab.id;
  }

  async detach() {
    await this.cdp.detach().catch(() => {});
    this.state.currentTabId = null;
    this.state.refs = new Map();
    this.state.info = null;
  }

  /** 串行执行：外部 agent 一次只会发一条，但网络重试可能撞车。 */
  exec(name, args = {}) {
    const run = async () => {
      const started = Date.now();
      try {
        const result = await this.run(name, args);
        this.lastActivity = Date.now();
        return result;
      } catch (e) {
        this.lastError = String(e?.message || e);
        return { ok: false, text: `桥接执行失败：${this.lastError}` };
      } finally {
        this.lastActivity = Date.now();
        void started;
      }
    };
    this.queue = this.queue.then(run, run);
    return this.queue;
  }

  async run(name, args) {
    if (name === 'browser_status') return this.status();

    const settings = await getSettings();
    await this.attachActiveTab();

    if (name === 'browser_zoom') {
      return this.zoom(args);
    }

    const tool = TOOL_MAP[name];
    if (!tool) return { ok: false, text: `没有这个工具：${name}` };

    const ctx = {
      cdp: this.cdp,
      page: this.page,
      settings,
      state: this.state,
      // 外部 agent 模式没有人工确认通道：危险动作一律拦下，让调用方自己去问用户。
      confirm: async (question) => {
        throw new Error(`这个操作需要人工确认，已拦截：${question}`);
      },
      ask: async () => '（外部 agent 模式没有反问通道，请自行决定或结束）',
      switchTab: async (tabId) => {
        await this.cdp.attach(tabId);
        this.state.currentTabId = tabId;
        this.state.refs = new Map();
        this.state.info = null;
      },
      navigate: async (url) => {
        const loaded = this.cdp.once('Page.loadEventFired', 20000);
        const res = await this.cdp.send('Page.navigate', { url });
        if (res?.errorText) throw new Error(`导航失败：${res.errorText}`);
        await loaded;
        this.state.refs = new Map();
        this.state.info = null;
      },
    };

    return executeTool(tool, args, ctx);
  }

  async zoom(args) {
    const info = await this.page.info();
    this.state.info = info;
    const shot = await captureViewport(this.cdp, { maxWidth: 2560, grid: false });
    const clip = {
      x: Math.max(0, Math.round(Number(args.x) || 0)),
      y: Math.max(0, Math.round(Number(args.y) || 0)),
      w: Math.max(8, Math.round(Number(args.w) || 200)),
      h: Math.max(8, Math.round(Number(args.h) || 120)),
    };
    const crop = await cropImage(shot.dataUrl, clip, {
      padding: Number(args.padding) || 8,
      scale: Math.min(6, Math.max(1, Number(args.scale) || 3)),
      maxSide: 1400,
      box: false,
    });
    return { ok: true, text: `已放大 (${clip.x}, ${clip.y}) ${clip.w}×${clip.h}，倍率约 ${crop.scale.toFixed(1)}×。`, image: crop.dataUrl };
  }
}

export const bridge = new Bridge();
export { sleep };
