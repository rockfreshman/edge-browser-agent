import { getSettings, saveSettings, saveProviders, sanitizeProviders, PRESETS, DEFAULTS } from '../src/settings.js';
import { testConnection } from '../src/deepseek.js';

const $ = (id) => document.getElementById(id);

const state = { providers: [] };

/* ------------------------------------------------------------------ 小工具 */

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function field(labelText, control, hint) {
  const wrap = el('label', 'field');
  wrap.appendChild(el('span', 'label', labelText));
  wrap.appendChild(control);
  if (hint) wrap.appendChild(el('span', 'hint', hint));
  return wrap;
}

function textControl(value, onChange, placeholder) {
  const input = el('input');
  input.type = 'text';
  input.value = value || '';
  if (placeholder) input.placeholder = placeholder;
  input.addEventListener('input', () => onChange(input.value));
  const control = el('span', 'control');
  control.appendChild(input);
  return control;
}

function parseHeaders(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    if (!key) continue;
    out[key] = line.slice(idx + 1).trim();
  }
  return out;
}

function randomProviderId() {
  return `p-${Math.random().toString(36).slice(2, 8)}`;
}

function flash(message, kind = 'ok') {
  const node = $('saveState');
  node.textContent = message;
  node.className = `save-state ${kind}`;
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => {
    node.textContent = '';
    node.className = 'save-state';
  }, 2800);
}

/* ------------------------------------------------------------------ 渲染 */

function modelRow(provider, model) {
  const row = el('div', 'model-row');

  const id = el('input', 'm-id');
  id.value = model.id || '';
  id.placeholder = 'model id，例如 deepseek-v4.1-flash';
  id.addEventListener('input', () => {
    model.id = id.value.trim();
  });

  const label = el('input', 'm-label');
  label.value = model.label || '';
  label.placeholder = '显示名（可空）';
  label.addEventListener('input', () => {
    model.label = label.value;
  });

  const visionWrap = el('label', 'm-vision');
  const vision = el('input');
  vision.type = 'checkbox';
  vision.checked = model.vision === true;
  vision.addEventListener('change', () => {
    model.vision = vision.checked;
  });
  visionWrap.append(vision, el('span', '', '看图'));

  const test = el('button', 'mini', '测');
  test.type = 'button';
  test.title = '测连通性，并探测是否支持图片输入';

  const status = el('span', 'status', '');

  const remove = el('button', 'mini m-del', '×');
  remove.type = 'button';
  remove.title = '删除这个模型';
  remove.addEventListener('click', () => {
    provider.models = provider.models.filter((m) => m !== model);
    render();
  });

  test.addEventListener('click', () => runTest(provider, model, test, status, vision));

  row.append(id, label, visionWrap, test, remove, status);
  return row;
}

async function runTest(provider, model, button, statusEl, visionBox) {
  if (!model.id) {
    statusEl.textContent = '先填 model id';
    statusEl.className = 'status err';
    return;
  }
  if (!provider.apiKey) {
    statusEl.textContent = '先填 API Key';
    statusEl.className = 'status err';
    return;
  }
  const cfg = {
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
    model: model.id,
    headers: provider.headers,
    sendThinking: provider.sendThinking,
  };
  button.disabled = true;
  statusEl.className = 'status';
  statusEl.textContent = '测试中…';
  try {
    const text = await testConnection(cfg, { vision: false });
    let line = `✅ 文字通（${text.ms}ms）`;
    let visionOk = false;
    try {
      const vis = await testConnection(cfg, { vision: true });
      visionOk = /红|red|玫瑰|pink|粉/i.test(vis.content);
      line += visionOk ? ' · ✅ 能看图' : ` · ❌ 看图不通（模型回：${String(vis.content || '').slice(0, 20) || '空'}）`;
    } catch (e) {
      line += ` · ❌ 看图不通（${String(e?.message || e).slice(0, 70)}）`;
    }
    model.vision = visionOk;
    if (visionBox) visionBox.checked = visionOk;
    statusEl.textContent = line;
    statusEl.className = `status ${visionOk ? 'ok' : 'warn'}`;
  } catch (e) {
    statusEl.textContent = `❌ ${String(e?.message || e)}`;
    statusEl.className = 'status err';
  } finally {
    button.disabled = false;
  }
}

function providerCard(provider) {
  const card = el('div', 'provider');

  const head = el('div', 'provider-head');
  const label = el('input', 'p-label');
  label.type = 'text';
  label.value = provider.label || '';
  label.placeholder = '来源名称，例如 OpenCode Go';
  label.addEventListener('input', () => {
    provider.label = label.value;
  });
  const remove = el('button', 'mini p-del', '删除来源');
  remove.type = 'button';
  remove.addEventListener('click', () => {
    if (!confirm(`删除来源「${provider.label || '未命名'}」？`)) return;
    state.providers = state.providers.filter((p) => p !== provider);
    render();
  });
  head.append(label, remove);
  card.appendChild(head);

  card.appendChild(
    field(
      'Base URL',
      textControl(
        provider.baseUrl,
        (v) => {
          provider.baseUrl = v;
        },
        'https://api.deepseek.com',
      ),
      '填到 /v1 或根路径都行，插件自己拼 /chat/completions。',
    ),
  );

  const keyInput = el('input');
  keyInput.type = 'password';
  keyInput.value = provider.apiKey || '';
  keyInput.placeholder = 'sk-… / oc_sk_…';
  keyInput.addEventListener('input', () => {
    provider.apiKey = keyInput.value;
  });
  const eye = el('button', 'mini', '显示');
  eye.type = 'button';
  eye.addEventListener('click', () => {
    keyInput.type = keyInput.type === 'password' ? 'text' : 'password';
    eye.textContent = keyInput.type === 'password' ? '显示' : '隐藏';
  });
  const keyControl = el('span', 'control');
  keyControl.append(keyInput, eye);
  card.appendChild(field('API Key', keyControl, '只存本机 chrome.storage.local，不参与账号同步。'));

  const headersText = Object.entries(provider.headers || {})
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  const headersArea = el('textarea');
  headersArea.rows = 2;
  headersArea.value = headersText;
  headersArea.placeholder = 'x-opencode-session: ';
  headersArea.addEventListener('input', () => {
    provider.headers = parseHeaders(headersArea.value);
  });
  const headersControl = el('span', 'control');
  headersControl.appendChild(headersArea);
  card.appendChild(
    field('额外 Header', headersControl, '每行 Name: value。值留空 = 每次运行自动生成（OpenCode 网关必须带 x-opencode-session）。'),
  );

  const thinkBox = el('input');
  thinkBox.type = 'checkbox';
  thinkBox.checked = provider.sendThinking === true;
  thinkBox.addEventListener('change', () => {
    provider.sendThinking = thinkBox.checked;
  });
  const thinkControl = el('span', 'control inline');
  thinkControl.append(thinkBox, el('span', 'inline-text', '发送 thinking / reasoning_effort'));
  card.appendChild(field('额外参数', thinkControl, '只有 DeepSeek 官方认这两个参数；别的网关请保持不勾，否则可能 400。'));

  const models = el('div', 'models');
  models.appendChild(el('div', 'models-head', '模型'));
  const rows = el('div', 'model-rows');
  for (const model of provider.models) rows.appendChild(modelRow(provider, model));
  models.appendChild(rows);
  const addModel = el('button', 'mini', '+ 模型');
  addModel.type = 'button';
  addModel.addEventListener('click', () => {
    provider.models.push({ id: '', label: '', vision: false });
    render();
  });
  models.appendChild(addModel);
  card.appendChild(models);

  return card;
}

function render() {
  const box = $('providers');
  if (!state.providers.length) {
    box.replaceChildren(el('p', 'dim', '还没有任何来源。点上面的「+ DeepSeek」或「+ OpenCode Go」加一个。'));
    return;
  }
  box.replaceChildren(...state.providers.map(providerCard));
}

async function updateActiveInfo() {
  const settings = await getSettings();
  const provider = settings.providers.find((p) => p.id === settings.activeProviderId);
  const model = provider?.models.find((m) => m.id === settings.activeModelId);
  $('activeInfo').textContent = provider ? `${provider.label} / ${model?.label || model?.id || '（无模型）'}` : '（未配置）';
}

/* ------------------------------------------------------------------ 表单 */

function fillScalars(settings) {
  $('maxSteps').value = settings.maxSteps;
  $('showOutline').checked = settings.showOutline;
  $('drawGrid').checked = settings.drawGrid;
  $('confirmRisky').checked = settings.confirmRisky;
  $('background').checked = settings.background === true;
  $('settleMs').value = settings.settleMs;
  $('thinking').checked = settings.thinking;
  $('thinkingEffort').value = settings.thinkingEffort;
}

/* ------------------------------------------------------------------ MCP 桥接 */

function localPath(rel) {
  const url = new URL(chrome.runtime.getURL(rel));
  let p = decodeURIComponent(url.pathname);
  if (/^\/[A-Za-z]:/.test(p)) p = p.slice(1).replace(/\//g, '\\');
  return p;
}

function bridgeCommand() {
  const port = Number($('bridgePort').value) || 8766;
  const token = $('bridgeToken').value.trim();
  const file = localPath('mcp/server.mjs');
  return `node "${file}" --port ${port}${token ? ` --token ${token}` : ''}`;
}

function updateBridgeCmd() {
  $('bridgeCmd').textContent = bridgeCommand();
}

function fillBridge(bridge) {
  $('bridgeEnabled').checked = bridge?.enabled === true;
  $('bridgePort').value = bridge?.port || 8766;
  $('bridgeToken').value = bridge?.token || '';
  updateBridgeCmd();
}

async function refreshBridgeStatus() {
  const node = $('bridgeState');
  const info = await chrome.runtime.sendMessage({ type: 'bridge-status' }).catch(() => null);
  if (!info || info.error) {
    node.textContent = '读不到扩展状态';
    node.className = 'bridge-state';
    return;
  }
  const bits = [info.enabled ? '扩展：已启用' : '扩展：未启用'];
  if (info.attached) bits.push(`已接管 #${info.tabId}「${String(info.tabTitle || '').slice(0, 18)}」`);
  else bits.push('未接管标签页');

  let online = false;
  try {
    const port = Number($('bridgePort').value) || 8766;
    const res = await fetch(`http://127.0.0.1:${port}/health`, { cache: 'no-store', signal: AbortSignal.timeout(1500) });
    const json = await res.json();
    online = !!json.ok;
    bits.push(json.connected ? 'server：在线，扩展已连上' : 'server：在线，等扩展连过来');
  } catch {
    bits.push('server：没起来（由 MCP 客户端拉起）');
  }
  node.textContent = bits.join('；');
  node.className = `bridge-state ${info.enabled && online ? 'ok' : ''}`;
}

async function save() {
  const before = state.providers.length;
  state.providers = sanitizeProviders(state.providers);
  await saveProviders(state.providers);
  const bridge = {
    enabled: $('bridgeEnabled').checked,
    port: Math.min(65535, Math.max(1024, Number($('bridgePort').value) || 8766)),
    token: $('bridgeToken').value.trim(),
  };
  await saveSettings({
    maxSteps: Number($('maxSteps').value) || DEFAULTS.maxSteps,
    showOutline: $('showOutline').checked,
    drawGrid: $('drawGrid').checked,
    confirmRisky: $('confirmRisky').checked,
    background: $('background').checked,
    settleMs: Number($('settleMs').value) || 0,
    thinking: $('thinking').checked,
    thinkingEffort: $('thinkingEffort').value,
    bridge,
  });
  await chrome.runtime.sendMessage({ type: 'bridge-apply' }).catch(() => {});
  await refreshBridgeStatus();
  render();
  await updateActiveInfo();
  if (state.providers.length !== before) flash('已保存（有来源因为没填模型被跳过）', 'err');
  else flash('已保存');
}

function addProvider(template) {
  const provider = template
    ? template()
    : {
        id: randomProviderId(),
        label: '新来源',
        baseUrl: '',
        apiKey: '',
        protocol: 'openai',
        sendThinking: false,
        headers: {},
        models: [{ id: '', label: '', vision: false }],
      };
  // 同名 id 会互相覆盖，换个新的
  if (state.providers.some((p) => p.id === provider.id)) provider.id = randomProviderId();
  state.providers.push(provider);
  render();
}

/* ------------------------------------------------------------------ 事件 */

$('save').addEventListener('click', save);
$('addBlank').addEventListener('click', () => addProvider(null));
$('addDeepseek').addEventListener('click', () => addProvider(PRESETS.deepseek));
$('addOpencode').addEventListener('click', () => addProvider(PRESETS['opencode-go']));

$('genToken').addEventListener('click', () => {
  $('bridgeToken').value = (crypto.randomUUID?.() || String(Math.random())).replace(/-/g, '').slice(0, 16);
  updateBridgeCmd();
});
$('bridgePort').addEventListener('input', updateBridgeCmd);
$('bridgeToken').addEventListener('input', updateBridgeCmd);
$('refreshBridge').addEventListener('click', refreshBridgeStatus);
$('copyCmd').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(bridgeCommand());
    flash('启动命令已复制');
  } catch {
    flash('复制失败，手动选中复制', 'err');
  }
});

$('reset').addEventListener('click', async () => {
  if (!confirm('恢复默认？所有 API Key 和自定义来源都会被清掉。')) return;
  await chrome.storage.local.clear();
  const settings = await getSettings();
  state.providers = settings.providers;
  fillScalars(settings);
  fillBridge(settings.bridge);
  render();
  await updateActiveInfo();
  flash('已恢复默认');
});

$('openBing').addEventListener('click', () => {
  chrome.tabs.create({ url: 'https://www.bing.com' });
});

$('openPanel').addEventListener('click', async () => {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab?.id) return;
  try {
    await chrome.sidePanel.open({ tabId: tab.id });
    window.close();
  } catch (e) {
    alert(`打不开侧边栏：${e?.message || e}\n可以直接点工具栏上的扩展图标。`);
  }
});

document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    save();
  }
});

(async () => {
  const settings = await getSettings();
  state.providers = settings.providers.map((p) => JSON.parse(JSON.stringify(p)));
  fillScalars(settings);
  fillBridge(settings.bridge);
  render();
  await updateActiveInfo();
  refreshBridgeStatus();
})();
