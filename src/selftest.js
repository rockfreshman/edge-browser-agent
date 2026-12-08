// 端到端自测：真的开一个标签页、真的用 CDP 输入事件去点它，然后检查页面状态。
// 由 background.js 暴露成 globalThis.__browserAgentSelfTest，tests/e2e.mjs 在无头 Edge 里调用。

import { CdpSession } from './cdp.js';
import { createPage } from './page.js';
import { executeTool } from './tools.js';
import { captureViewport } from './capture.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function runSelfTest({ baseUrl = 'http://127.0.0.1:8765', outline = true } = {}) {
  const checks = [];
  const record = (name, ok, detail) => {
    checks.push({ name, ok: !!ok, detail: detail === undefined ? '' : String(detail).slice(0, 300) });
    return ok;
  };
  // 卡住的时候，外面还能读到已经跑到哪一步
  globalThis.__selftestProgress = checks;

  const cdp = new CdpSession();
  const page = createPage(cdp);
  const state = { refs: new Map(), info: null, shotScale: 1, currentTabId: null };
  const settings = { settleMs: 200, showOutline: outline, drawGrid: false, confirmRisky: false };
  let tab = null;
  const ctx = {
    cdp,
    page,
    settings,
    state,
    confirm: async () => true,
    ask: async () => 'ok',
    switchTab: async (tabId) => {
      await cdp.attach(tabId);
      state.currentTabId = tabId;
    },
    navigate: async (url) => {
      const loaded = cdp.once('Page.loadEventFired', 15000);
      await cdp.send('Page.navigate', { url });
      await loaded;
      await sleep(150);
    },
  };

  try {
    tab = await chrome.tabs.create({ url: 'about:blank', active: true });
    state.currentTabId = tab.id;
    await cdp.attach(tab.id);
    record('attach', true, `tab ${tab.id}`);

    await ctx.navigate(`${baseUrl}/page.html`);
    await sleep(200);
    const info = await page.info();
    state.info = info;
    record('navigate', info.url.includes('/page.html') && info.title.includes('Fixture'), `${info.title} @ ${info.url}`);

    const shot = await captureViewport(cdp, { maxWidth: 2560, grid: false });
    record('screenshot', shot.width > 100 && shot.dataUrl.startsWith('data:image/jpeg'), `${shot.width}x${shot.height} ${Math.round(shot.bytes / 1024)}KB`);
    state.shotScale = shot.scale;

    const list = await page.outline(140);
    state.refs = new Map(list.items.map((it) => [it.i, it]));
    const btn = list.items.find((it) => it.tag === 'button' && it.text.includes('提交'));
    record('outline', !!btn && list.items.length >= 3, `${list.items.length} 个元素`);

    const icon = list.items.find((it) => it.icon && it.text.includes('分享'));
    record('icon-listed', !!icon, icon ? `#${icon.i} @(${icon.x},${icon.y}) ${icon.w}×${icon.h}` : '清单里没有图标项');

    if (btn) {
      const res = await executeTool('click', { ref: btn.i }, ctx);
      await sleep(150);
      const text = await cdp.evaluate("document.getElementById('out').textContent");
      record('click', text === 'clicked' && res.ok, `#out = ${text}`);
    } else {
      record('click', false, '没找到提交按钮');
    }

    if (icon) {
      const iconRes = await executeTool('click', { ref: icon.i }, ctx);
      await sleep(150);
      const iconText = await cdp.evaluate("document.getElementById('iconOut').textContent");
      record('click_icon_ref', iconText === 'shared' && iconRes.ok, `#iconOut = ${iconText}`);

      await cdp.evaluate("document.getElementById('iconOut').textContent = '未点图标'");
      const pctRes = await executeTool('click', { x_pct: 0.5, y_pct: 0.5 }, ctx);
      await sleep(150);
      const pctText = await cdp.evaluate("document.getElementById('iconOut').textContent");
      record('click_pct', pctText === 'shared' && pctRes.ok, `#iconOut = ${pctText}`);
    } else {
      record('click_icon_ref', false, '没有图标元素');
      record('click_pct', false, '没有图标元素');
    }

    const input = list.items.find((it) => it.tag === 'input');
    const typed = await executeTool('type', { ref: input?.i, text: 'hello 世界', submit: false }, ctx);
    const value = await cdp.evaluate("document.getElementById('q').value");
    record('type', value === 'hello 世界' && typed.ok, `value = ${value}`);

    await executeTool('press', { key: 'Enter' }, ctx);
    await sleep(150);
    const log = await cdp.evaluate("document.getElementById('log').textContent");
    record('press', log === 'key:Enter', `log = ${log}`);

    const sel = list.items.find((it) => it.tag === 'select');
    const selRes = await executeTool('select_option', { ref: sel?.i, text: '上海' }, ctx);
    const picked = await cdp.evaluate("document.getElementById('pick').value");
    record('select_option', picked === '上海' && selRes.ok, `select = ${picked}`);

    const body = await page.text('');
    record('read_text', body.includes('这是一段正文'), `${body.length} 字符`);

    await executeTool('scroll', { dy: 800 }, ctx);
    await sleep(250);
    const y = await cdp.evaluate('Math.round(window.scrollY)');
    record('scroll', y > 100, `scrollY = ${y}`);

    await executeTool('scroll', { dy: -800 }, ctx);
    await executeTool('wait', { ms: 120 }, ctx);
    record('wait', true, 'ok');

    // 标签页管理
    await executeTool('open_tab', { url: `${baseUrl}/page.html?second=1` }, ctx);
    await sleep(400);
    const opened = await page.info();
    record('open_tab', opened.url.includes('second=1'), opened.url);

    await executeTool('switch_tab', { tab_id: tab.id }, ctx);
    await sleep(300);
    const switched = await page.info();
    record('switch_tab', switched.url.includes('/page.html') && !switched.url.includes('second=1'), switched.url);

    // 历史前进后退
    await ctx.navigate(`${baseUrl}/page.html?h=1`);
    await ctx.navigate(`${baseUrl}/page.html?h=2`);
    await executeTool('history', { action: 'back' }, ctx);
    const backed = await page.info();
    record('history', backed.url.includes('h=1'), backed.url);

    ctx.settings.drawGrid = true;
    const observed = await executeTool('observe', {}, ctx);
    ctx.settings.drawGrid = false;
    record('screenshot_grid', observed.ok && String(observed.image || '').startsWith('data:image/jpeg'), `${Math.round(String(observed.image || '').length / 1024)}KB`);
  } catch (e) {
    record('exception', false, e?.stack || e?.message || e);
  } finally {
    await cdp.detach().catch(() => {});
    if (tab?.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
  }

  const passed = checks.filter((c) => c.ok).length;
  return { ok: passed === checks.length, passed, total: checks.length, checks };
}
