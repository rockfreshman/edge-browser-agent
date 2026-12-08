// 方向 B 的端到端测试：
//   模拟 MCP 客户端 → mcp/server.mjs (stdio) → HTTP 长轮询 → 扩展 offscreen → service worker → CDP → 真页面
// 运行：node tests/mcp-e2e.mjs

import { spawn } from 'node:child_process';
import path from 'node:path';
import { sleep, startServer, connect, evaluateIn, findOurSw, launchEdge, cleanup, log, randomPort, ROOT } from './harness.mjs';

const TOKEN = 'tk-test-123456';

function mcpClient(child) {
  let buffer = '';
  const waiters = new Map();
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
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
        continue;
      }
      if (msg.id != null && waiters.has(msg.id)) {
        const waiter = waiters.get(msg.id);
        waiters.delete(msg.id);
        waiter(msg);
      }
    }
  });

  let nextId = 1;
  return {
    request(method, params, timeoutMs = 120000) {
      const id = nextId++;
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`${method} 超时`));
        }, timeoutMs);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          if (msg.error) reject(new Error(`${method} 失败：${msg.error.message}`));
          else resolve(msg.result);
        });
      });
    },
    notify(method, params) {
      child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
    },
  };
}

const textOf = (result) =>
  (result?.content || [])
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');

const imageOf = (result) => (result?.content || []).find((c) => c.type === 'image') || null;

async function main() {
  const { server, port: httpPort } = await startServer();
  const baseUrl = `http://127.0.0.1:${httpPort}`;
  const bridgePort = 8800 + Math.floor(Math.random() * 300);
  const debugPort = randomPort();
  const launched = await launchEdge({ port: debugPort });

  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok: !!ok, detail: detail == null ? '' : String(detail).slice(0, 200) });
    return ok;
  };

  let cdp = null;
  let child = null;
  let stderr = '';

  try {
    cdp = await connect(debugPort);
    const sw = await findOurSw(cdp);
    if (!sw) throw new Error('扩展没有加载起来');

    // 1) 打开测试页；在扩展里打开桥接（storage + offscreen 文档）
    await cdp.send('Target.createTarget', { url: `${baseUrl}/page.html` });
    await sleep(1200);
    await evaluateIn(
      cdp,
      sw.targetId,
      `(async () => {
        await chrome.storage.local.set({ bridge: { enabled: true, port: ${bridgePort}, token: ${JSON.stringify(TOKEN)} } });
        if (!(await chrome.offscreen.hasDocument())) {
          await chrome.offscreen.createDocument({ url: 'offscreen.html', reasons: ['WORKERS'], justification: 'mcp e2e' });
        }
        return 'ok';
      })()`,
    );

    // 2) 起 MCP server（stdio）
    const serverPath = path.join(ROOT, 'mcp', 'server.mjs');
    child = spawn(process.execPath, [serverPath, '--port', String(bridgePort), '--token', TOKEN], {
      stdio: ['pipe', 'pipe', 'pipe'],
      cwd: ROOT,
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c) => {
      stderr += c;
    });
    const mcp = mcpClient(child);
    await sleep(1500);

    // 3) 握手
    const init = await mcp.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'mcp-e2e', version: '0.0.1' },
    });
    record('mcp-initialize', init?.serverInfo?.name === 'edge-browser-agent', `${init?.protocolVersion} / ${init?.serverInfo?.name}`);
    mcp.notify('notifications/initialized', {});

    const list = await mcp.request('tools/list', {});
    const names = (list?.tools || []).map((t) => t.name);
    record(
      'mcp-tools-list',
      names.length >= 15 && ['browser_observe', 'browser_click', 'browser_zoom', 'browser_read_text'].every((n) => names.includes(n)),
      `${names.length} 个工具`,
    );

    // 4) 通过 MCP 真的操作浏览器
    const nav = await mcp.request('tools/call', { name: 'browser_navigate', arguments: { url: `${baseUrl}/page.html` } });
    record('bridge-navigate', nav?.isError === false, textOf(nav).slice(0, 80));

    const obs = await mcp.request('tools/call', { name: 'browser_observe', arguments: {} });
    const obsText = textOf(obs);
    const image = imageOf(obs);
    record('bridge-observe-image', !!image, image ? `${Math.round(image.data.length / 1024)}KB ${image.mimeType}` : '没有图片');
    record('bridge-observe-outline', obsText.includes('可交互元素') && obsText.includes('提交'), obsText.split('\n').slice(0, 2).join(' / '));

    const match = /#(\d+) button[^\s"]* "提交"/.exec(obsText);
    record('bridge-ref-parse', !!match, match ? `ref #${match[1]}` : '清单里没有提交按钮');

    if (match) {
      const click = await mcp.request('tools/call', { name: 'browser_click', arguments: { ref: Number(match[1]) } });
      record('bridge-click', click?.isError === false, textOf(click).slice(0, 80));

      const read = await mcp.request('tools/call', { name: 'browser_read_text', arguments: { max_chars: 2000 } });
      record('bridge-click-effect', textOf(read).includes('clicked'), textOf(read).split('\n')[0]);
    }

    const zoom = await mcp.request('tools/call', {
      name: 'browser_zoom',
      arguments: { x: 560, y: 320, w: 120, h: 120, scale: 3 },
    });
    record('bridge-zoom', !!imageOf(zoom), textOf(zoom).slice(0, 60));

    const status = await mcp.request('tools/call', { name: 'browser_status', arguments: {} });
    record('bridge-status', textOf(status).includes('已接管'), textOf(status).slice(0, 60));

    // 5) 危险动作必须被拦下（外部 agent 模式没有人能点「允许」）
    const danger = /#(\d+) button[^\s"]* "删除/.exec(obsText);
    if (danger) {
      const risky = await mcp.request('tools/call', { name: 'browser_click', arguments: { ref: Number(danger[1]) } });
      record('bridge-risky-guard', risky?.isError === true && /确认/.test(textOf(risky)), textOf(risky).slice(0, 70));
    } else {
      record('bridge-risky-guard', false, '清单里没有删除按钮');
    }
  } catch (e) {
    record('exception', false, e?.stack || e?.message || e);
  } finally {
    try {
      child?.kill();
    } catch {
      /* ignore */
    }
    cdp?.close();
    server.close();
    await cleanup({ child: launched.child, profile: launched.profile });
    if (checks.some((c) => !c.ok) && stderr) log(`\nMCP server stderr:\n${stderr.slice(0, 700)}`);
  }

  log('');
  for (const c of checks) log(`  ${c.ok ? '✓' : '✗'} ${c.name.padEnd(22)} ${c.detail || ''}`);
  const passed = checks.filter((c) => c.ok).length;
  log(`\n结果：${passed}/${checks.length} 通过`);
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((e) => {
  log(`致命错误：${e?.stack || e}`);
  process.exit(1);
});
