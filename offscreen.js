// MCP 桥接的网络侧：对着本地 mcp/server.mjs 做长轮询。
// 放在 offscreen 文档里，是因为 MV3 的 service worker 会被回收，而这里要一直挂着连接。

let config = { enabled: false, port: 8766, token: '' };
let lastState = 'starting';
let started = false;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'bridge-config') {
    config = msg.config || config;
    return false;
  }
  if (msg?.type === 'bridge-ping') {
    sendResponse({ ok: true, state: lastState, port: config.port, enabled: config.enabled });
    return false;
  }
  return false;
});

async function pullConfig() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'bridge-get-config' });
    if (res?.config) config = res.config;
  } catch {
    /* service worker 可能刚睡醒，下次再拉 */
  }
}

async function pollOnce(base, query) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000);
  try {
    return await fetch(`${base}/poll${query}`, { signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function loop() {
  if (started) return;
  started = true;
  await pullConfig();

  for (;;) {
    if (!config.enabled) {
      lastState = 'disabled';
      await sleep(1500);
      await pullConfig();
      continue;
    }

    const base = `http://127.0.0.1:${config.port}`;
    const query = config.token ? `?token=${encodeURIComponent(config.token)}` : '';

    let res;
    try {
      res = await pollOnce(base, query);
    } catch {
      lastState = 'server-offline';
      await sleep(1500);
      await pullConfig();
      continue;
    }

    if (res.status === 204) {
      lastState = 'connected';
      continue;
    }
    if (!res.ok) {
      lastState = `http-${res.status}`;
      await sleep(1500);
      continue;
    }

    let cmd;
    try {
      cmd = await res.json();
    } catch {
      continue;
    }
    if (!cmd?.id) continue;
    lastState = 'connected';

    let result;
    try {
      result = await chrome.runtime.sendMessage({ type: 'bridge-exec', id: cmd.id, name: cmd.name, args: cmd.args });
    } catch (e) {
      result = { ok: false, text: `扩展内部错误：${e?.message || e}` };
    }
    if (!result) result = { ok: false, text: 'service worker 没有返回结果（可能刚被回收，重试一次看看）' };

    try {
      await fetch(`${base}/result${query}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: cmd.id, result }),
      });
    } catch {
      /* 结果送不回去就算了，MCP 那边会超时 */
    }
  }
}

loop();
