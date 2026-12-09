// Agent 主循环：观察 → 决策 → 动作 → 再观察，直到 done 或步数用尽。

import { CdpSession } from './cdp.js';
import { createPage } from './page.js';
import { TOOL_DEFS, executeTool } from './tools.js';
import { chatStream, ApiError } from './deepseek.js';
import { BROWSER } from './platform.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SYSTEM_PROMPT = `你是「浏览器助手」，通过 Chrome DevTools Protocol 直接操作用户的 ${BROWSER} 浏览器。你能看见当前标签页的截图，并用真实的鼠标、键盘事件操作它。

# 你的工作循环
1. 调用 observe 看页面。它返回：截图（图像像素 = CSS 像素，左上角是 (0,0)）、页面概况、以及可交互元素清单。
2. 想清楚下一步要做什么，只做一个动作。
3. 动作执行后，系统会告诉你页面变成什么样；需要看画面就再 observe。
4. 任务完成（或确认做不了）时调用 done。

# 怎么点得准
- 首选 ref：observe 清单里每个元素都有一个 #编号 和 @(x,y) 中心坐标，click({ref: 编号}) 是最可靠的方式。
- 清单里带 ⟡图标 的是图标类元素（svg / 图片 / 没文字的图标按钮），照样可以用 ref 点。
- 图标没有名字、或者画在 canvas 上，就用 click_icon({description})：它会在截图里定位、放大确认后再点。描述要写成「长什么样 + 在哪」，例如「右上角蓝色的分享箭头」。
- 固定位置（比如页面右下角的悬浮按钮）可以用 x_pct / y_pct 相对坐标：0 是左/上，1 是右/下。
- 坐标必须是视口内的坐标，原点在内容区左上角（不含浏览器地址栏）。点之前先确认元素确实在视口里，不在就 scroll。
- 输入框要先 click 聚焦，再 type。输入完如果要搜索/提交，用 press("Enter") 或点提交按钮。

# 行为准则
- 不要臆测页面内容：没看过就 observe，做完就确认效果。一次不要连发多个互不相关的动作。
- 如果 observe 说「这一轮没有画面」（用户开了后台模式、标签页在后台），不要反复重试截图：用元素清单 + read_text 继续；确实需要看画面时，用 ask_user 请用户切回该标签页。
- 页面还在加载时（readyState 不是 complete、或截图里是骨架屏/空框），用 wait 等一会儿再 observe。
- 涉及钱、账号、不可逆的操作用前，先 ask_user 问一次（支付、下单、删除、注销、转账、改密码、发送消息给他人）。
- 不要输入密码，除非用户把密码原样给了你；遇到登录墙、验证码、扫码、人机验证，用 ask_user 请用户处理。
- 用户用中文提问就用中文回答；最终答复要写清楚结论和关键信息，不要只说「完成了」。
- 如果页面弹出 Cookie/隐私横幅挡住内容，先关掉它。

# 关于工具
- observe：唯一能看到画面的工具。
- read_text：大量文字（搜索结果、文章、条款）用这个读，比反复截图省。
- 其他工具见定义。`; // eslint-disable-line

function toolMessage(id, out) {
  const text = String(out?.text || '').slice(0, 20000) || '(无输出)';
  if (out?.image) {
    return {
      role: 'tool',
      tool_call_id: id,
      content: [
        { type: 'text', text },
        { type: 'image_url', image_url: { url: out.image, detail: 'high' } },
      ],
    };
  }
  return { role: 'tool', tool_call_id: id, content: text };
}

export class BrowserAgent {
  constructor({ onEvent } = {}) {
    this.onEvent = onEvent || (() => {});
    this.cdp = new CdpSession();
    this.page = createPage(this.cdp);
    this.settings = null;
    this.messages = [];
    this.state = { refs: new Map(), info: null, shotScale: 1, currentTabId: null };
    this.running = false;
    this.aborted = false;
    this.step = 0;
    this.usage = { prompt: 0, completion: 0, cached: 0 };
    this._pending = new Map();
    this._seq = 0;
    this._controller = null;
    this.vision = true;
    this.ctx = {
      cdp: this.cdp,
      page: this.page,
      settings: null,
      state: this.state,
      confirm: (question) => this.ask('confirm', question),
      ask: (question) => this.ask('ask', question),
      switchTab: (tabId) => this.switchTab(tabId),
      navigate: (url) => this.navigate(url),
    };
  }

  emit(type, payload = {}) {
    try {
      this.onEvent({ type, ...payload });
    } catch (e) {
      console.warn('[agent] event handler failed', e);
    }
  }

  get isRunning() {
    return this.running;
  }

  async start({ task, tabId, settings }) {
    if (this.running) throw new Error('已经在跑了');
    this.running = true;
    this.aborted = false;
    this.step = 0;
    this.settings = settings;
    this.ctx.settings = settings;
    this.usage = { prompt: 0, completion: 0, cached: 0 };
    this.messages = [];
    this.state = { refs: new Map(), info: null, shotScale: 1, currentTabId: tabId };
    this.ctx.state = this.state;
    this.vision = settings.vision === true || (settings.vision === undefined && /flash|vision/i.test(String(settings.model || '')));
    this.tools = this.vision ? TOOL_DEFS : TOOL_DEFS.filter((t) => t.function.name !== 'click_icon');
    this._controller = new AbortController();
    this.ctx.signal = this._controller.signal;

    this.cdp.onDetach = (m) => {
      if (m.deliberate || this.aborted) return;
      this.emit('error', { message: `调试连接断开了（${m.reason || '未知原因'}）。任务已停止。` });
      this.abort();
    };

    try {
      this.emit('status', { text: this.settings.background ? '正在连接标签页（后台模式，不会抢你的前台）…' : '正在连接标签页…' });
      await this.cdp.attach(tabId);
      if (this.settings.background) {
        // 后台模式：让页面以为自己在前台，避免定时器/动画被节流；再尽力让它保持 active 生命周期。
        // 这两条都是「能成就成」，不支持就继续跑。
        await this.cdp.send('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => {});
        await this.cdp.send('Page.setWebLifecycleState', { state: 'active' }).catch(() => {});
      }
      if (!this.vision) {
        this.emit('status', { text: '当前模型不支持图片输入，已切换到纯文字模式（元素清单 + 正文）。' });
      }
      this.emit('status', { text: '正在读取页面…' });
      const first = await executeTool('observe', {}, this.ctx);
      if (!first.ok) throw new Error(first.text);

      const userContent = [{ type: 'text', text: `任务：${task}\n\n这是当前页面的初始观察：\n\n${first.text}` }];
      if (this.vision && first.image) userContent.push({ type: 'image_url', image_url: { url: first.image, detail: 'high' } });
      this.emit('result', { id: 'initial', name: 'observe', ok: true, text: first.text, image: first.image, initial: true });

      this.messages = [
        { role: 'system', content: SYSTEM_PROMPT },
        { role: 'user', content: userContent },
      ];

      while (!this.aborted) {
        if (this.step >= this.settings.maxSteps) {
          this.emit('final', { text: `已达到步数上限（${this.settings.maxSteps} 步），先停在这里。可以让我继续，或者把任务拆小一点。` });
          break;
        }
        this.step += 1;
        this.emit('step', { step: this.step, max: this.settings.maxSteps });

        const reply = await this.callModel();
        if (this.aborted) break;

        if (reply.content || reply.reasoning) {
          this.emit('assistant', { text: reply.content, reasoning: reply.reasoning, step: this.step });
        }

        const calls = reply.toolCalls || [];
        if (!calls.length) {
          this.emit('final', { text: reply.content || '（模型没有给出文字答复）' });
          break;
        }

        this.messages.push({
          role: 'assistant',
          content: reply.content || '',
          tool_calls: calls.map((c) => ({
            id: c.id,
            type: 'function',
            function: { name: c.function.name, arguments: c.function.arguments },
          })),
        });

        let finished = false;
        for (const call of calls) {
          if (this.aborted) break;
          const name = call.function?.name;
          const rawArgs = call.function?.arguments || '{}';
          let args = {};
          try {
            args = JSON.parse(rawArgs);
          } catch {
            args = {};
          }
          this.emit('action', { id: call.id, name, args, step: this.step });

          let out;
          try {
            // eslint-disable-next-line no-await-in-loop
            out = await executeTool(name, args, this.ctx);
          } catch (e) {
            out = { ok: false, text: `工具执行出错：${e?.message || String(e)}` };
          }
          this.emit('result', {
            id: call.id,
            name,
            ok: out?.ok !== false,
            text: out?.text || '',
            image: out?.image,
            meta: out?.meta,
          });
          this.messages.push(toolMessage(call.id, out));

          if (out?.done) {
            finished = true;
            this.emit('final', { text: out.summary || '完成。' });
            break;
          }
        }

        this.pruneImages();
        if (finished) break;
      }
    } catch (e) {
      if (!this.aborted) {
        this.emit('error', { message: e?.message || String(e) });
      }
    } finally {
      this.running = false;
      this._settlePending();
      await this.cdp.detach().catch(() => {});
      this.emit('end', { steps: this.step, usage: { ...this.usage } });
    }
  }

  async callModel() {
    const { apiKey, baseUrl, model, thinking, thinkingEffort, headers, sendThinking } = this.settings;
    let attempt = 0;
    for (;;) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const reply = await chatStream({
          apiKey,
          baseUrl,
          model,
          headers,
          sendThinking,
          messages: this.messages,
          tools: this.tools || TOOL_DEFS,
          thinking,
          effort: thinkingEffort,
          signal: this._controller.signal,
          onText: (piece, full) => this.emit('delta', { kind: 'text', piece, full }),
          onReasoning: (piece, full) => this.emit('delta', { kind: 'reasoning', piece, full }),
        });
        if (reply.usage) {
          this.usage.prompt += reply.usage.prompt;
          this.usage.completion += reply.usage.completion;
          this.usage.cached += reply.usage.cached;
          this.emit('usage', { ...this.usage });
        }
        if (this.vision && reply.finishReason === 'tool_calls' && !reply.toolCalls.length) {
          throw new Error('模型说要调用工具，但没有返回有效的工具调用，重试一次。');
        }
        return reply;
      } catch (e) {
        if (this.aborted || e?.name === 'AbortError') throw e;
        const retryable = e instanceof ApiError ? e.retryable : true;
        if (retryable && attempt < 2) {
          attempt += 1;
          this.emit('status', { text: `请求失败，2 秒后重试（${attempt}/2）：${e?.message || e}` });
          // eslint-disable-next-line no-await-in-loop
          await sleep(2000);
          continue;
        }
        throw e;
      }
    }
  }

  async switchTab(tabId) {
    await this.cdp.attach(tabId);
    this.state.currentTabId = tabId;
    this.state.refs = new Map();
    this.state.info = null;
    this.emit('tab', { tabId });
  }

  async navigate(url) {
    const loaded = this.cdp.once('Page.loadEventFired', 20000);
    const res = await this.cdp.send('Page.navigate', { url });
    if (res?.errorText) throw new Error(`导航失败：${res.errorText}`);
    await loaded;
    await sleep(150);
    this.state.refs = new Map();
    this.state.info = null;
  }

  ask(kind, question) {
    const id = `q${++this._seq}`;
    return new Promise((resolve) => {
      this._pending.set(id, resolve);
      this.emit('ask', { id, kind, question });
    });
  }

  resolvePending(id, value) {
    const resolve = this._pending.get(id);
    if (!resolve) return false;
    this._pending.delete(id);
    resolve(value);
    return true;
  }

  _settlePending() {
    for (const [id, resolve] of this._pending) {
      this._pending.delete(id);
      resolve(id.startsWith('q') ? false : '');
    }
  }

  pruneImages(maxImages = 3) {
    let seen = 0;
    for (let i = this.messages.length - 1; i >= 0; i -= 1) {
      const msg = this.messages[i];
      if (!Array.isArray(msg.content)) continue;
      msg.content = msg.content.map((part) => {
        if (part?.type !== 'image_url') return part;
        seen += 1;
        return seen > maxImages ? { type: 'text', text: '[较早的截图已省略]' } : part;
      });
    }
  }

  abort() {
    if (this.aborted) return;
    this.aborted = true;
    this._controller?.abort();
    this._settlePending();
    this.emit('status', { text: '已停止。' });
  }

  async stop() {
    this.abort();
    await this.cdp.detach().catch(() => {});
  }
}
