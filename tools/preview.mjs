// 生成侧边栏界面预览图：docs/panel.png（只用于文档，不影响扩展本身）
// 运行：node tools/preview.mjs

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, connect, evaluateIn, findOurSw, launchEdge, cleanup, randomPort, sleep, log } from '../tests/harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '..', 'docs');
const STORE = path.join(HERE, '..', 'store');

async function shot(cdp, targetId, file) {
  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }, await sessionOf(cdp, targetId));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(data, 'base64'));
  log(`  写入 ${file}`);
}

const sessions = new Map();
async function sessionOf(cdp, targetId) {
  if (sessions.has(targetId)) return sessions.get(targetId);
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  sessions.set(targetId, sessionId);
  return sessionId;
}

async function main() {
  const { server, port } = await startServer();
  const baseUrl = `http://127.0.0.1:${port}`;
  const debugPort = randomPort();
  const launched = await launchEdge({ port: debugPort });
  const cdp = await connect(debugPort);
  try {
    const sw = await findOurSw(cdp);
    const extId = new URL(sw.url).host;

    // 1) 先截一张网页图，当作侧边栏里的「观察结果」
    //    优先复用 store/page-bg.png（备份标签页截出来是白的），没有再自己截
    const bgPath = path.join(STORE, 'page-bg.png');
    let shotDataUrl = null;
    if (fs.existsSync(bgPath)) {
      shotDataUrl = `data:image/png;base64,${fs.readFileSync(bgPath).toString('base64')}`;
      log(`· 复用 ${bgPath}`);
    } else {
      const { targetId: pageTarget } = await cdp.send('Target.createTarget', { url: `${baseUrl}/page.html` });
      await sleep(1500);
      const pageSession = await sessionOf(cdp, pageTarget);
      await sleep(1200);
      const { data: pageShot } = await cdp.send('Page.captureScreenshot', { format: 'jpeg', quality: 72 }, pageSession);
      shotDataUrl = `data:image/jpeg;base64,${String(pageShot).replace(/[^A-Za-z0-9+/=]/g, '')}`;
      log('· 用本地测试页当缩略图');
    }

    // 2) 打开侧边栏页面，塞一点示例内容
    const { targetId: panelTarget } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/sidepanel/panel.html` });
    await sleep(1500);
    const panelSession = await sessionOf(cdp, panelTarget);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 420, height: 860, deviceScaleFactor: 2, mobile: false }, panelSession);
    await sleep(300);

    await evaluateIn(
      cdp,
      panelTarget,
      `(() => {
        const log = document.getElementById('log');
        document.getElementById('empty')?.remove();
        document.querySelectorAll('.msg-error').forEach((n) => n.remove());
        const title = document.getElementById('targetTitle');
        if (title) title.textContent = 'DeepSeek V4 - 搜索 · Bing';
        const url = document.getElementById('targetUrl');
        if (url) url.textContent = 'https://www.bing.com/search?q=DeepSeek+V4';
        const add = (cls) => { const d = document.createElement('div'); d.className = 'block ' + cls; log.appendChild(d); return d; };

        const user = add('msg-user'); user.textContent = '在 Bing 搜索「DeepSeek V4」，读前 3 条结果并总结要点';

        const think = add('');
        think.innerHTML = '<details class="reasoning"><summary>思考过程</summary><div class="body">先看页面，找到搜索框，输入关键词，回车。</div></details>';

        const a1 = add(''); a1.style.cssText = 'margin-left:0';
        const chip = document.createElement('div'); chip.className = 'act';
        chip.innerHTML = '<span class="tag">观察</span><span class="args">当前页面</span>';
        a1.appendChild(chip);

        const res = add('');
        const img = document.createElement('img');
        img.className = 'shot';
        img.src = '${shotDataUrl}';
        res.appendChild(img);

        const a2 = add('');
        const chip2 = document.createElement('div'); chip2.className = 'act';
        chip2.innerHTML = '<span class="tag">输入</span><span class="args">«DeepSeek V4» +回车</span>';
        a2.appendChild(chip2);

        const r2 = add(''); const res2 = document.createElement('div'); res2.className = 'res';
        res2.textContent = '已输入 "DeepSeek V4" 并回车。当前页：DeepSeek V4 - 搜索｜https://www.bing.com/search?q=DeepSeek+V4｜complete';
        r2.appendChild(res2);

        const fin = add('msg-final');
        fin.textContent = '前 3 条结果都在讲同一个主题：V4 把上下文拉到 1M、原生支持图片输入，价格比上一代降了一半。';
      })()`,
    );
    await sleep(500);
    await shot(cdp, panelTarget, path.join(OUT, 'panel.png'));

    // 3) 设置页也来一张
    const { targetId: optTarget } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/options/options.html` });
    await sleep(1200);
    const optSession = await sessionOf(cdp, optTarget);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 900, height: 2300, deviceScaleFactor: 1, mobile: false }, optSession);
    await sleep(300);
    await shot(cdp, optTarget, path.join(OUT, 'options.png'));
  } finally {
    cdp.close();
    server.close();
    await cleanup({ child: launched.child, profile: launched.profile });
  }
}

main().catch((e) => {
  log(`预览生成失败：${e?.stack || e}`);
  process.exit(1);
});
