#!/usr/bin/env node
/**
 * Edge 浏览器助手 · MCP server（stdio）
 *
 * 把浏览器的 observe / click / type / click_icon… 暴露成 MCP 工具，
 * 让 opencode、DSH、Claude Code 这类 agent 直接驱动你已经打开的 Edge。
 *
 * 用法：
 *   node mcp/server.mjs --port 8766 --token <和扩展设置里一致>
 *
 * 它同时在本地起一个 HTTP 长轮询端点给扩展用，stdout 只跑 MCP 的 JSON-RPC。
 */

import http from 'node:http';
import process from 'node:process';

/* ------------------------------------------------------------------ 参数 */

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) continue;
    const key = arg.slice(2);
    if (key === 'help' || key === 'h') {
      out.help = true;
      continue;
    }
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) {
      out[key] = true;
    } else {
      out[key] = next;
      i += 1;
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  process.stderr.write(
    [
      'Edge 浏览器助手 · MCP server',
      '',
      '用法: node mcp/server.mjs [--port 8766] [--token <token>]',
      '',
      '  --port   本地桥接端口，必须和扩展设置里的一致（默认 8766）',
      '  --token  访问令牌，留空表示不校验（仅监听 127.0.0.1）',
      '',
      'opencode 配置（~/.config/opencode/opencode.json）：',
      '  { "mcp": { "browser": { "type": "local",',
      '      "command": ["node", "<本文件绝对路径>", "--port", "8766", "--token", "<token>"] } } }',
      '',
      'Claude Code：',
      '  claude mcp add browser -- node <本文件绝对路径> --port 8766 --token <token>',
      '',
    ].join('\n'),
  );
  process.exit(0);
}

const PORT = Number(args.port || process.env.EDGE_AGENT_PORT || 8766);
const TOKEN = typeof args.token === 'string' ? args.token : process.env.EDGE_AGENT_TOKEN || '';
const VERSION = '0.2.0';

/* ------------------------------------------------------------------ 工具表 */

const TOOLS = [
  {
    name: 'browser_status',
    description: '查看桥接状态：当前接管的是哪个标签页、有没有连上。开始操作前先看一眼。',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'browser_observe',
    description:
      '看当前页面：返回截图 + 可交互元素清单（带 #编号 和中心坐标）+ 页面概况。元素清单里的 @(x,y) 是 CSS 坐标，可以直接拿去 browser_click。',
    inputSchema: {
      type: 'object',
      properties: { note: { type: 'string', description: '可选：这次重点关注什么' } },
    },
  },
  {
    name: 'browser_zoom',
    description:
      '把截图的某块区域裁出来放大（1~6 倍），用于辨认小图标、读小字、确认点击目标。坐标是 CSS 像素。',
    inputSchema: {
      type: 'object',
      properties: {
        x: { type: 'number' },
        y: { type: 'number' },
        w: { type: 'number' },
        h: { type: 'number' },
        scale: { type: 'number', description: '放大倍数，默认 3' },
      },
      required: ['x', 'y', 'w', 'h'],
    },
  },
  {
    name: 'browser_read_text',
    description: '只读页面正文文字（不返回截图），适合大量阅读、提取条款/搜索结果。',
    inputSchema: {
      type: 'object',
      properties: {
        max_chars: { type: 'integer', description: '最多返回多少字符，默认 8000' },
        selector: { type: 'string', description: '可选 CSS 选择器，只在指定区域内取文字' },
      },
    },
  },
  {
    name: 'browser_click',
    description:
      '真实鼠标点击（CDP 输入事件，不是 JS 模拟）。优先用 ref（browser_observe 清单里的 #编号），其次 x/y 像素，或 x_pct/y_pct 相对位置。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'integer', description: '元素清单里的编号' },
        x: { type: 'number' },
        y: { type: 'number' },
        x_pct: { type: 'number', description: '0~1 相对横坐标' },
        y_pct: { type: 'number', description: '0~1 相对纵坐标' },
        count: { type: 'integer', enum: [1, 2] },
      },
    },
  },
  {
    name: 'browser_type',
    description: '向当前焦点输入文本；给了 ref/x/y 会先点一下那里再输入。submit=true 时输入完按回车。',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string' },
        ref: { type: 'integer' },
        x: { type: 'number' },
        y: { type: 'number' },
        submit: { type: 'boolean' },
      },
      required: ['text'],
    },
  },
  {
    name: 'browser_press',
    description: '按一个键或组合键：Enter / Tab / Escape / Backspace / ArrowDown / Ctrl+A / Ctrl+Enter。',
    inputSchema: {
      type: 'object',
      properties: { key: { type: 'string' } },
      required: ['key'],
    },
  },
  {
    name: 'browser_scroll',
    description: '在页面上滚动；dy 正数向下、负数向上。',
    inputSchema: {
      type: 'object',
      properties: {
        dy: { type: 'number' },
        dx: { type: 'number' },
        x: { type: 'number' },
        y: { type: 'number' },
      },
    },
  },
  {
    name: 'browser_navigate',
    description: '让当前标签页打开一个 http/https 网址。',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
    },
  },
  {
    name: 'browser_history',
    description: '浏览器前进 / 后退 / 刷新。',
    inputSchema: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['back', 'forward', 'reload'] } },
      required: ['action'],
    },
  },
  {
    name: 'browser_select_option',
    description:
      '处理原生 <select> 下拉框（这种下拉在截图里看不到、鼠标也点不中），按可见文字选择。',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'integer' },
        x: { type: 'number' },
        y: { type: 'number' },
        text: { type: 'string' },
      },
      required: ['text'],
    },
  },
  {
    name: 'browser_open_tab',
    description: '新开一个标签页并接管它。',
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' }, active: { type: 'boolean' } },
      required: ['url'],
    },
  },
  {
    name: 'browser_switch_tab',
    description: '切换到已经打开的标签页（编号见 browser_observe 的标签页列表）。',
    inputSchema: {
      type: 'object',
      properties: { tab_id: { type: 'integer' } },
      required: ['tab_id'],
    },
  },
  {
    name: 'browser_close_tab',
    description: '关闭一个标签页。',
    inputSchema: {
      type: 'object',
      properties: { tab_id: { type: 'integer' } },
      required: ['tab_id'],
    },
  },
  {
    name: 'browser_wait',
    description: '等待一段时间（等加载、等动画、等请求）。100~10000 毫秒。',
    inputSchema: {
      type: 'object',
      properties: { ms: { type: 'integer' } },
      required: ['ms'],
    },
  },
];

/* ------------------------------------------------------------------ 桥接状态 */

const pending = new Map();
const queue = [];
let held = null;
let seq = 0;

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': 'content-type',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
};

function json(res, code, body) {
  res.writeHead(code, { ...CORS, 'content-type': 'application/json' });
  res.end(JSON.stringify(body));
}

function enqueue(cmd) {
  if (held) {
    const res = held;
    held = null;
    json(res, 200, cmd);
    return;
  }
  queue.push(cmd);
}

function handlePoll(res) {
  const cmd = queue.shift();
  if (cmd) {
    json(res, 200, cmd);
    return;
  }
  if (held) {
    const old = held;
    held = null;
    try {
      old.writeHead(204, CORS);
      old.end();
    } catch {
      /* ignore */
    }
  }
  held = res;
  const timer = setTimeout(() => {
    if (held !== res) return;
    held = null;
    try {
      res.writeHead(204, CORS);
      res.end();
    } catch {
      /* ignore */
    }
  }, 25000);
  res.on('close', () => {
    clearTimeout(timer);
    if (held === res) held = null;
  });
}

function readBody(req, limit = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体太大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function settle(id, result) {
  const item = pending.get(id);
  if (!item) return;
  pending.delete(id);
  clearTimeout(item.timer);
  item.resolve(result);
}

function callTool(name, toolArgs) {
  const id = `c${++seq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(
        new Error(
          '扩展 60 秒内没有响应：确认 Edge 开着、扩展设置里「MCP 桥接」已启用、端口和令牌与这里一致。',
        ),
      );
    }, 60000);
    pending.set(id, { resolve, reject, timer });
    enqueue({ id, name, args: toolArgs || {} });
  });
}

/* ------------------------------------------------------------------ HTTP */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  if (req.method === 'OPTIONS') {
    res.writeHead(204, CORS);
    res.end();
    return;
  }
  if (TOKEN && url.searchParams.get('token') !== TOKEN) {
    json(res, 401, { error: 'bad token' });
    return;
  }

  if (req.method === 'GET' && url.pathname === '/poll') {
    handlePoll(res);
    return;
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    json(res, 200, { ok: true, connected: !!held, queued: queue.length, pending: pending.size });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/result') {
    try {
      const body = JSON.parse(await readBody(req));
      settle(body.id, body.result);
      res.writeHead(204, CORS);
      res.end();
    } catch (e) {
      json(res, 400, { error: String(e?.message || e) });
    }
    return;
  }

  json(res, 404, { error: 'not found' });
});

server.on('error', (e) => {
  process.stderr.write(`[edge-browser-agent] 端口 ${PORT} 起不来：${e.message}\n`);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  process.stderr.write(`[edge-browser-agent] MCP 就绪，桥接端口 ${PORT}${TOKEN ? '（带令牌）' : '（无令牌）'}\n`);
});

/* ------------------------------------------------------------------ MCP（stdio） */

function write(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function reply(id, result) {
  if (id == null) return;
  write({ jsonrpc: '2.0', id, result });
}

function replyError(id, code, message) {
  if (id == null) return;
  write({ jsonrpc: '2.0', id, error: { code, message } });
}

function toContent(result) {
  const content = [];
  const text = result?.text || (result?.ok === false ? '执行失败' : '完成');
  content.push({ type: 'text', text: String(text).slice(0, 60000) });
  if (result?.image) {
    const match = /^data:(image\/[a-z+]+);base64,(.*)$/i.exec(result.image);
    if (match) content.push({ type: 'image', data: match[2], mimeType: match[1] });
  }
  return { content, isError: result?.ok === false };
}

async function handleMessage(msg) {
  const { id, method, params } = msg;
  if (!method) return;

  if (method === 'initialize') {
    reply(id, {
      protocolVersion: params?.protocolVersion || '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'edge-browser-agent', version: VERSION },
    });
    return;
  }
  if (method === 'notifications/initialized' || method === 'initialized') return;
  if (method === 'ping') {
    reply(id, {});
    return;
  }
  if (method === 'notifications/cancelled') return;
  if (method === 'tools/list') {
    reply(id, { tools: TOOLS });
    return;
  }
  if (method === 'tools/call') {
    const name = params?.name;
    const toolArgs = params?.arguments || {};
    if (!TOOLS.some((t) => t.name === name)) {
      replyError(id, -32602, `没有这个工具：${name}`);
      return;
    }
    try {
      const result = await callTool(name, toolArgs);
      reply(id, toContent(result));
    } catch (e) {
      reply(id, { content: [{ type: 'text', text: String(e?.message || e) }], isError: true });
    }
    return;
  }
  replyError(id, -32601, `不支持的方法：${method}`);
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let nl;
  while ((nl = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stderr.write('[edge-browser-agent] 收不懂这一行，跳过\n');
      continue;
    }
    handleMessage(msg).catch((e) => {
      process.stderr.write(`[edge-browser-agent] 处理失败：${e?.message || e}\n`);
    });
  }
});

process.stdin.on('end', () => {
  process.exit(0);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close();
    process.exit(0);
  });
}
