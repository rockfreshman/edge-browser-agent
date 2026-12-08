// Agent 全链路集成测试：用脚本化的假模型驱动真实的 BrowserAgent，真的去点页面。
// 验证点：初始观察 → 工具调用 → 真实鼠标事件 → 结果回填 → done。运行：node tests/agent-loop.mjs

import { sleep, startServer, connect, evaluateIn, findOurSw, launchEdge, cleanup, randomPort, printChecks, log } from './harness.mjs';

async function main() {
  const { server, port: httpPort } = await startServer();
  const baseUrl = `http://127.0.0.1:${httpPort}`;
  const debugPort = randomPort();
  const launched = await launchEdge({ port: debugPort });

  let code = 1;
  let cdp = null;
  try {
    cdp = await connect(debugPort);
    const sw = await findOurSw(cdp);
    if (!sw) throw new Error('扩展没有加载起来（找不到本扩展的 service worker）');
    const id = new URL(sw.url).host;
    log(`· 扩展 ID：${id}`);

    // 真实场景里 agent 跑在侧边栏（普通文档）里，这里同样放到扩展页面执行。
    const { targetId } = await cdp.send('Target.createTarget', { url: `chrome-extension://${id}/options/options.html` });
    await sleep(1500);
    const report = await evaluateIn(
      cdp,
      targetId,
      `import(chrome.runtime.getURL('src/loop-test.js')).then((m) => m.runLoopTest(${JSON.stringify({ baseUrl })}))`,
    );
    if (!report?.checks) throw new Error(`集成测试返回异常：${JSON.stringify(report).slice(0, 400)}`);
    printChecks(report);
    if (report.events) log(`\n事件序列：${report.events.join(' → ')}`);
    code = report.ok ? 0 : 1;
    if (!report.ok) throw new Error('有检查项失败');
  } catch (e) {
    log(`\n✗ ${e?.message || e}`);
  } finally {
    cdp?.close();
    await cleanup({ child: launched.child, server, profile: launched.profile });
  }
  process.exit(code);
}

main().catch((e) => {
  log(`致命错误：${e?.stack || e}`);
  process.exit(1);
});
