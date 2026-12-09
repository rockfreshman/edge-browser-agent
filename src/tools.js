// 工具定义 + 执行。所有「动作」都是真实的 CDP 输入事件，没有 element.click() 这种模拟点击。

import { captureViewport, cropImage } from './capture.js';
import { parseKeyCombo, charKeyEvent } from './keys.js';
import { locateIcon, verifyIcon, bboxToPixels } from './vision.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export const RISKY_PATTERNS = [
  /支付|付款|购买|下单|提交订单|确认订单|转账|汇款|提现|充值|删除|注销|解绑|退订|停止服务/i,
  /\b(buy|purchase|pay|checkout|place order|delete|remove|transfer|subscribe)\b/i,
];

const ELEMENT_LIMIT = 140;

export const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'observe',
      description:
        '看当前页面：返回一张截图 + 可交互元素清单（带 #编号 和中心坐标）+ 页面概况。每次动手之前先调用它；做完一个动作想确认效果时也调用它。',
      parameters: { type: 'object', properties: { note: { type: 'string', description: '可选：这次想重点看什么' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_text',
      description: '只读取页面文字（不返回截图），用于大量阅读正文、搜索结果、条款。比截图省 token。',
      parameters: {
        type: 'object',
        properties: {
          max_chars: { type: 'integer', description: '最多返回多少字符，默认 8000', minimum: 500, maximum: 40000 },
          selector: { type: 'string', description: '可选 CSS 选择器，只在指定区域内取文字' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description: '在页面上真实点击（鼠标按下+抬起）。优先用 observe 清单里的 ref 编号；没有编号时给 x/y 或相对位置 x_pct/y_pct。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'integer', description: 'observe 清单里的 #编号，最可靠' },
          x: { type: 'number', description: '视口内横坐标（CSS 像素）' },
          y: { type: 'number', description: '视口内纵坐标（CSS 像素）' },
          x_pct: { type: 'number', description: '相对横坐标 0~1（左 0、右 1），窗口大小变了也不会错' },
          y_pct: { type: 'number', description: '相对纵坐标 0~1（上 0、下 1）' },
          count: { type: 'integer', enum: [1, 2], description: '点击次数，2 为双击' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click_icon',
      description:
        '按「长什么样」去点一个图标或小目标，比如「右上角蓝色的分享箭头」「搜索框左边的放大镜」。它会先在截图里定位、把那一小块放大确认，再点击。元素清单里没有名字/没有 ref 的图标（canvas、纯图片按钮、图标按钮）用它。',
      parameters: {
        type: 'object',
        properties: {
          description: { type: 'string', description: '目标长什么样 + 大概在哪个方位，越具体越准' },
        },
        required: ['description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type',
      description: '向当前焦点输入文本（会触发真实键盘事件）。如果给了 ref 或 x/y，会先点一下那个位置再输入。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要输入的文字' },
          ref: { type: 'integer', description: '可选：先点击这个编号的输入框' },
          x: { type: 'number', description: '可选：先点击这个坐标' },
          y: { type: 'number' },
          submit: { type: 'boolean', description: '输入完后按回车' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'press',
      description: '按一个键或组合键：Enter / Tab / Escape / Backspace / ArrowDown / PageDown / Ctrl+A / Ctrl+Enter 等。',
      parameters: {
        type: 'object',
        properties: { key: { type: 'string', description: '键名或组合，如 "Enter"、"Ctrl+A"' } },
        required: ['key'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description: '在页面上滚动。dy 正数向下、负数向上（单位约等于像素）。默认在视口中央滚动。',
      parameters: {
        type: 'object',
        properties: {
          dy: { type: 'number', description: '纵向滚动量，常用 600 或 -600' },
          dx: { type: 'number', description: '横向滚动量' },
          x: { type: 'number', description: '可选：在哪个横坐标处滚' },
          y: { type: 'number', description: '可选：在哪个纵坐标处滚' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'navigate',
      description: '让当前标签页打开一个网址（http/https）。',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: '完整网址或以域名开头的网址' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'history',
      description: '浏览器前进 / 后退 / 刷新。',
      parameters: {
        type: 'object',
        properties: { action: { type: 'string', enum: ['back', 'forward', 'reload'] } },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'select_option',
      description: '处理网页原生的 <select> 下拉框（这种下拉菜单在截图里看不到，也无法用鼠标点中）。按可见文字选择选项。',
      parameters: {
        type: 'object',
        properties: {
          ref: { type: 'integer', description: 'observe 清单里的 #编号' },
          x: { type: 'number' },
          y: { type: 'number' },
          text: { type: 'string', description: '选项的可见文字（或值）' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_tab',
      description: '新开一个标签页并切换过去（例如从搜索结果里打开一个新页面）。',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: '要打开的网址' }, active: { type: 'boolean', description: '是否切换过去，默认 true' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'switch_tab',
      description: '切换到已经打开的其他标签页（编号见 observe 返回的标签页列表）。',
      parameters: {
        type: 'object',
        properties: { tab_id: { type: 'integer', description: '标签页 id' } },
        required: ['tab_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'close_tab',
      description: '关闭一个标签页。',
      parameters: {
        type: 'object',
        properties: { tab_id: { type: 'integer', description: '标签页 id' } },
        required: ['tab_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait',
      description: '等待一段时间（用于等页面加载、等动画、等请求返回）。',
      parameters: {
        type: 'object',
        properties: { ms: { type: 'integer', description: '毫秒，100 ~ 10000', minimum: 100, maximum: 10000 } },
        required: ['ms'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'ask_user',
      description: '需要人来处理时（登录、验证码、二次确认、拿不准的选项），向用户提问并等待回答。',
      parameters: {
        type: 'object',
        properties: { question: { type: 'string', description: '要问用户的话，说清楚现在卡在哪' } },
        required: ['question'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'done',
      description: '任务结束（成功或确认无法完成）时调用。summary 写清楚做了什么、结果是什么。',
      parameters: {
        type: 'object',
        properties: { summary: { type: 'string', description: '给用户的最终答复' } },
        required: ['summary'],
      },
    },
  },
];

export function normalizeUrl(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new Error('url 是空的');
  let url;
  try {
    url = new URL(raw);
  } catch {
    if (/^[\w-]+(\.[\w-]+)+([/?#].*)?$/.test(raw)) url = new URL(`https://${raw}`);
    else throw new Error(`看不懂这个网址：${raw}`);
  }
  if (!/^https?:$/.test(url.protocol)) throw new Error(`只允许 http/https，不能打开 ${url.protocol}`);
  return url.toString();
}

export function isRiskyText(text) {
  const s = String(text || '');
  return RISKY_PATTERNS.some((re) => re.test(s));
}

function resolvePoint(ctx, args) {
  if (args.ref != null) {
    const ref = Number(args.ref);
    const item = ctx.state.refs?.get(ref);
    if (!item) throw new Error(`ref #${args.ref} 不在最近一次 observe 的元素清单里，请重新 observe 再点`);
    return { x: item.x, y: item.y, label: `#${ref} ${item.tag}「${item.text || ''}」` };
  }

  const info = ctx.state.info || {};
  const vw = info.innerWidth || 0;
  const vh = info.innerHeight || 0;

  if (args.x_pct != null || args.y_pct != null) {
    if (!vw || !vh) throw new Error('还不知道视口大小，先 observe 一次');
    const px = Math.min(1, Math.max(0, Number(args.x_pct) ?? 0.5));
    const py = Math.min(1, Math.max(0, Number(args.y_pct) ?? 0.5));
    return { x: Math.round(px * (vw - 1)), y: Math.round(py * (vh - 1)), label: `(${Math.round(px * 100)}%, ${Math.round(py * 100)}%)` };
  }

  const x = Number(args.x);
  const y = Number(args.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('要么给 ref，要么给 x/y，要么给 x_pct/y_pct');
  const scale = ctx.state.shotScale || 1;
  let cx = x / scale;
  let cy = y / scale;
  let note = '';
  if (vw > 0 && vh > 0) {
    if (cx < 0 || cy < 0 || cx >= vw || cy >= vh) {
      note = `（注意：(${x}, ${y}) 超出视口 ${vw}×${vh}，已夹到边界；可能需要先 scroll）`;
      cx = Math.min(vw - 1, Math.max(0, cx));
      cy = Math.min(vh - 1, Math.max(0, cy));
    }
  }
  return { x: Math.round(cx), y: Math.round(cy), label: `(${Math.round(cx)}, ${Math.round(cy)})`, note };
}

/** 危险动作闸门：点之前命中检测一下，命中「支付/删除…」就找人确认。 */
async function guardRiskyClick(ctx, x, y) {
  if (!ctx.settings.confirmRisky) return true;
  const hit = await ctx.page.hitTest(x, y).catch(() => null);
  if (!hit) return true;
  const hay = `${hit.text || ''} ${hit.href || ''}`;
  if (!isRiskyText(hay)) return true;
  return ctx.confirm(`即将点击「${(hit.text || hit.tag).slice(0, 40)}」，这个操作可能造成不可撤销的后果。允许吗？`);
}

async function clickAt(ctx, x, y, clicks = 1) {
  await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 });
  if (clicks === 2) {
    await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(40);
    await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 });
    await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 2 });
  } else {
    await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
    await ctx.cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
  }
}

async function settle(ctx, { minMs, maxMs = 5000 } = {}) {
  const min = minMs ?? ctx.settings.settleMs ?? 400;
  const started = Date.now();
  await sleep(120);
  for (;;) {
    let info = null;
    try {
      info = await ctx.page.info();
    } catch {
      return;
    }
    if (info) ctx.state.info = info;
    const elapsed = Date.now() - started;
    if (info?.readyState === 'complete' && elapsed >= min) return;
    if (elapsed >= maxMs) return;
    await sleep(150);
  }
}

async function briefState(ctx) {
  try {
    const info = await ctx.page.info();
    ctx.state.info = info;
    const title = info.title || '(无标题)';
    return `当前页：${title}｜${info.url}｜${info.readyState}`;
  } catch {
    return '当前页状态未知';
  }
}

function formatElementLine(item) {
  const parts = [`#${item.i}`, item.tag + (item.type ? `[${item.type}]` : '')];
  if (item.icon) parts.push('⟡图标');
  if (item.text) parts.push(`"${item.text}"`);
  parts.push(`@(${item.x},${item.y})`);
  parts.push(`${item.w}×${item.h}`);
  if (item.href) parts.push(`→ ${item.href}`);
  if (item.checked != null) parts.push(item.checked ? '[已勾选]' : '[未勾选]');
  if (item.selected) parts.push(`[已选: ${item.selected}]`);
  if (item.disabled) parts.push('[禁用]');
  return parts.join(' ');
}

function formatObservation(info, shot, outline, tabs, { shotError = '' } = {}) {
  const lines = [];
  if (tabs?.length) {
    const shown = tabs.slice(0, 8).map((t) => `${t.active ? '*' : ''}${t.id} "${(t.title || '').slice(0, 28)}"`);
    lines.push(`【标签页】${tabs.length} 个：${shown.join('  |  ')}`);
  }
  lines.push(`【页面】${info.title || '(无标题)'}`);
  lines.push(`【地址】${info.url}`);
  const scaleNote = shot && shot.scale !== 1 ? `（截图缩放到 ${shot.width}×${shot.height}，点击坐标按这个尺寸给）` : '';
  lines.push(
    `【视口】${info.innerWidth}×${info.innerHeight} 滚动 (${info.scrollX},${info.scrollY})/文档高 ${info.docHeight} 状态 ${info.readyState}${scaleNote}`,
  );
  if (!shot) {
    lines.push(
      `【截图】这一轮没有画面${shotError ? `（${shotError}）` : ''}：标签页在后台。可以继续用元素清单和 read_text；要看画面就把这个标签页切回前台再 observe。`,
    );
  }
  if (info.focus) {
    lines.push(`【焦点】${info.focus.tag}${info.focus.type ? `[${info.focus.type}]` : ''} "${info.focus.name}"${info.focus.value ? ` = "${info.focus.value}"` : ''}`);
  }
  if (outline) {
    lines.push(`【可交互元素】${outline.items.length} 个（页面共 ${outline.total} 个候选${outline.truncated ? '，只列了前一部分' : ''}）`);
    for (const item of outline.items) lines.push(formatElementLine(item));
    if (!outline.items.length) lines.push('（视口里没有可交互元素，可能是纯文本页或用 iframe/canvas 的页面）');
  }
  return lines.join('\n');
}

async function currentTabs() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  return tabs
    .filter((t) => t.id != null)
    .map((t) => ({ id: t.id, title: t.title || '', url: t.url || '', active: !!t.active }));
}

// 后台标签页在无头/最小化窗口里可能不产帧，Page.captureScreenshot 会一直挂着。
// 截图前把目标标签页放到前台。
async function ensureFrontTab(ctx) {
  // 后台模式：用户可能正在别的标签页上工作，绝不把他切回来。
  if (ctx.settings?.background) return;
  const tabId = ctx.state.currentTabId;
  if (tabId == null || typeof chrome === 'undefined' || !chrome.tabs?.update) return;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab && !tab.active) {
      await chrome.tabs.update(tabId, { active: true });
      await sleep(150);
    }
  } catch {
    /* 标签页可能已经关掉 */
  }
}

async function toolObserve(ctx) {
  await ensureFrontTab(ctx);
  const info = await ctx.page.info();
  ctx.state.info = info;
  let shot = null;
  let shotError = '';
  try {
    shot = await captureViewport(ctx.cdp, {
      maxWidth: 2560,
      grid: ctx.settings.drawGrid,
      // 后台模式别让截图挂太久：拿不到就降级成纯文字观察。
      timeoutMs: ctx.settings.background ? 6000 : 30000,
    });
    ctx.state.shotScale = shot.scale;
  } catch (e) {
    if (!ctx.settings?.background) throw e;
    shot = null;
    shotError = String(e?.message || e);
  }
  let outline = null;
  if (ctx.settings.showOutline) {
    outline = await ctx.page.outline(ELEMENT_LIMIT);
    ctx.state.refs = new Map(outline.items.map((it) => [it.i, it]));
  } else {
    ctx.state.refs = new Map();
  }
  const tabs = await currentTabs().catch(() => []);
  return {
    ok: true,
    text: formatObservation(info, shot, outline, tabs, { shotError }),
    image: shot?.dataUrl,
    meta: {
      width: shot?.width || 0,
      height: shot?.height || 0,
      scale: shot?.scale || 1,
      elements: outline?.items.length || 0,
      background: ctx.settings.background === true,
    },
  };
}

async function toolClick(ctx, args) {
  const pt = resolvePoint(ctx, args);
  if (!(await guardRiskyClick(ctx, pt.x, pt.y))) {
    return { ok: false, text: '用户拒绝了这次点击。请理解意图后换一种方式，或直接问用户。' };
  }
  await clickAt(ctx, pt.x, pt.y, args.count === 2 ? 2 : 1);
  await sleep(60);
  await settle(ctx);
  return { ok: true, text: `已点击 ${pt.label}${pt.note || ''}。${await briefState(ctx)}` };
}

/**
 * 按外观找图标并点击：定位 → 裁剪放大 → 模型确认 → 点中心。
 * 比让模型直接报坐标准，因为最后一下是在放大图上确认过的。
 */
async function toolClickIcon(ctx, args) {
  const description = String(args.description || '').trim();
  if (!description) throw new Error('description 不能为空：说清楚要找的图标长什么样');

  await ensureFrontTab(ctx);
  const info = await ctx.page.info();
  ctx.state.info = info;
  let shot = null;
  try {
    shot = await captureViewport(ctx.cdp, {
      maxWidth: 2560,
      grid: false,
      timeoutMs: ctx.settings.background ? 6000 : 30000,
    });
  } catch (e) {
    if (!ctx.settings?.background) throw e;
    return {
      ok: false,
      text: '后台标签页拿不到截图，click_icon 用不了。可以改用 observe 清单里的 ref 直接点，或者把这个标签页切回前台再试。',
    };
  }
  ctx.state.shotScale = shot.scale;

  let feedback = null;
  let lastCrop = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const bbox = await locateIcon({ settings: ctx.settings, shot, description, signal: ctx.signal, feedback });
    if (!bbox) {
      return {
        ok: false,
        text: `没能在截图里定位到「${description}」。换个说法（方位 + 颜色 + 形状），或者用 observe 里的 ref 直接点。`,
      };
    }
    const px = bboxToPixels(bbox, shot.width, shot.height);
    if (!px) {
      feedback = { x: Math.round(bbox.x * shot.width), y: Math.round(bbox.y * shot.height) };
      continue;
    }

    const crop = await cropImage(shot.dataUrl, px, {
      padding: Math.max(12, Math.round(px.w * 0.8)),
      scale: 4,
      maxSide: 640,
    });
    lastCrop = crop;

    const confirmed = await verifyIcon({ settings: ctx.settings, cropDataUrl: crop.dataUrl, description, signal: ctx.signal });
    if (!confirmed) {
      feedback = {
        x: Math.round((px.x + px.w / 2) / shot.scale),
        y: Math.round((px.y + px.h / 2) / shot.scale),
      };
      continue;
    }

    const cx = Math.round((px.x + px.w / 2) / shot.scale);
    const cy = Math.round((px.y + px.h / 2) / shot.scale);
    if (!(await guardRiskyClick(ctx, cx, cy))) {
      return { ok: false, text: '用户拒绝了这次点击（目标看着像会造成不可逆后果的按钮），没有点。', image: crop.dataUrl };
    }

    await clickAt(ctx, cx, cy, 1);
    await sleep(60);
    await settle(ctx);
    return {
      ok: true,
      text: `已点击「${description}」→ (${cx}, ${cy})，定位框约 ${Math.round(px.w / shot.scale)}×${Math.round(px.h / shot.scale)}。${await briefState(ctx)}`,
      image: crop.dataUrl,
    };
  }

  return {
    ok: false,
    text: `定位到了候选位置，但放大确认不是「${description}」，所以没有点。描述得再具体一点（方位 + 颜色 + 形状）会更准。`,
    image: lastCrop?.dataUrl,
  };
}

async function typeText(ctx, text) {
  if (!text) return;
  const asciiOnly = /^[\x20-\x7e]*$/.test(text);
  if (asciiOnly && text.length <= 80) {
    for (const ch of text) {
      const ev = charKeyEvent(ch);
      if (!ev) {
        await ctx.cdp.send('Input.insertText', { text: ch });
        continue;
      }
      await ctx.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown',
        key: ev.key,
        code: ev.code,
        modifiers: ev.modifiers,
        text: ev.text,
        unmodifiedText: ev.text,
        windowsVirtualKeyCode: ev.vk,
        nativeVirtualKeyCode: ev.vk,
      });
      await ctx.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp',
        key: ev.key,
        code: ev.code,
        modifiers: ev.modifiers,
        windowsVirtualKeyCode: ev.vk,
        nativeVirtualKeyCode: ev.vk,
      });
    }
  } else {
    await ctx.cdp.send('Input.insertText', { text });
  }
}

async function pressKey(ctx, spec) {
  const ev = parseKeyCombo(spec);
  if (!ev) throw new Error(`不认识这个按键：${spec}`);
  const base = {
    key: ev.key,
    code: ev.code,
    modifiers: ev.modifiers,
    windowsVirtualKeyCode: ev.vk,
    nativeVirtualKeyCode: ev.vk,
  };
  if (ev.text) {
    await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...base, text: ev.text, unmodifiedText: ev.text });
  } else {
    await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
  }
  await ctx.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
}

async function toolType(ctx, args) {
  const text = String(args.text ?? '');
  let where = '';
  if (args.ref != null || (args.x != null && args.y != null)) {
    const pt = resolvePoint(ctx, args);
    await clickAt(ctx, pt.x, pt.y, 1);
    where = `（先点了 ${pt.label}）`;
    await sleep(80);
  }
  await typeText(ctx, text);
  await sleep(60);
  if (args.submit) {
    await pressKey(ctx, 'Enter');
    await settle(ctx);
  }
  const preview = text.length > 40 ? `${text.slice(0, 40)}…` : text;
  return { ok: true, text: `已输入 "${preview}"${where}${args.submit ? ' 并回车' : ''}。${await briefState(ctx)}` };
}

async function toolPress(ctx, args) {
  const spec = String(args.key || '');
  await pressKey(ctx, spec);
  await sleep(80);
  await settle(ctx, { minMs: 250 });
  return { ok: true, text: `已按 ${spec}。${await briefState(ctx)}` };
}

async function toolScroll(ctx, args) {
  const info = ctx.state.info || (await ctx.page.info());
  ctx.state.info = info;
  const dy = Number.isFinite(Number(args.dy)) ? Number(args.dy) : 600;
  const dx = Number.isFinite(Number(args.dx)) ? Number(args.dx) : 0;
  const x = Number.isFinite(Number(args.x)) ? Number(args.x) : Math.round(info.innerWidth / 2);
  const y = Number.isFinite(Number(args.y)) ? Number(args.y) : Math.round(info.innerHeight / 2);
  await ctx.cdp.send('Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: dx,
    deltaY: dy,
    pointerType: 'mouse',
  });
  await sleep(320);
  await settle(ctx, { minMs: 250, maxMs: 3000 });
  const after = await ctx.page.info();
  ctx.state.info = after;
  return { ok: true, text: `已滚动 (${dx}, ${dy})，现在滚动位置 (${after.scrollX}, ${after.scrollY})。` };
}

async function toolNavigate(ctx, args) {
  const url = normalizeUrl(args.url);
  await ctx.navigate(url);
  return { ok: true, text: `已打开 ${url}。${await briefState(ctx)}` };
}

async function toolHistory(ctx, args) {
  const action = String(args.action || '');
  if (action === 'reload') {
    const loaded = ctx.cdp.once('Page.loadEventFired', 15000);
    await ctx.cdp.send('Page.reload', { ignoreCache: false });
    await loaded;
    await settle(ctx);
    return { ok: true, text: `已刷新。${await briefState(ctx)}` };
  }
  const hist = await ctx.cdp.send('Page.getNavigationHistory');
  const delta = action === 'back' ? -1 : action === 'forward' ? 1 : 0;
  const target = hist?.entries?.[(hist.currentIndex ?? 0) + delta];
  if (!delta) throw new Error('action 只能是 back / forward / reload');
  if (!target) return { ok: false, text: action === 'back' ? '已经没有上一页了。' : '已经没有下一页了。' };
  const loaded = ctx.cdp.once('Page.loadEventFired', 15000);
  await ctx.cdp.send('Page.navigateToHistoryEntry', { entryId: target.id });
  await loaded;
  await settle(ctx);
  return { ok: true, text: `已${action === 'back' ? '后退' : '前进'}到 ${target.url}。${await briefState(ctx)}` };
}

async function toolReadText(ctx, args) {
  const maxChars = Math.min(40000, Math.max(500, Number(args.max_chars) || 8000));
  const raw = await ctx.page.text(args.selector);
  const text = String(raw || '');
  const clipped = text.length > maxChars ? `${text.slice(0, maxChars)}\n…（已截断，共 ${text.length} 字符）` : text;
  const info = ctx.state.info || (await ctx.page.info());
  return {
    ok: true,
    text: `【正文】${info.title || ''}（${text.length} 字符，返回 ${Math.min(text.length, maxChars)}）\n${clipped || '（页面上没有可读文字）'}`,
  };
}

async function toolSelect(ctx, args) {
  const pt = resolvePoint(ctx, args);
  const res = await ctx.page.selectOption(pt.x, pt.y, args.text);
  if (!res?.ok) {
    const opts = res?.options ? `\n可选：${res.options.join(' / ')}` : '';
    return { ok: false, text: `${res?.error || '选择失败'}${opts}` };
  }
  return { ok: true, text: `已选择「${res.label}」。${await briefState(ctx)}` };
}

async function toolOpenTab(ctx, args) {
  const url = normalizeUrl(args.url);
  const tab = await chrome.tabs.create({ url, active: args.active !== false });
  if (tab.id != null && args.active !== false) {
    await ctx.switchTab(tab.id);
    await settle(ctx);
  }
  return { ok: true, text: `已新开标签页 ${tab.id}：${url}${args.active === false ? '（后台）' : ''}` };
}

async function toolSwitchTab(ctx, args) {
  const id = Number(args.tab_id);
  if (!Number.isFinite(id)) throw new Error('tab_id 必须是数字');
  await ctx.switchTab(id);
  await settle(ctx);
  return { ok: true, text: `已切到标签页 ${id}。${await briefState(ctx)}` };
}

async function toolCloseTab(ctx, args) {
  const id = Number(args.tab_id);
  if (!Number.isFinite(id)) throw new Error('tab_id 必须是数字');
  if (ctx.state.currentTabId === id) {
    const others = (await currentTabs()).filter((t) => t.id !== id);
    if (others.length) await ctx.switchTab(others[0].id);
  }
  await chrome.tabs.remove(id);
  return { ok: true, text: `已关闭标签页 ${id}。` };
}

async function toolWait(ctx, args) {
  const ms = Math.min(10000, Math.max(100, Number(args.ms) || 1000));
  await sleep(ms);
  await settle(ctx, { minMs: 0 });
  return { ok: true, text: `等待 ${ms}ms 完成。${await briefState(ctx)}` };
}

export async function executeTool(name, args, ctx) {
  switch (name) {
    case 'observe':
      return toolObserve(ctx, args);
    case 'read_text':
      return toolReadText(ctx, args);
    case 'click':
      return toolClick(ctx, args);
    case 'click_icon':
      return toolClickIcon(ctx, args);
    case 'type':
      return toolType(ctx, args);
    case 'press':
      return toolPress(ctx, args);
    case 'scroll':
      return toolScroll(ctx, args);
    case 'navigate':
      return toolNavigate(ctx, args);
    case 'history':
      return toolHistory(ctx, args);
    case 'select_option':
      return toolSelect(ctx, args);
    case 'open_tab':
      return toolOpenTab(ctx, args);
    case 'switch_tab':
      return toolSwitchTab(ctx, args);
    case 'close_tab':
      return toolCloseTab(ctx, args);
    case 'wait':
      return toolWait(ctx, args);
    case 'ask_user': {
      const question = String(args.question || '需要你处理一下，然后告诉我继续。');
      const answer = await ctx.ask(question);
      return { ok: true, text: `用户回答：${answer || '（没有回答，请自行判断或结束）'}` };
    }
    case 'done':
      return { ok: true, done: true, summary: String(args.summary || '完成。') };
    default:
      throw new Error(`没有这个工具：${name}`);
  }
}
