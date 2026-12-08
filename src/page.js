// 在页面里执行的只读脚本（+ 一个 select 的兜底）。都通过 Runtime.evaluate 注入，不安装 content script。

// 注意：这个文件里的函数会被 toString() 后注入页面执行，所以每个函数必须是自包含的，
// 不能引用模块顶层变量（页面里取不到）。

function pageInfo() {
  const active = document.activeElement;
  let focus = null;
  if (active && active !== document.body && active !== document.documentElement) {
    const tag = active.tagName.toLowerCase();
    if (['input', 'textarea', 'select', 'button', 'a'].includes(tag) || active.isContentEditable) {
      focus = {
        tag,
        type: active.type || '',
        name: (active.getAttribute('aria-label') || active.getAttribute('placeholder') || active.name || active.id || '').slice(0, 60),
        value: String(active.value ?? '').slice(0, 60),
      };
    }
  }
  return {
    url: location.href,
    title: document.title,
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    scrollX: Math.round(window.scrollX || 0),
    scrollY: Math.round(window.scrollY || 0),
    docHeight: Math.max(
      document.documentElement ? document.documentElement.scrollHeight : 0,
      document.body ? document.body.scrollHeight : 0,
    ),
    dpr: window.devicePixelRatio || 1,
    readyState: document.readyState,
    focus,
  };
}

function pageOutline(limit) {
  const SELECTOR = [
    'a[href]',
    'button',
    'input:not([type="hidden"])',
    'textarea',
    'select',
    'summary',
    '[role="button"]',
    '[role="link"]',
    '[role="textbox"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="combobox"]',
    '[contenteditable="true"]',
    '[contenteditable=""]',
    '[onclick]',
  ].join(',');

  const labelOf = (el) => {
    const pick = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const aria = pick(el.getAttribute('aria-label'));
    if (aria) return aria.slice(0, 80);
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const ph = pick(el.getAttribute('placeholder'));
      if (ph) return `placeholder=${ph}`.slice(0, 80);
      const val = pick(el.value);
      if (val && el.type !== 'password') return val.slice(0, 80);
    }
    const text = pick(el.innerText || el.textContent || '');
    if (text) return text.slice(0, 80);
    const title = pick(el.getAttribute('title'));
    if (title) return title.slice(0, 80);
    const alt = pick(el.getAttribute('alt'));
    if (alt) return alt.slice(0, 80);
    return pick(el.getAttribute('name') || el.id).slice(0, 60);
  };

  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const items = [];
  const seen = new Set();
  const usedEls = new Set();
  const nodes = document.querySelectorAll(SELECTOR);
  for (const el of nodes) {
    if (items.length >= limit) break;
    if (!(el instanceof HTMLElement)) continue;
    if (el === document.body || el === document.documentElement) continue;
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
    if (el.closest('[aria-hidden="true"]')) continue;

    const cx = Math.min(vw - 1, Math.max(0, Math.round(rect.left + rect.width / 2)));
    const cy = Math.min(vh - 1, Math.max(0, Math.round(rect.top + rect.height / 2)));
    const hit = document.elementFromPoint(cx, cy);
    if (hit && hit !== el && !el.contains(hit) && !hit.contains(el)) continue;

    const label = labelOf(el);
    const signature = `${el.tagName}|${label}|${Math.round(rect.left)}|${Math.round(rect.top)}`;
    if (seen.has(signature)) continue;
    seen.add(signature);
    usedEls.add(el);

    const item = {
      i: items.length + 1,
      tag: el.tagName.toLowerCase(),
      type: el.tagName === 'INPUT' ? el.type || '' : '',
      text: label,
      x: cx,
      y: cy,
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    };
    if (el.disabled) item.disabled = true;
    if (el.tagName === 'A') {
      const href = el.getAttribute('href') || '';
      if (href && !href.startsWith('javascript:')) item.href = href.slice(0, 80);
    }
    if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) item.checked = !!el.checked;
    if (el.tagName === 'SELECT') {
      const opt = el.selectedOptions && el.selectedOptions[0];
      if (opt) item.selected = (opt.textContent || '').trim().slice(0, 40);
    }
    // 里面只有图形、没有文字 ⇒ 是个图标按钮（名字可能来自 aria-label，也可能完全没有）
    if (!String(el.innerText || '').trim() && el.querySelector('svg, img, canvas')) item.icon = true;
    items.push(item);
  }

  // 图标候选：没有文字、光靠视觉才认得出的可点元素（svg / img / 图标按钮 / canvas）。
  // 它们经常不带 aria-label，主清单里只会是一行没有名字的按钮，补上坐标能让模型点得准。
  const iconLabel = (el) => {
    const pick = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
    const aria = pick(el.getAttribute && el.getAttribute('aria-label'));
    if (aria) return aria.slice(0, 40);
    const title = pick(el.getAttribute && el.getAttribute('title'));
    if (title) return title.slice(0, 40);
    const alt = pick(el.getAttribute && el.getAttribute('alt'));
    if (alt) return alt.slice(0, 40);
    const dataIcon = pick(el.getAttribute && (el.getAttribute('data-icon') || el.getAttribute('data-testid')));
    if (dataIcon) return dataIcon.slice(0, 40);
    const cls = pick(el.getAttribute && el.getAttribute('class'))
      .split(/\s+/)
      .filter((c) => /icon|glyph|symbol|logo|avatar|menu|close|search|share|cart/i.test(c))
      .slice(0, 2)
      .join(' ');
    if (cls) return `class=${cls}`.slice(0, 50);
    const src = pick(el.getAttribute && el.getAttribute('src'));
    if (src) return `src=${src.split('/').pop().slice(0, 30)}`;
    return '';
  };

  const iconNodes = document.querySelectorAll('svg, img, canvas, button, [role="button"], a');
  let iconCount = 0;
  for (const node of iconNodes) {
    if (items.length >= limit || iconCount >= 30) break;
    if (!(node instanceof Element)) continue;
    const target = node.closest('a, button, [role="button"], [role="tab"], [onclick], [tabindex]') || node;
    if (!(target instanceof HTMLElement) || usedEls.has(target) || usedEls.has(node)) continue;
    if (target === document.body || target === document.documentElement) continue;
    const rect = target.getBoundingClientRect();
    if (rect.width < 8 || rect.height < 8) continue;
    if (rect.width > 200 || rect.height > 200) continue;
    if (rect.bottom < 0 || rect.top > vh || rect.right < 0 || rect.left > vw) continue;
    const cs = getComputedStyle(target);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
    if (target.closest('[aria-hidden="true"]')) continue;

    const cx = Math.min(vw - 1, Math.max(0, Math.round(rect.left + rect.width / 2)));
    const cy = Math.min(vh - 1, Math.max(0, Math.round(rect.top + rect.height / 2)));
    const hit = document.elementFromPoint(cx, cy);
    if (hit && hit !== target && !target.contains(hit) && !hit.contains(target)) continue;

    usedEls.add(target);
    usedEls.add(node);
    iconCount += 1;
    items.push({
      i: items.length + 1,
      tag: target.tagName.toLowerCase(),
      type: '',
      icon: true,
      text: iconLabel(target) || iconLabel(node),
      x: cx,
      y: cy,
      w: Math.round(rect.width),
      h: Math.round(rect.height),
    });
  }

  return {
    items,
    total: nodes.length,
    truncated: nodes.length > items.length && items.length >= limit,
  };
}

function pageText(selector) {
  let root = null;
  if (selector) {
    try {
      root = document.querySelector(selector);
    } catch {
      root = null;
    }
  }
  if (!root) {
    root =
      document.querySelector('main, article, [role="main"], #content, .content') ||
      document.body;
  }
  if (!root) return '';
  const raw = root.innerText || root.textContent || '';
  return raw
    .replace(/\u00a0/g, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function hitTest(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return null;
  const box = el.closest('a,button,[role="button"],input,select,textarea,label,summary,[onclick]') || el;
  const read = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
  const text = read(box.innerText) || read(box.value) || read(box.getAttribute('aria-label')) || read(box.getAttribute('title'));
  return {
    tag: box.tagName.toLowerCase(),
    type: box.type || '',
    text: text.slice(0, 100),
    href: box.tagName === 'A' ? (box.getAttribute('href') || '').slice(0, 100) : '',
  };
}

function chooseSelectOption(x, y, text) {
  const el = document.elementFromPoint(x, y);
  const select = el && el.closest ? el.closest('select') : null;
  if (!select) return { ok: false, error: '这个坐标上不是 <select> 下拉框' };
  const options = Array.from(select.options);
  const needle = String(text || '').trim().toLowerCase();
  const target =
    options.find((o) => (o.textContent || '').trim().toLowerCase() === needle) ||
    options.find((o) => (o.textContent || '').trim().toLowerCase().includes(needle)) ||
    options.find((o) => o.value.toLowerCase() === needle);
  if (!target) {
    return { ok: false, error: '没有找到匹配的选项', options: options.slice(0, 20).map((o) => (o.textContent || '').trim()) };
  }
  select.focus();
  select.value = target.value;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, value: target.value, label: (target.textContent || '').trim() };
}

function focusElement(x, y) {
  const el = document.elementFromPoint(x, y);
  if (!el) return false;
  if (el.focus) el.focus();
  if (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
    const len = el.value != null ? String(el.value).length : 0;
    try {
      el.setSelectionRange?.(len, len);
    } catch {
      /* 某些 input type 不支持 */
    }
    return true;
  }
  return false;
}

function toExpr(fn, ...args) {
  const payload = args.map((a) => JSON.stringify(a)).join(', ');
  return `(${fn.toString()})(${payload})`;
}

export function createPage(cdp) {
  return {
    async info() {
      return cdp.evaluate(toExpr(pageInfo));
    },
    async outline(limit = 140) {
      return cdp.evaluate(toExpr(pageOutline, limit));
    },
    async text(selector) {
      return cdp.evaluate(toExpr(pageText, selector || ''));
    },
    async hitTest(x, y) {
      return cdp.evaluate(toExpr(hitTest, x, y));
    },
    async selectOption(x, y, text) {
      return cdp.evaluate(toExpr(chooseSelectOption, x, y, text));
    },
    async focus(x, y) {
      return cdp.evaluate(toExpr(focusElement, x, y));
    },
  };
}
