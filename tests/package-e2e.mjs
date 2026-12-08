// 打包产物验收：把 dist/stage（也就是 .crx 里的那份）当成扩展加载，跑一遍完整自测。
// 防的是「打包时漏文件」这种最蠢也最容易发生的错误。
// 运行：node tests/package-e2e.mjs

import fs from 'node:fs';
import path from 'node:path';
import { sleep, ROOT, startServer, connect, evaluateIn, findOurSw, launchEdge, cleanup, randomPort, printChecks, log } from './harness.mjs';

const STAGE = path.join(ROOT, 'dist', 'stage');

function listFiles(dir, base = dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else out.push(path.relative(base, full).replace(/\\/g, '/'));
  }
  return out;
}

async function main() {
  if (!fs.existsSync(path.join(STAGE, 'manifest.json'))) {
    log('没有 dist/stage，先跑 node tools/pack.mjs');
    process.exit(1);
  }

  const files = listFiles(STAGE);
  const required = [
    'manifest.json',
    'background.js',
    'offscreen.html',
    'offscreen.js',
    'src/agent.js',
    'src/bridge.js',
    'src/selftest.js',
    'src/tools.js',
    'src/vision.js',
    'sidepanel/panel.html',
    'sidepanel/panel.js',
    'options/options.html',
    'options/options.js',
    'icons/icon128.png',
  ];
  const missing = required.filter((f) => !files.includes(f));
  const extraDev = files.filter((f) => /loop-test|tests\/|tools\//.test(f));

  const { server, port: httpPort } = await startServer();
  const baseUrl = `http://127.0.0.1:${httpPort}`;
  const debugPort = randomPort();
  const launched = await launchEdge({ port: debugPort, extPath: STAGE });

  let cdp = null;
  let report = null;
  try {
    cdp = await connect(debugPort);
    const sw = await findOurSw(cdp);
    if (!sw) throw new Error('打包出来的扩展加载失败（找不到 service worker）');
    const extId = new URL(sw.url).host;
    log(`· 打包扩展 ID：${extId}（CRX 里的 ID 应该也是这个）`);

    const optionsUrl = `chrome-extension://${extId}/options/options.html`;
    const { targetId } = await cdp.send('Target.createTarget', { url: optionsUrl });
    await sleep(1200);
    report = await evaluateIn(
      cdp,
      targetId,
      `import(chrome.runtime.getURL('src/selftest.js')).then((m) => m.runSelfTest(${JSON.stringify({ baseUrl })}))`,
    );
  } catch (e) {
    log(`\n✗ ${e?.message || e}`);
  } finally {
    cdp?.close();
    server.close();
    await cleanup({ child: launched.child, profile: launched.profile });
  }

  const checks = [
    { name: 'files-complete', ok: missing.length === 0, detail: `${files.length} 个文件${missing.length ? `，缺 ${missing.join(', ')}` : ''}` },
    { name: 'no-dev-files', ok: extraDev.length === 0, detail: extraDev.length ? extraDev.join(', ') : '没夹带测试/工具' },
  ];
  if (report?.checks) checks.push(...report.checks);
  else checks.push({ name: 'selftest', ok: false, detail: '没跑起来' });

  const passed = checks.filter((c) => c.ok).length;
  printChecks({ checks, passed, total: checks.length });
  process.exit(passed === checks.length ? 0 : 1);
}

main().catch((e) => {
  log(`致命错误：${e?.stack || e}`);
  process.exit(1);
});
