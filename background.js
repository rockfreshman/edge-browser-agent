import { runSelfTest } from './src/selftest.js';
import { getSettings } from './src/settings.js';
import { bridge } from './src/bridge.js';

const OFFSCREEN_PATH = 'offscreen.html';

const enablePanelOnActionClick = () => {
  try {
    chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true })?.catch?.(() => {});
  } catch {
    /* 老版本浏览器没有 sidePanel API */
  }
};

/* ------------------------------------------------------------------ MCP 桥接 */

async function hasOffscreen() {
  try {
    return (await chrome.offscreen?.hasDocument?.()) === true;
  } catch {
    return false;
  }
}

async function ensureOffscreen() {
  if (!chrome.offscreen) return false;
  if (await hasOffscreen()) return true;
  try {
    await chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ['WORKERS'],
      justification: 'MCP 桥接需要常驻长轮询；MV3 的 service worker 会被回收',
    });
    return true;
  } catch (e) {
    console.warn('[bridge] offscreen 创建失败', e);
    return false;
  }
}

async function stopOffscreen() {
  if (!(await hasOffscreen())) return;
  try {
    await chrome.offscreen.closeDocument();
  } catch {
    /* ignore */
  }
}

async function pushBridgeConfig() {
  const settings = await getSettings();
  try {
    await chrome.runtime.sendMessage({ type: 'bridge-config', config: settings.bridge });
  } catch {
    /* 没有 offscreen 文档时会报错，忽略 */
  }
}

async function applyBridge() {
  const settings = await getSettings();
  if (settings.bridge.enabled) {
    const ok = await ensureOffscreen();
    if (!ok) return { ok: false, error: 'offscreen 文档创建失败（浏览器版本太老？需要 Chromium 116+）' };
    await pushBridgeConfig();
    return { ok: true, enabled: true };
  }
  await pushBridgeConfig();
  await stopOffscreen();
  return { ok: true, enabled: false };
}

chrome.runtime.onInstalled.addListener(async (details) => {
  enablePanelOnActionClick();
  if (details.reason === 'install') {
    chrome.runtime.openOptionsPage();
  }
  const settings = await getSettings().catch(() => null);
  if (settings?.bridge?.enabled) applyBridge().catch(() => {});
});

chrome.runtime.onStartup?.addListener(async () => {
  enablePanelOnActionClick();
  const settings = await getSettings().catch(() => null);
  if (settings?.bridge?.enabled) applyBridge().catch(() => {});
});

chrome.action.onClicked.addListener(async (tab) => {
  enablePanelOnActionClick();
  try {
    if (tab?.windowId != null) await chrome.sidePanel.open({ windowId: tab.windowId });
  } catch {
    /* 打不开就让用户点扩展图标 */
  }
});

/* ------------------------------------------------------------------ 消息 */

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'selftest') {
    runSelfTest(msg.options || {})
      .then((report) => sendResponse({ ok: true, report }))
      .catch((e) => sendResponse({ ok: false, error: String(e?.stack || e) }));
    return true;
  }

  if (msg?.type === 'bridge-exec') {
    bridge
      .exec(msg.name, msg.args || {})
      .then((result) => sendResponse(result))
      .catch((e) => sendResponse({ ok: false, text: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === 'bridge-get-config') {
    getSettings()
      .then((settings) => sendResponse({ config: settings.bridge }))
      .catch(() => sendResponse({ config: { enabled: false, port: 8766, token: '' } }));
    return true;
  }

  if (msg?.type === 'bridge-apply') {
    applyBridge()
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === 'bridge-status') {
    getSettings()
      .then(async (settings) => {
        const tab = bridge.state?.currentTabId != null ? await chrome.tabs.get(bridge.state.currentTabId).catch(() => null) : null;
        sendResponse({
          enabled: settings.bridge.enabled,
          port: settings.bridge.port,
          attached: bridge.isAttached(),
          tabId: bridge.state?.currentTabId ?? null,
          tabTitle: tab?.title || '',
          tabUrl: tab?.url || '',
          lastActivity: bridge.lastActivity || 0,
          lastError: bridge.lastError || '',
        });
      })
      .catch((e) => sendResponse({ error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === 'bridge-disconnect') {
    bridge
      .detach()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  }

  if (msg?.type === 'open-options') {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  return false;
});

// 供 tests/e2e.mjs 在无头 Edge 里直接调用（仅在同源扩展上下文可达）。
globalThis.__browserAgentSelfTest = (options) => runSelfTest(options);
globalThis.__browserAgentSettings = () => getSettings();
