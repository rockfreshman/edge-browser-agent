// 集成测试：用脚本化的「假模型」驱动真实 BrowserAgent，真的去点页面。
// 覆盖两条路径：① DOM 清单里的 ref 点击；② 按外观找图标的视觉定位（click_icon）。
// 不联网、不烧 token，但走的是和线上完全一样的代码路径。

import { BrowserAgent } from './agent.js';
import { CdpSession } from './cdp.js';

const encoder = new TextEncoder();

const sse = (obj) => `data: ${JSON.stringify(obj)}\n\n`;

function toolCallReply(name, args) {
  return [
    sse({
      id: 'chunk-1',
      object: 'chat.completion.chunk',
      created: 1,
      model: 'deepseek-flash',
      choices: [
        {
          index: 0,
          delta: {
            role: 'assistant',
            content: '',
            tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
          },
          finish_reason: null,
        },
      ],
    }),
    sse({ id: 'chunk-1', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] }),
    sse({ id: 'chunk-1', choices: [], usage: { prompt_tokens: 1200, completion_tokens: 30, prompt_cache_hit_tokens: 200 } }),
    'data: [DONE]\n\n',
  ].join('');
}

function textOf(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p.type === 'text')
      .map((p) => p.text)
      .join('\n');
  }
  return '';
}

const jsonResponse = (content) =>
  new Response(JSON.stringify({ id: 'sub', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });

const sseResponse = (payload) =>
  new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(payload));
        controller.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } },
  );

export async function runLoopTest({ baseUrl }) {
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail).slice(0, 300) });
  };
  const events = [];
  const requests = [];
  const originalFetch = globalThis.fetch;
  let turn = 0;
  let pickedRef = null;
  let doneSummary = null;

  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || '{}');
    requests.push(body);
    const isMain = Array.isArray(body.tools) && body.tools.length > 0;

    // 子调用：视觉定位 / 放大确认（chatOnce，非流式）
    if (!isMain) {
      const first = textOf(body.messages?.[0]);
      if (first.includes('视觉定位器')) return jsonResponse('{"found":true,"x":0.474,"y":0.458,"w":0.052,"h":0.085}');
      if (first.includes('红框标出的区域')) return jsonResponse('Y');
      return jsonResponse('ok');
    }

    turn += 1;
    if (turn === 1) {
      const text = textOf(body.messages.find((m) => m.role === 'user'));
      const match = /#(\d+) button[^\s"]* "提交"/.exec(text);
      if (match) {
        pickedRef = Number(match[1]);
        return sseResponse(toolCallReply('click', { ref: pickedRef }));
      }
      return sseResponse(toolCallReply('done', { summary: '元素清单里没有「提交」按钮' }));
    }
    if (turn === 2) {
      return sseResponse(toolCallReply('click_icon', { description: '页面正中那个蓝色的分享图标' }));
    }
    if (turn === 3) {
      return sseResponse(toolCallReply('done', { summary: '已点击提交按钮和分享图标。' }));
    }
    return sseResponse(toolCallReply('done', { summary: '多余的一轮，收工。' }));
  };

  const tab = await chrome.tabs.create({ url: `${baseUrl}/page.html`, active: true });
  const agent = new BrowserAgent({ onEvent: (ev) => events.push(ev) });
  const cdp2 = new CdpSession();
  let pageState = null;
  let iconState = null;

  try {
    // 等页面真的加载完，否则初始观察看到的是空白页
    await cdp2.attach(tab.id);
    for (let i = 0; i < 50; i += 1) {
      const ready = await cdp2.evaluate('document.readyState').catch(() => 'loading');
      if (ready === 'complete') break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp2.detach();

    await agent.start({
      task: '点击页面上的「提交」按钮，再点一下中间那个分享图标。',
      tabId: tab.id,
      settings: {
        apiKey: 'test-key',
        baseUrl: 'https://api.deepseek.com',
        model: 'deepseek-flash',
        thinking: false,
        thinkingEffort: 'low',
        maxSteps: 8,
        showOutline: true,
        drawGrid: false,
        confirmRisky: true,
        settleMs: 200,
      },
    });
    await new Promise((r) => setTimeout(r, 300));

    const mainCalls = requests.filter((r) => Array.isArray(r.tools) && r.tools.length);
    const subCalls = requests.filter((r) => !Array.isArray(r.tools) || !r.tools.length);

    const first = mainCalls[0];
    record('llm-called', mainCalls.length >= 3, `${mainCalls.length} 次主调用 / ${subCalls.length} 次子调用`);
    record('system-prompt', first?.messages?.[0]?.role === 'system', first?.messages?.[0]?.role);

    const initialUser = first?.messages?.find((m) => m.role === 'user');
    const imagePart = Array.isArray(initialUser?.content) ? initialUser.content.find((p) => p.type === 'image_url') : null;
    record('initial-image', !!imagePart && imagePart.image_url.url.startsWith('data:image/jpeg'), imagePart ? `${Math.round(imagePart.image_url.url.length / 1024)}KB` : '没有图片');

    record('parsed-ref', pickedRef != null, `ref = ${pickedRef}`);

    const second = mainCalls[1];
    const assistant = second?.messages?.find((m) => m.role === 'assistant');
    const toolMsg = second?.messages?.find((m) => m.role === 'tool');
    record(
      'tool-call-schema',
      assistant?.tool_calls?.[0]?.function?.name === 'click' && assistant.tool_calls[0].function.arguments === JSON.stringify({ ref: pickedRef }),
      assistant?.tool_calls?.[0]?.function?.arguments,
    );
    record(
      'tool-result-schema',
      toolMsg?.tool_call_id === assistant?.tool_calls?.[0]?.id && textOf(toolMsg).includes('已点击'),
      textOf(toolMsg).slice(0, 60),
    );
    record('no-reasoning-leak', assistant && !('reasoning_content' in assistant), '助手消息不应带 reasoning_content');

    const clickEvent = events.find((e) => e.type === 'action' && e.name === 'click');
    record('click-dispatched', clickEvent?.args?.ref === pickedRef, JSON.stringify(clickEvent?.args || null));

    const iconEvent = events.find((e) => e.type === 'action' && e.name === 'click_icon');
    record('icon-click-dispatched', !!iconEvent, JSON.stringify(iconEvent?.args || null));
    record('icon-vision-calls', subCalls.length >= 2, `子调用 ${subCalls.length} 次（定位 + 确认）`);

    const finalEvent = events.find((e) => e.type === 'final');
    doneSummary = finalEvent?.text || '';
    record('final-event', /分享/.test(doneSummary), doneSummary.slice(0, 60));

    record('usage-accounted', agent.usage.prompt >= 1200, `prompt=${agent.usage.prompt} completion=${agent.usage.completion}`);
    record('no-errors', !events.some((e) => e.type === 'error'), events.filter((e) => e.type === 'error').map((e) => e.message).join('; '));

    await cdp2.attach(tab.id);
    pageState = await cdp2.evaluate("document.getElementById('out') ? document.getElementById('out').textContent : '(no page)'");
    iconState = await cdp2.evaluate("document.getElementById('iconOut') ? document.getElementById('iconOut').textContent : '(no page)'");
    record('page-effect', pageState === 'clicked', `#out = ${pageState}`);
    record('icon-click-effect', iconState === 'shared', `#iconOut = ${iconState}`);
  } catch (e) {
    record('exception', false, e?.stack || e?.message || e);
  } finally {
    globalThis.fetch = originalFetch;
    await cdp2.detach().catch(() => {});
    await chrome.tabs.remove(tab.id).catch(() => {});
  }

  const passed = checks.filter((c) => c.ok).length;
  return {
    ok: passed === checks.length,
    passed,
    total: checks.length,
    checks,
    events: events.map((e) => (e.name ? `${e.type}:${e.name}` : e.type)),
    summary: doneSummary,
    pageState,
    iconState,
  };
}
