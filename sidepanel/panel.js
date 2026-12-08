import { getSettings, saveSettings } from '../src/settings.js';
import { BrowserAgent } from '../src/agent.js';

const $ = (id) => document.getElementById(id);
const els = {
  log: $('log'),
  empty: $('empty'),
  input: $('input'),
  run: $('btn-run'),
  stop: $('btn-stop'),
  meta: $('meta'),
  dot: $('dot'),
  model: $('model'),
  targetTitle: $('targetTitle'),
  targetUrl: $('targetUrl'),
  modal: $('modal'),
  modalImg: $('modal-img'),
  chips: $('chips'),
  settings: $('btn-settings'),
};

const state = {
  running: false,
  agent: null,
  startedAt: 0,
  step: 0,
  maxSteps: 0,
  usage: { prompt: 0, completion: 0 },
  live: null,
  timer: null,
  pinnedTabId: null,
};

const RESTRICTED = /^(chrome|edge|about|devtools|view-source|chrome-extension|edge-extension|extension):/i;

/* ------------------------------------------------------------------ 工具函数 */

function scrollToBottom(force = false) {
  const gap = els.log.scrollHeight - els.log.scrollTop - els.log.clientHeight;
  if (force || gap < 120) els.log.scrollTop = els.log.scrollHeight;
}

function hideEmpty() {
  if (els.empty && els.empty.isConnected) els.empty.remove();
}

function addBlock(className) {
  hideEmpty();
  const node = document.createElement('div');
  node.className = `block ${className}`;
  els.log.appendChild(node);
  scrollToBottom();
  return node;
}

function appendRichText(container, text) {
  const raw = String(text ?? '');
  const escaped = raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const html = escaped
    .replace(/```([\s\S]*?)```/g, (_, code) => `<pre class="code">${code.replace(/^\n/, '')}</pre>`)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
  container.innerHTML = html;
  const pres = container.querySelectorAll('pre.code');
  for (const pre of pres) pre.style.cssText = 'background:var(--bg-code);border-radius:6px;padding:8px;overflow:auto;font-size:11.5px;';
  const codes = container.querySelectorAll('code');
  for (const code of codes) code.style.cssText = 'background:var(--bg-code);border-radius:4px;padding:1px 4px;font-size:11.5px;';
}

function setDot(kind) {
  els.dot.className = 'dot' + (kind ? ` ${kind}` : '');
}

function fmtTokens(n) {
  if (!n) return '0';
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function updateMeta() {
  if (!state.running) {
    els.meta.textContent = '';
    return;
  }
  const secs = Math.round((Date.now() - state.startedAt) / 1000);
  const parts = [];
  if (state.maxSteps) parts.push(`第 ${state.step}/${state.maxSteps} 步`);
  const total = (state.usage.prompt || 0) + (state.usage.completion || 0);
  if (total) parts.push(`↑${fmtTokens(state.usage.prompt)} ↓${fmtTokens(state.usage.completion)}`);
  parts.push(`${secs}s`);
  els.meta.textContent = parts.join(' · ');
}

/* ------------------------------------------------------------------ 渲染 */

function addUser(text) {
  const node = addBlock('msg-user');
  node.textContent = text;
  scrollToBottom(true);
}

function setStatus(text) {
  if (!text) return;
  let node = els.log.querySelector('.msg-status[data-live="1"]');
  if (!node) {
    node = document.createElement('div');
    node.className = 'block msg-status';
    node.dataset.live = '1';
    hideEmpty();
    els.log.appendChild(node);
  }
  node.textContent = text;
  scrollToBottom();
}

function clearStatus() {
  const node = els.log.querySelector('.msg-status[data-live="1"]');
  if (node) node.remove();
}

function ensureReasoning() {
  const live = ensureLive();
  let details = live.wrap.querySelector('details.reasoning');
  if (!details) {
    details = document.createElement('details');
    details.className = 'reasoning';
    details.innerHTML = '<summary>思考过程</summary><div class="body"></div>';
    live.wrap.insertBefore(details, live.wrap.firstChild);
  }
  return details.querySelector('.body');
}

function ensureLive() {
  if (state.live?.wrap?.isConnected) return state.live;
  const wrap = document.createElement('div');
  wrap.className = 'block';
  const text = document.createElement('div');
  text.className = 'msg-assistant';
  const content = document.createTextNode('');
  const caret = document.createElement('span');
  caret.className = 'caret';
  text.append(content, caret);
  wrap.appendChild(text);
  hideEmpty();
  els.log.appendChild(wrap);
  state.live = { wrap, text, content, caret };
  scrollToBottom();
  return state.live;
}

function onDelta(ev) {
  if (ev.kind === 'reasoning') {
    const body = ensureReasoning();
    body.textContent += ev.piece;
    body.parentElement.open = false;
    return;
  }
  const live = ensureLive();
  live.content.data += ev.piece;
  scrollToBottom();
}

function onAssistant(ev) {
  clearStatus();
  const hasText = String(ev.text || '').trim().length > 0;
  const live = state.live?.wrap?.isConnected ? state.live : hasText ? ensureLive() : null;
  if (!live) {
    state.live = null;
    return;
  }
  if (hasText) appendRichText(live.text, ev.text);
  else live.text.textContent = '';
  live.caret.remove();
  if (ev.reasoning) {
    let details = live.wrap.querySelector('details.reasoning');
    if (!details) {
      details = document.createElement('details');
      details.className = 'reasoning';
      details.innerHTML = '<summary>思考过程</summary><div class="body"></div>';
      live.wrap.insertBefore(details, live.wrap.firstChild);
    }
    details.querySelector('.body').textContent = ev.reasoning;
  }
  if (!live.text.textContent.trim()) live.wrap.remove();
  state.live = null;
  scrollToBottom();
}

const ACTION_LABELS = {
  observe: '观察',
  read_text: '读正文',
  click: '点击',
  click_icon: '找图标',
  type: '输入',
  press: '按键',
  scroll: '滚动',
  navigate: '打开',
  history: '历史',
  select_option: '选择',
  open_tab: '新标签',
  switch_tab: '切换标签',
  close_tab: '关闭标签',
  wait: '等待',
  ask_user: '询问',
  done: '结束',
};

function describeArgs(name, args = {}) {
  switch (name) {
    case 'click':
      return args.ref != null ? `#${args.ref}` : `(${Math.round(args.x ?? 0)}, ${Math.round(args.y ?? 0)})`;
    case 'click_icon':
      return String(args.description ?? '').slice(0, 40);
    case 'type': {
      const t = String(args.text ?? '');
      return `«${t.length > 24 ? `${t.slice(0, 24)}…` : t}»${args.submit ? ' +回车' : ''}`;
    }
    case 'press':
      return String(args.key ?? '');
    case 'scroll':
      return `dy=${args.dy ?? 600}`;
    case 'navigate':
    case 'open_tab':
      return String(args.url ?? '');
    case 'history':
      return String(args.action ?? '');
    case 'select_option':
      return `${args.ref != null ? `#${args.ref}` : `(${args.x},${args.y})`} → «${args.text ?? ''}»`;
    case 'switch_tab':
    case 'close_tab':
      return `#${args.tab_id ?? ''}`;
    case 'wait':
      return `${args.ms ?? ''}ms`;
    case 'read_text':
      return args.selector ? String(args.selector) : '整页';
    case 'ask_user':
      return String(args.question ?? '').slice(0, 40);
    default:
      return '';
  }
}

function addAction(ev) {
  clearStatus();
  const node = addBlock('');
  const chip = document.createElement('div');
  chip.className = 'act';
  const tag = document.createElement('span');
  tag.className = 'tag';
  tag.textContent = ACTION_LABELS[ev.name] || ev.name;
  const args = document.createElement('span');
  args.className = 'args';
  args.textContent = describeArgs(ev.name, ev.args);
  chip.append(tag, args);
  node.appendChild(chip);
}

function addResult(ev) {
  if (ev.image) {
    const img = document.createElement('img');
    img.className = 'shot';
    img.src = ev.image;
    img.alt = `截图 ${ev.meta?.width || ''}×${ev.meta?.height || ''}`;
    img.addEventListener('click', () => openModal(ev.image, ev.meta?.scale || 1));
    const wrap = addBlock('');
    wrap.appendChild(img);
    if (ev.text) {
      const res = document.createElement('div');
      res.className = 'res';
      res.textContent = ev.text;
      wrap.appendChild(res);
      bindExpand(res);
    }
    return;
  }
  const text = String(ev.text || '').trim();
  if (!text) return;
  const res = document.createElement('div');
  res.className = `res${ev.ok === false ? ' fail' : ''}`;
  res.textContent = text;
  addBlock('').appendChild(res);
  bindExpand(res);
}

function bindExpand(node) {
  if (node.scrollHeight <= node.clientHeight + 6) return;
  const more = document.createElement('span');
  more.className = 'more';
  more.textContent = '展开';
  node.appendChild(more);
  node.addEventListener('click', () => {
    node.classList.toggle('expanded');
    more.textContent = node.classList.contains('expanded') ? '收起' : '展开';
  });
}

function addAsk(ev) {
  const node = addBlock('');
  const card = document.createElement('div');
  card.className = 'ask-card';
  const q = document.createElement('div');
  q.className = 'q';
  q.textContent = ev.kind === 'confirm' ? `⚠️ ${ev.question}` : `❓ ${ev.question}`;
  card.appendChild(q);

  const row = document.createElement('div');
  row.className = 'row';
  card.appendChild(row);

  const settle = (value, label) => {
    row.replaceChildren();
    const done = document.createElement('span');
    done.style.color = 'var(--fg-dim)';
    done.style.fontSize = '12px';
    done.textContent = label;
    row.appendChild(done);
    state.agent?.resolvePending(ev.id, value);
  };

  if (ev.kind === 'confirm') {
    const yes = document.createElement('button');
    yes.className = 'btn primary small';
    yes.textContent = '允许';
    yes.addEventListener('click', () => settle(true, '已允许'));
    const no = document.createElement('button');
    no.className = 'btn ghost small';
    no.textContent = '不允许';
    no.addEventListener('click', () => settle(false, '已拒绝'));
    row.append(yes, no);
  } else {
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = '输入回答后回车';
    const send = document.createElement('button');
    send.className = 'btn primary small';
    send.textContent = '提交';
    const submit = () => settle(input.value, `已回答：${input.value || '（空）'}`);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') submit();
    });
    send.addEventListener('click', submit);
    row.append(input, send);
    input.focus();
  }
  node.appendChild(card);
  scrollToBottom(true);
}

function addFinal(text) {
  clearStatus();
  const node = addBlock('msg-final');
  appendRichText(node, text);
  scrollToBottom(true);
}

function addError(message) {
  clearStatus();
  const node = addBlock('msg-error');
  node.textContent = message;
  scrollToBottom(true);
}

function openModal(src, scale = 1) {
  els.modalImg.src = src;
  els.modalImg.dataset.scale = String(scale || 1);
  els.modal.hidden = false;
  setModalHint('移动鼠标看坐标，点一下复制');
}

function setModalHint(text) {
  const hint = els.modal.querySelector('.modal-hint');
  if (hint) hint.textContent = text;
}

function coordFromEvent(e) {
  const rect = els.modalImg.getBoundingClientRect();
  if (!rect.width || !rect.height) return null;
  const scale = Number(els.modalImg.dataset.scale) || 1;
  const x = Math.round((((e.clientX - rect.left) / rect.width) * els.modalImg.naturalWidth) / scale);
  const y = Math.round((((e.clientY - rect.top) / rect.height) * els.modalImg.naturalHeight) / scale);
  return { x, y };
}

function addNote(text) {
  const node = addBlock('msg-status');
  node.textContent = text;
}

/* ------------------------------------------------------------------ 运行控制 */

function setRunning(running) {
  state.running = running;
  els.run.disabled = running;
  els.run.textContent = running ? '运行中…' : '开始';
  els.stop.hidden = !running;
  els.input.disabled = running;
  if (running) {
    state.startedAt = Date.now();
    setDot('busy');
    clearInterval(state.timer);
    state.timer = setInterval(updateMeta, 1000);
  } else {
    clearInterval(state.timer);
    state.timer = null;
    updateMeta();
  }
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

async function refreshTarget() {
  if (state.running) return;
  const tab = await activeTab();
  state.pinnedTabId = tab?.id ?? null;
  els.targetTitle.textContent = tab?.title || (tab ? '（无标题页面）' : '没有活动标签页');
  els.targetUrl.textContent = tab?.url || '';
  els.targetTitle.title = tab?.title || '';
  els.targetUrl.title = tab?.url || '';
}

async function run() {
  const task = els.input.value.trim();
  if (!task || state.running) return;

  const settings = await getSettings();
  if (!settings.apiKey) {
    addError('还没填 API Key。点右上角 ⚙ 打开设置页，填上 DeepSeek 的 Key。');
    return;
  }

  const tab = await activeTab();
  if (!tab?.id) {
    addError('找不到当前标签页。');
    return;
  }
  if (RESTRICTED.test(tab.url || '')) {
    addError('这个页面 Edge 不允许扩展操作（设置页 / 扩展商店 / 内部页）。先切到一个普通网页。');
    return;
  }

  state.usage = { prompt: 0, completion: 0 };
  state.step = 0;
  state.maxSteps = settings.maxSteps;
  state.live = null;
  state.pinnedTabId = tab.id;

  els.input.value = '';
  autosize();
  addUser(task);
  setRunning(true);
  setDot('busy');

  const agent = new BrowserAgent({ onEvent: handleEvent });
  state.agent = agent;
  try {
    await agent.start({ task, tabId: tab.id, settings });
  } catch (e) {
    addError(e?.message || String(e));
    setDot('error');
  } finally {
    state.agent = null;
    setRunning(false);
    state.live = null;
  }
}

function handleEvent(ev) {
  switch (ev.type) {
    case 'status':
      setStatus(ev.text);
      break;
    case 'step':
      state.step = ev.step;
      state.maxSteps = ev.max;
      updateMeta();
      break;
    case 'delta':
      onDelta(ev);
      break;
    case 'assistant':
      onAssistant(ev);
      break;
    case 'action':
      addAction(ev);
      break;
    case 'result':
      addResult(ev);
      break;
    case 'ask':
      addAsk(ev);
      break;
    case 'usage':
      state.usage = { prompt: ev.prompt, completion: ev.completion };
      updateMeta();
      break;
    case 'final':
      addFinal(ev.text);
      setDot('done');
      break;
    case 'error':
      addError(ev.message);
      setDot('error');
      break;
    case 'end':
      if (state.running) setRunning(false);
      break;
    default:
      break;
  }
}

async function stop() {
  if (!state.agent) return;
  setStatus('正在停止…');
  await state.agent.stop();
  setRunning(false);
  setDot('');
}

/* ------------------------------------------------------------------ 输入框 */

function autosize() {
  els.input.style.height = 'auto';
  els.input.style.height = `${Math.min(140, els.input.scrollHeight)}px`;
}

els.input.addEventListener('input', autosize);
els.input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    run();
  }
});
els.run.addEventListener('click', run);
els.stop.addEventListener('click', stop);
els.settings.addEventListener('click', () => chrome.runtime.openOptionsPage());
els.chips.addEventListener('click', (e) => {
  const chip = e.target.closest('.chip');
  if (!chip) return;
  els.input.value = chip.dataset.task || '';
  autosize();
  els.input.focus();
});
els.modalImg.addEventListener('mousemove', (e) => {
  const pt = coordFromEvent(e);
  if (pt) setModalHint(`坐标 (${pt.x}, ${pt.y}) · 点一下复制`);
});

els.modal.addEventListener('click', async (e) => {
  let note = '';
  if (e.target === els.modalImg) {
    const pt = coordFromEvent(e);
    if (pt) {
      try {
        await navigator.clipboard.writeText(`${pt.x}, ${pt.y}`);
        note = `已复制坐标 (${pt.x}, ${pt.y})。可以直接说「点 (${pt.x}, ${pt.y})」。`;
      } catch {
        note = `坐标是 (${pt.x}, ${pt.y})，复制失败了，手动抄一下。`;
      }
    }
  }
  els.modal.hidden = true;
  els.modalImg.src = '';
  if (note) addNote(note);
});

/* ------------------------------------------------------------------ 初始化 */

async function init() {
  const settings = await getSettings();
  fillModelSelect(settings);
  els.model.addEventListener('change', async () => {
    const [providerId, ...rest] = els.model.value.split('::');
    await saveSettings({ activeProviderId: providerId, activeModelId: rest.join('::') });
  });
  await refreshTarget();
  chrome.tabs.onActivated.addListener(refreshTarget);
  chrome.tabs.onUpdated.addListener((tabId, info) => {
    if (info.title || info.url) refreshTarget();
  });
  if (!settings.apiKey) {
    addError(`「${settings.providerLabel || '模型来源'}」还没填 API Key：点右上角 ⚙ 填上，再回来点「开始」。`);
  }
  els.input.focus();
}

function fillModelSelect(settings) {
  els.model.innerHTML = '';
  for (const provider of settings.providers || []) {
    if (!provider.models?.length) continue;
    const group = document.createElement('optgroup');
    group.label = provider.label || provider.baseUrl || '未命名来源';
    for (const model of provider.models) {
      const option = document.createElement('option');
      option.value = `${provider.id}::${model.id}`;
      option.textContent = `${model.label || model.id}${model.vision ? ' · 看图' : ' · 纯文字'}`;
      group.appendChild(option);
    }
    els.model.appendChild(group);
  }
  const value = `${settings.activeProviderId}::${settings.activeModelId}`;
  if ([...els.model.options].some((o) => o.value === value)) els.model.value = value;
}

init();
