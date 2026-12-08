// 纯逻辑单测：不依赖浏览器。运行 node tests/unit.test.mjs
import { parseKeyCombo, charKeyEvent } from '../src/keys.js';
import { normalizeUrl, isRiskyText, TOOL_DEFS, executeTool } from '../src/tools.js';
import { chatStream, chatOnce, ApiError, friendlyStatus, buildHeaders } from '../src/deepseek.js';
import { parseBBox, bboxToPixels, looksLikeYes } from '../src/vision.js';
import { normalizeSettings, resolveActive, sanitizeProviders, PRESETS } from '../src/settings.js';

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
  } catch (e) {
    failures.push(`${name}: ${e.message}`);
  }
}

function eq(actual, expected, label = '') {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${label || '值不相等'} → 实际 ${a}，期望 ${b}`);
}

function ok(v, label = '') {
  if (!v) throw new Error(`${label || '断言失败'}`);
}

function throws(fn, label = '') {
  try {
    fn();
  } catch {
    return;
  }
  throw new Error(`${label || '应当抛错'}，但没抛`);
}

/* ---------------- keys ---------------- */

check('Enter', () => {
  const k = parseKeyCombo('Enter');
  eq(k.key, 'Enter');
  eq(k.vk, 13);
  eq(k.modifiers, 0);
});

check('Ctrl+A', () => {
  const k = parseKeyCombo('Ctrl+A');
  eq(k.key, 'a');
  eq(k.vk, 65);
  eq(k.modifiers, 2);
  eq(k.text, undefined);
});

check('Ctrl+Shift+A', () => {
  const k = parseKeyCombo('Ctrl+Shift+A');
  eq(k.key, 'A');
  eq(k.modifiers, 10);
});

check('Space', () => {
  const k = parseKeyCombo('Space');
  eq(k.key, ' ');
  eq(k.vk, 32);
});

check('PageDown', () => {
  eq(parseKeyCombo('PageDown').vk, 34);
});

check('Shift+Tab', () => {
  const k = parseKeyCombo('Shift+Tab');
  eq(k.key, 'Tab');
  eq(k.modifiers, 8);
});

check('未知键返回 null', () => {
  eq(parseKeyCombo('NotAKey+Whatever'), null);
});

check('charKeyEvent 小写', () => {
  const e = charKeyEvent('a');
  eq(e.key, 'a');
  eq(e.text, 'a');
  eq(e.modifiers, 0);
  eq(e.code, 'KeyA');
});

check('charKeyEvent 大写带 Shift', () => {
  const e = charKeyEvent('A');
  eq(e.key, 'A');
  eq(e.modifiers, 8);
});

check('charKeyEvent 感叹号 = Shift+1', () => {
  const e = charKeyEvent('!');
  eq(e.key, '!');
  eq(e.code, 'Digit1');
  eq(e.modifiers, 8);
  eq(e.text, '!');
});

check('charKeyEvent 中文走 null（改 insertText）', () => {
  eq(charKeyEvent('中'), null);
});

/* ---------------- tools 辅助函数 ---------------- */

check('normalizeUrl 补协议', () => {
  eq(normalizeUrl('example.com/a?b=1'), 'https://example.com/a?b=1');
});

check('normalizeUrl 保留 http', () => {
  eq(normalizeUrl('http://127.0.0.1:8080/x'), 'http://127.0.0.1:8080/x');
});

check('normalizeUrl 拒绝 javascript:', () => throws(() => normalizeUrl('javascript:alert(1)')));
check('normalizeUrl 拒绝 file:', () => throws(() => normalizeUrl('file:///C:/x.html')));
check('normalizeUrl 拒绝空', () => throws(() => normalizeUrl('')));

check('isRiskyText 命中支付', () => ok(isRiskyText('确认支付 ￥99')));
check('isRiskyText 命中 delete', () => ok(isRiskyText('Delete account')));
check('isRiskyText 不误伤搜索', () => ok(!isRiskyText('搜索')));

check('工具定义完备', () => {
  const names = TOOL_DEFS.map((t) => t.function.name);
  for (const required of ['observe', 'click', 'type', 'press', 'scroll', 'navigate', 'done', 'ask_user']) {
    ok(names.includes(required), `缺少工具 ${required}`);
  }
  eq(names.length, new Set(names).size, '工具名重复');
  for (const t of TOOL_DEFS) {
    ok(t.function.description.length > 4, `${t.function.name} 缺描述`);
    ok(t.function.parameters?.type === 'object', `${t.function.name} 参数不是 object`);
  }
});

/* ---------------- DeepSeek 流式解析 ---------------- */

function sseStream(chunks) {
  const encoder = new TextEncoder();
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      controller.enqueue(encoder.encode(chunks[i]));
      i += 1;
    },
  });
}

/* ---------------- 多来源设置 ---------------- */

check('新装：两个预设，默认用 DeepSeek', () => {
  const s = normalizeSettings({});
  eq(s.providers.map((p) => p.id), ['deepseek', 'opencode-go']);
  eq(s.activeProviderId, 'deepseek');
  eq(s.activeModelId, 'deepseek-flash');
  const { provider, model } = resolveActive(s);
  eq(provider.id, 'deepseek');
  eq(model.id, 'deepseek-flash');
  eq(model.vision, true);
});

check('老配置迁移：key 不丢，模型不变', () => {
  const s = normalizeSettings({ apiKey: 'sk-old', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro' });
  const ds = s.providers.find((p) => p.id === 'deepseek');
  eq(ds.apiKey, 'sk-old');
  eq(s.activeModelId, 'deepseek-v4-pro');
  ok(s.providers.some((p) => p.id === 'opencode-go'), '顺便给上 opencode 预设');
});

check('老配置迁移：自定义 baseURL 变成独立来源', () => {
  const s = normalizeSettings({ apiKey: 'oc_sk_x', baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'glm-5.3' });
  const custom = s.providers.find((p) => p.baseUrl.includes('opencode.ai'));
  ok(custom, '应当保留自定义来源');
  eq(custom.apiKey, 'oc_sk_x');
  eq(s.activeModelId, 'glm-5.3');
  eq(s.activeProviderId, custom.id);
});

check('active 指向已删除的来源时自动兜底', () => {
  const s = normalizeSettings({ providers: [PRESETS['opencode-go']()], activeProviderId: 'gone', activeModelId: 'gone' });
  eq(s.activeProviderId, 'opencode-go');
  eq(s.activeModelId, 'deepseek-v4.1-flash');
});

check('opencode 预设带了会话头占位和模型', () => {
  const p = PRESETS['opencode-go']();
  eq(p.baseUrl, 'https://opencode.ai/inference/go/openai/v1');
  eq(p.headers['x-opencode-session'], '');
  ok(p.models.some((m) => m.id === 'deepseek-v4.1-flash' && m.vision === true));
  eq(p.sendThinking, false);
});

check('sanitizeProviders 去重 + 丢掉没模型的', () => {
  const out = sanitizeProviders([
    { id: 'a', label: 'A', models: [{ id: 'm1' }] },
    { id: 'a', label: 'A2', models: [{ id: 'm2' }] },
    { id: 'b', label: 'B', models: [] },
    { id: 'c', label: 'C', models: [{ id: '' }] },
  ]);
  eq(out.map((p) => p.id), ['a']);
  eq(out[0].models[0].id, 'm1');
});

check('buildHeaders：空值 header 自动补会话 id', () => {
  const h = buildHeaders({ apiKey: 'oc_sk_1', headers: { 'x-opencode-session': '', 'X-Trace': 'abc' } });
  eq(h.Authorization, 'Bearer oc_sk_1');
  eq(h['X-Trace'], 'abc');
  ok(h['x-opencode-session'].startsWith('edge-agent-'), '会话头必须非空');
  eq(buildHeaders({ apiKey: '', headers: { 'x-opencode-session': 'fixed-1' } })['x-opencode-session'], 'fixed-1');
  eq(buildHeaders({ apiKey: '' }).Authorization, undefined);
});

/* ---------------- 视觉定位的解析 ---------------- */

check('parseBBox 干净 JSON', () => {
  eq(parseBBox('{"found":true,"x":0.1,"y":0.2,"w":0.03,"h":0.04}'), { x: 0.1, y: 0.2, w: 0.03, h: 0.04 });
});

check('parseBBox 带代码块和解释', () => {
  const raw = '我找到了：\n```json\n{"found": true, "x": 0.5, "y": 0.25, "w": 0.1, "h": 0.2}\n```\n就是它。';
  eq(parseBBox(raw), { x: 0.5, y: 0.25, w: 0.1, h: 0.2 });
});

check('parseBBox found:false', () => eq(parseBBox('{"found":false}'), null));
check('parseBBox 乱码', () => eq(parseBBox('目标在右上角附近大概'), null));
check('parseBBox 缺字段', () => eq(parseBBox('{"found":true,"x":0.1}'), null));

check('bboxToPixels 正常', () => {
  eq(bboxToPixels({ x: 0.5, y: 0.25, w: 0.1, h: 0.2 }, 1000, 800), { x: 500, y: 200, w: 100, h: 160 });
});

check('bboxToPixels 兼容 0~1000 坐标制', () => {
  eq(bboxToPixels({ x: 500, y: 250, w: 100, h: 200 }, 1000, 800), { x: 500, y: 200, w: 100, h: 160 });
});

check('bboxToPixels 拒绝过大（多半框了整页）', () => {
  eq(bboxToPixels({ x: 0.05, y: 0.05, w: 0.9, h: 0.9 }, 1000, 800), null);
});

check('bboxToPixels 拒绝过小', () => {
  eq(bboxToPixels({ x: 0.5, y: 0.5, w: 0.001, h: 0.001 }, 1000, 800), null);
});

check('bboxToPixels 负坐标被夹住', () => {
  const px = bboxToPixels({ x: -0.02, y: 0.1, w: 0.1, h: 0.1 }, 1000, 800);
  eq(px.x, 0);
  eq(px.w, 80);
});

check('looksLikeYes', () => {
  ok(looksLikeYes('Y'));
  ok(looksLikeYes('yes'));
  ok(looksLikeYes('是的'));
  ok(!looksLikeYes('N'));
  ok(!looksLikeYes('不是'));
});

/* ---------------- 工具执行（假 CDP） ---------------- */

function fakeCtx({ confirmAnswer = false, hitText = '删除这个账号' } = {}) {
  const calls = [];
  const cdp = {
    send: async (method, params) => {
      calls.push({ method, params });
      return {};
    },
    once: async () => null,
  };
  const page = {
    hitTest: async () => ({ tag: 'button', text: hitText, href: '' }),
    info: async () => ({ innerWidth: 1000, innerHeight: 800, readyState: 'complete', title: 't', url: 'https://x.test/' }),
    outline: async () => ({ items: [], total: 0, truncated: false }),
  };
  const ctx = {
    cdp,
    page,
    settings: { confirmRisky: true, settleMs: 0, showOutline: true, drawGrid: false },
    state: {
      refs: new Map([[1, { i: 1, x: 10, y: 20, tag: 'button', text: '删除这个账号' }]]),
      info: { innerWidth: 1000, innerHeight: 800 },
      shotScale: 1,
    },
    confirm: async () => confirmAnswer,
    ask: async () => '',
  };
  return { ctx, calls };
}

const asyncToolChecks = [];

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx({ confirmAnswer: false });
  const res = await executeTool('click', { ref: 1 }, ctx);
  eq(res.ok, false, '用户拒绝后应返回失败');
  ok(!calls.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed'), '拒绝后不应该真的按下鼠标');
  ok(res.text.includes('拒绝'), '要告诉模型用户拒绝了');
});

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx({ confirmAnswer: true });
  const res = await executeTool('click', { ref: 1 }, ctx);
  eq(res.ok, true);
  const pressed = calls.filter((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed');
  eq(pressed.length, 1, '应当只按一次');
  eq(pressed[0].params.x, 10);
  eq(pressed[0].params.y, 20);
  eq(pressed[0].params.button, 'left');
});

asyncToolChecks.push(async () => {
  const { ctx } = fakeCtx({ hitText: '搜索' });
  let err = null;
  try {
    await executeTool('click', { ref: 99 }, ctx);
  } catch (e) {
    err = e;
  }
  ok(err && /ref #99/.test(err.message), '不存在的 ref 要报错');
});

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx({ hitText: '搜索' });
  const res = await executeTool('click', { x: 300, y: 200 }, ctx);
  eq(res.ok, true);
  ok(calls.some((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed'), '非危险点击要直接执行');
});

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx({ hitText: '搜索' });
  const res = await executeTool('click', { x_pct: 0.5, y_pct: 0.5 }, ctx);
  eq(res.ok, true);
  const pressed = calls.find((c) => c.method === 'Input.dispatchMouseEvent' && c.params.type === 'mousePressed');
  eq(pressed.params.x, 500, '视口 1000 宽，50% 应该是 500');
  eq(pressed.params.y, 400, '视口 800 高，50% 应该是 400');
});

asyncToolChecks.push(async () => {
  const { ctx } = fakeCtx({ hitText: '搜索' });
  let threw = false;
  try {
    await executeTool('click', {}, ctx);
  } catch {
    threw = true;
  }
  ok(threw, '什么都不给应当报错');
});

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx();
  await executeTool('press', { key: 'Enter' }, ctx);
  const down = calls.find((c) => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'rawKeyDown');
  ok(down, 'Enter 应当发 rawKeyDown');
  eq(down.params.key, 'Enter');
  eq(down.params.windowsVirtualKeyCode, 13);
});

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx();
  await executeTool('type', { text: 'ab' }, ctx);
  const downs = calls.filter((c) => c.method === 'Input.dispatchKeyEvent' && c.params.type === 'keyDown');
  eq(downs.length, 2, '两个 ASCII 字符应当发两次 keyDown');
  eq(downs[0].params.text, 'a');
  eq(downs[1].params.text, 'b');
});

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx();
  await executeTool('type', { text: '中文输入' }, ctx);
  const insert = calls.find((c) => c.method === 'Input.insertText');
  ok(insert, '非 ASCII 应当走 insertText');
  eq(insert.params.text, '中文输入');
});

asyncToolChecks.push(async () => {
  const { ctx, calls } = fakeCtx();
  let threw = false;
  try {
    await executeTool('navigate', { url: 'javascript:alert(1)' }, ctx);
  } catch {
    threw = true;
  }
  ok(threw, 'javascript: 网址应当被拒绝');
  eq(calls.length, 0, '被拒绝的导航不应该发任何 CDP 命令');
});

for (const [i, fn] of asyncToolChecks.entries()) {
  try {
    await fn();
    passed += 1;
  } catch (e) {
    failures.push(`tool #${i}: ${e.message}`);
  }
}

/* ---------------- 异步用例 ---------------- */

const asyncChecks = [];

asyncChecks.push(async () => {
  let sent = null;
  let sentHeaders = null;
  let sentUrl = null;
  globalThis.fetch = async (url, init) => {
    sentUrl = url;
    sent = JSON.parse(init.body);
    sentHeaders = init.headers;
    return new Response(sseStream(['data: {"id":"1","choices":[{"delta":{"content":"ok"}}]}\n\n', 'data: [DONE]\n\n']), { status: 200 });
  };
  await chatStream({
    apiKey: 'oc_sk_1',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    model: 'deepseek-v4.1-flash',
    messages: [{ role: 'user', content: 'hi' }],
    headers: { 'x-opencode-session': '' },
    sendThinking: false,
    thinking: true,
    effort: 'high',
  });
  eq(sentUrl, 'https://opencode.ai/inference/go/openai/v1/chat/completions', '网关路径要拼对');
  ok(!('thinking' in sent), '非 DeepSeek 来源不应带 thinking');
  ok(!('reasoning_effort' in sent), '也不应带 reasoning_effort');
  ok(String(sentHeaders['x-opencode-session'] || '').length > 5, '会话头不能是空串');
  eq(sentHeaders.Authorization, 'Bearer oc_sk_1');
});

asyncChecks.push(async () => {
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"found":false}' } }] }), { status: 200 });
  };
  const out = await chatOnce({
    apiKey: 'k',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    json: true,
  });
  eq(out, '{"found":false}');
  eq(sent.response_format, { type: 'json_object' });
  eq(sent.stream, false);
  eq(sent.thinking, { type: 'disabled' }, 'DeepSeek 默认仍然带 thinking 关闭参数');
});

asyncChecks.push(async () => {
  const payloads = [];
  globalThis.fetch = async (url, init) => {
    payloads.push({ url, body: JSON.parse(init.body) });
    const chunks = [
      'data: {"id":"1","choices":[{"delta":{"role":"assistant","content":"我先看看"}}]}\n\n',
      'data: {"id":"1","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"click","arguments":"{\\"ref\\":"}}]}}]}\n\n',
      'data: {"id":"1","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"12}"}}]}}]}\n\n',
      'data: {"id":"1","choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"id":"1","choices":[],"usage":{"prompt_tokens":100,"completion_tokens":20,"prompt_cache_hit_tokens":40}}\n\n',
      'data: [DONE]\n\n',
    ];
    return new Response(sseStream(chunks), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };

  let streamed = '';
  const res = await chatStream({
    apiKey: 'sk-test',
    baseUrl: 'https://api.deepseek.com/',
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: 'hi' }],
    tools: [{ type: 'function', function: { name: 'click', parameters: { type: 'object' } } }],
    thinking: true,
    effort: 'high',
    onText: (piece) => {
      streamed += piece;
    },
  });

  eq(res.content, '我先看看', 'content');
  eq(streamed, '我先看看', 'onText');
  eq(res.toolCalls.length, 1, 'tool 数量');
  eq(res.toolCalls[0].id, 'call_a');
  eq(res.toolCalls[0].function.name, 'click');
  eq(res.toolCalls[0].function.arguments, '{"ref":12}', '分段参数拼接');
  eq(res.finishReason, 'tool_calls');
  eq(res.usage, { prompt: 100, completion: 20, cached: 40 }, 'usage');

  const sent = payloads[0];
  eq(sent.url, 'https://api.deepseek.com/chat/completions', 'URL 拼接');
  eq(sent.body.stream, true);
  eq(sent.body.tool_choice, 'auto');
  eq(sent.body.thinking, { type: 'enabled' });
  eq(sent.body.reasoning_effort, 'high');
});

asyncChecks.push(async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ error: { message: 'Insufficient Balance' } }), { status: 402 });
  let err = null;
  try {
    await chatStream({ apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'm', messages: [] });
  } catch (e) {
    err = e;
  }
  ok(err instanceof ApiError, '应当是 ApiError');
  eq(err.status, 402);
  ok(err.message.includes('余额'), '错误信息要翻译成人话');
});

asyncChecks.push(async () => {
  globalThis.fetch = async () => new Response('{"error":{"message":"bad image"}}', { status: 400 });
  let err = null;
  try {
    await chatStream({ apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'm', messages: [] });
  } catch (e) {
    err = e;
  }
  eq(err.status, 400);
  ok(err.message.includes('400'));
});

for (const [i, fn] of asyncChecks.entries()) {
  try {
    await fn();
    passed += 1;
  } catch (e) {
    if (e.message === 'placeholder-for-async') continue;
    failures.push(`async #${i}: ${e.message}`);
  }
}

console.log(`\n单元测试：${passed} 通过 / ${failures.length} 失败`);
for (const f of failures) console.log(`  ✗ ${f}`);
process.exit(failures.length ? 1 : 0);
