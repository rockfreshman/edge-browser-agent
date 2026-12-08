// 端到端自测：真的启动一个 Edge、装上扩展、开一个测试页，再用 CDP 输入事件去点它。
// 运行：node tests/e2e.mjs [--headed]

import { sleep, ROOT, BROWSER_PATH, BROWSER_NAME, startServer, connect, evaluateIn, findOurSw, launchEdge, cleanup, randomPort, printChecks, log } from './harness.mjs';

async function smokePanel(cdp, extId) {
  const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/sidepanel/panel.html` });
  await sleep(1600);
  const probe = await evaluateIn(
    cdp,
    targetId,
    `(() => ({
      title: document.title,
      hasLog: !!document.getElementById('log'),
      blocks: document.querySelectorAll('#log .block').length,
      emptyGone: !document.getElementById('empty'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      targetTitle: document.getElementById('targetTitle')?.textContent || '',
      model: document.getElementById('model')?.value || '',
    }))()`,
  );
  return [
    { name: 'panel-loads', ok: probe.hasLog && probe.blocks >= 1, detail: `${probe.title}，${probe.blocks} 个消息块` },
    { name: 'panel-init', ok: probe.emptyGone && probe.bodyBg !== 'rgba(0, 0, 0, 0)', detail: `背景 ${probe.bodyBg}，模型 ${probe.model}` },
  ];
}

async function smokeOptions(cdp, extId) {
  const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${extId}/options/options.html` });
  await sleep(1600);
  const probe = await evaluateIn(
    cdp,
    targetId,
    `(() => ({
      title: document.title,
      providers: document.querySelectorAll('.provider').length,
      models: document.querySelectorAll('.model-row').length,
      active: document.getElementById('activeInfo')?.textContent || '',
      saved: !!document.getElementById('save'),
    }))()`,
  );
  return [
    {
      name: 'options-loads',
      ok: probe.providers >= 2 && probe.models >= 2 && probe.saved,
      detail: `${probe.providers} 个来源 / ${probe.models} 个模型 / 当前 ${probe.active}`,
    },
  ];
}

async function main() {
  if (!BROWSER_PATH) throw new Error('找不到浏览器，可以用 BROWSER_PATH 指定 chrome.exe / msedge.exe');
  log(`${BROWSER_NAME}: ${BROWSER_PATH}`);
  log(`扩展: ${ROOT}`);

  const { server, port: httpPort } = await startServer();
  const baseUrl = `http://127.0.0.1:${httpPort}`;
  const debugPort = randomPort();
  const launched = await launchEdge({ port: debugPort, headed: process.argv.includes('--headed') });

  let code = 1;
  let cdp = null;
  let sw = null;
  try {
    cdp = await connect(debugPort);
    sw = await findOurSw(cdp);
    if (!sw) throw new Error('扩展没有加载起来（找不到本扩展的 service worker）');
    log(`· 命中本扩展：${sw.url}`);

    const extId = new URL(sw.url).host;

    // 在扩展页面里跑自测：MV3 的 service worker 会被回收，长任务放页面上更接近真实用法（侧边栏也是页面）。
    const optionsUrl = `chrome-extension://${extId}/options/options.html`;
    const { targetId } = await cdp.send('Target.createTarget', { url: optionsUrl });
    sw = { ...sw, targetId };
    await sleep(1200);

    const report = await evaluateIn(
      cdp,
      targetId,
      `import(chrome.runtime.getURL('src/selftest.js')).then((m) => m.runSelfTest(${JSON.stringify({ baseUrl })}))`,
    );
    if (!report?.checks) throw new Error(`自测返回异常：${JSON.stringify(report).slice(0, 400)}`);

    report.checks.push(...(await smokePanel(cdp, extId)));
    report.checks.push(...(await smokeOptions(cdp, extId)));
    report.passed = report.checks.filter((c) => c.ok).length;
    report.total = report.checks.length;
    report.ok = report.passed === report.total;

    printChecks(report);
    code = report.ok ? 0 : 1;
    if (!report.ok) throw new Error('有检查项失败');
  } catch (e) {
    log(`\n✗ ${e?.message || e}`);
    if (cdp && sw) {
      const progress = await evaluateIn(
        cdp,
        sw.targetId,
        '__selftestProgress ? __selftestProgress.map((c) => c.name + ":" + c.ok).join(" → ") : "（没有进度）"',
      ).catch(() => '（读不到进度）');
      log(`自测进度：${progress}`);
    }  } finally {
    cdp?.close();
    await cleanup({ child: launched.child, server, profile: launched.profile });
  }
  process.exit(code);
}

main().catch((e) => {
  log(`致命错误：${e?.stack || e}`);
  process.exit(1);
});
