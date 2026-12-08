// 给商店截图拍一张 1280×800 的网页背景（纯网页，不带面板）。
// 运行：node tools/store-shot.mjs [--url https://...]

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, connect, launchEdge, cleanup, randomPort, sleep, log, ROOT } from '../tests/harness.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(ROOT, 'store', 'page-bg.png');

const argUrl = (() => {
  const i = process.argv.indexOf('--url');
  return i > 0 ? process.argv[i + 1] : 'https://www.bing.com/search?q=DeepSeek+V4';
})();

const { server, port: httpPort } = await startServer();
const baseUrl = `http://127.0.0.1:${httpPort}`;
const debugPort = randomPort();
const launched = await launchEdge({ port: debugPort });
const cdp = await connect(debugPort);

try {
  const { targetId } = await cdp.send('Target.createTarget', { url: argUrl });
  await sleep(1500);
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false }, sessionId);
  await sleep(3500);

  let info = await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, sessionId);
  if (!String(info?.result?.value || '').trim()) {
    log('· 外网页面没打开，改用本地测试页');
    await cdp.send('Page.navigate', { url: `${baseUrl}/page.html` }, sessionId);
    await sleep(1500);
    info = await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true }, sessionId);
  }
  log(`· 页面：${String(info?.result?.value || '(无标题)').slice(0, 80)}`);

  const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  const fs = await import('node:fs');
  fs.writeFileSync(OUT, Buffer.from(data, 'base64'));
  log(`· 写入 ${OUT}`);
} catch (e) {
  log(`✗ ${e?.message || e}`);
} finally {
  cdp.close();
  server.close();
  await cleanup({ child: launched.child, profile: launched.profile });
}
