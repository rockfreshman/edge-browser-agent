// DeepSeek 官方 API 客户端（OpenAI 兼容格式，SSE 流式 + 工具调用）。

export class ApiError extends Error {
  constructor(message, { status = 0, body = '', retryable = false } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.body = body;
    this.retryable = retryable;
  }
}

function extractMessage(body) {
  if (!body) return '';
  try {
    const json = JSON.parse(body);
    const msg = json?.error?.message || json?.message || '';
    return String(msg).slice(0, 300);
  } catch {
    return String(body).slice(0, 300);
  }
}

export function friendlyStatus(status, body) {
  const detail = extractMessage(body);
  const tail = detail ? `：${detail}` : '';
  switch (status) {
    case 400:
      return new ApiError(`请求被拒绝（400）${tail}`, { status, body, retryable: /image|vision/i.test(detail) });
    case 401:
      return new ApiError('API Key 无效或没填（401）。点右上角 ⚙ 重新填一下。', { status, body });
    case 402:
      return new ApiError('账户余额不足（402）。', { status, body });
    case 403:
      return new ApiError(`账号没有权限（403）${tail}`, { status, body });
    case 404:
      return new ApiError(`接口地址不对（404）${tail}，检查设置里的 Base URL。`, { status, body });
    case 422:
      return new ApiError(`参数不合法（422）${tail}`, { status, body });
    case 429:
      return new ApiError('请求太频繁（429），稍等一会儿再试。', { status, body, retryable: true });
    default:
      if (status >= 500) return new ApiError(`DeepSeek 服务端错误（${status}）${tail}`, { status, body, retryable: true });
      return new ApiError(`请求失败（${status}）${tail}`, { status, body });
  }
}

function endpoint(baseUrl, path) {
  const base = String(baseUrl || '').replace(/\/+$/, '');
  if (!base) throw new ApiError('还没有配置模型来源的 Base URL。点右上角 ⚙ 去设置。');
  return `${base}${path}`;
}

// 有些网关（opencode Go）强制要求会话头，值留空时用这个兜底。
const RUNTIME_SESSION = `edge-agent-${globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)}`;

export function buildHeaders({ apiKey, headers } = {}) {
  const out = { 'Content-Type': 'application/json' };
  for (const [key, value] of Object.entries(headers || {})) {
    out[key] = value ? value : RUNTIME_SESSION;
  }
  if (apiKey) out.Authorization = `Bearer ${apiKey}`;
  return out;
}

async function request(url, { apiKey, headers }, payload, signal) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders({ apiKey, headers }),
      body: JSON.stringify(payload),
      signal,
    });
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(`连不上 ${url}（${e?.message || e}）。检查网络 / 代理 / Base URL。`, { retryable: true });
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw friendlyStatus(res.status, body);
  }
  return res;
}

function buildPayload({ model, messages, tools, thinking, effort, sendThinking }) {
  const payload = { model, messages, stream: true, stream_options: { include_usage: true } };
  if (tools && tools.length) {
    payload.tools = tools;
    payload.tool_choice = 'auto';
  }
  // thinking / reasoning_effort 是 DeepSeek 官方扩展参数，别的网关不认，别乱发。
  if (sendThinking) {
    payload.thinking = thinking ? { type: 'enabled' } : { type: 'disabled' };
    if (thinking && effort) payload.reasoning_effort = effort;
  }
  return payload;
}

/**
 * 流式对话。返回 { content, reasoning, toolCalls, usage, finishReason }。
 */
export async function chatStream({
  apiKey,
  baseUrl,
  model,
  messages,
  tools,
  headers,
  thinking = false,
  effort = 'low',
  sendThinking = true,
  signal,
  onText,
  onReasoning,
}) {
  if (!apiKey) throw new ApiError('还没有填 API Key。点右上角 ⚙ 去设置。');
  const payload = buildPayload({ model, messages, tools, thinking, effort, sendThinking });
  const res = await request(endpoint(baseUrl, '/chat/completions'), { apiKey, headers }, payload, signal);

  const out = { content: '', reasoning: '', toolCalls: [], usage: null, finishReason: null };
  const acc = new Map();

  const handleChunk = (json) => {
    if (json?.usage) {
      out.usage = {
        prompt: json.usage.prompt_tokens || 0,
        completion: json.usage.completion_tokens || 0,
        cached: json.usage.prompt_cache_hit_tokens || json.usage.prompt_tokens_details?.cached_tokens || 0,
      };
    }
    const choice = json?.choices?.[0];
    if (!choice) return;
    if (choice.finish_reason) out.finishReason = choice.finish_reason;
    const delta = choice.delta || {};
    if (delta.content) {
      out.content += delta.content;
      onText?.(delta.content, out.content);
    }
    if (delta.reasoning_content) {
      out.reasoning += delta.reasoning_content;
      onReasoning?.(delta.reasoning_content, out.reasoning);
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        let entry = acc.get(idx);
        if (!entry) {
          entry = { id: '', name: '', args: '' };
          acc.set(idx, entry);
        }
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name = tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
      }
    }
  };

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line || line.startsWith(':') || !line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') continue;
        try {
          handleChunk(JSON.parse(data));
        } catch {
          /* 半截 JSON，忽略 */
        }
      }
    }
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(`读取流式响应失败：${e?.message || e}`, { retryable: true });
  }

  out.toolCalls = [...acc.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([idx, tc], i) => ({
      id: tc.id || `call_${Date.now()}_${i}_${idx}`,
      type: 'function',
      function: { name: tc.name, arguments: tc.args || '{}' },
    }))
    .filter((tc) => tc.function.name);

  return out;
}

async function probeImageDataUrl() {
  const size = 96;
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, size, size);
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 3, 0, Math.PI * 2);
  ctx.fillStyle = '#e11d48';
  ctx.fill();
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const buf = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (const b of buf) bin += String.fromCharCode(b);
  return `data:image/png;base64,${btoa(bin)}`;
}

/** 非流式的一次问答，用于视觉定位这类「子调用」。 */
export async function chatOnce({
  apiKey,
  baseUrl,
  model,
  messages,
  headers,
  signal,
  maxTokens = 400,
  json = false,
  thinking = false,
  sendThinking = true,
}) {
  if (!apiKey) throw new ApiError('还没有填 API Key。点右上角 ⚙ 去设置。');
  const payload = {
    model,
    messages,
    stream: false,
    max_tokens: maxTokens,
  };
  if (sendThinking) payload.thinking = { type: thinking ? 'enabled' : 'disabled' };
  if (json) payload.response_format = { type: 'json_object' };
  const res = await request(endpoint(baseUrl, '/chat/completions'), { apiKey, headers }, payload, signal);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content || '';
}

/** 设置页用的连通性测试。settings 是摊平后的视图（apiKey/baseUrl/model/headers）。 */
export async function testConnection(settings, { vision = false } = {}) {
  const started = Date.now();
  const messages = vision
    ? [
        {
          role: 'user',
          content: [
            { type: 'text', text: '这张图里的圆是什么颜色？只回答颜色，不要解释。' },
            { type: 'image_url', image_url: { url: await probeImageDataUrl(), detail: 'low' } },
          ],
        },
      ]
    : [{ role: 'user', content: '只回复两个字：可用' }];

  const payload = {
    model: settings.model,
    messages,
    stream: false,
    max_tokens: 32,
  };
  if (settings.sendThinking) payload.thinking = { type: 'disabled' };

  const res = await request(
    endpoint(settings.baseUrl, '/chat/completions'),
    { apiKey: settings.apiKey, headers: settings.headers },
    payload,
    AbortSignal.timeout(45000),
  );
  const json = await res.json();
  const content = json?.choices?.[0]?.message?.content || '';
  return { ms: Date.now() - started, model: json?.model || settings.model, content: String(content).trim() };
}
