// 端到端测试公用脚手架：起静态服务器、拉起装了扩展的 Edge、连上 CDP、找到扩展自己。

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = path.resolve(HERE, '..');
export const FIXTURES = path.join(HERE, 'fixtures');

const CANDIDATES = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/** 默认 Edge，设置 BROWSER_PATH 可以换成 Chrome / Chromium。 */
export const BROWSER_PATH =
  process.env.BROWSER_PATH || process.env.EDGE_PATH || CANDIDATES.find((p) => fs.existsSync(p));
export const BROWSER_NAME = path.basename(BROWSER_PATH || 'browser').replace(/\.exe$/i, '');

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function log(msg) {
  process.stdout.write(`${msg}\n`);
}

export function startServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      const file = path.join(FIXTURES, pathname);
      if (!file.startsWith(FIXTURES)) {
        res.writeHead(403).end();
        return;
      }
      fs.readFile(file, (err, data) => {
        if (err) {
          res.writeHead(404).end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end(data);
      });
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

export class WsCdp {
  constructor(ws) {
    this.ws = ws;
    this.nextId = 0;
    this.pending = new Map();
    ws.addEventListener('message', (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message}${msg.error.data ? ` (${msg.error.data})` : ''}`));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}, sessionId) {
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP 超时：${method}`)), 90000);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

export async function connect(port, timeoutMs = 30000) {
  const started = Date.now();
  for (;;) {
    try {
      const version = await fetch(`http://127.0.0.1:${port}/json/version`).then((r) => r.json());
      if (!version.webSocketDebuggerUrl) throw new Error('没有 webSocketDebuggerUrl');
      const ws = new WebSocket(version.webSocketDebuggerUrl);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve, { once: true });
        ws.addEventListener('error', reject, { once: true });
      });
      return new WsCdp(ws);
    } catch (e) {
      if (Date.now() - started > timeoutMs) throw new Error(`连不上 Edge 的调试端口 ${port}：${e.message}`);
      await sleep(400);
    }
  }
}

export async function evaluateIn(cdp, targetId, expression) {
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
  await cdp.send('Runtime.enable', {}, sessionId).catch(() => {});
  const res = await cdp.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  if (res.exceptionDetails) {
    throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || '页面执行出错');
  }
  return res.result?.value;
}

export async function findExtensionTargets(cdp) {
  const { targetInfos = [] } = await cdp.send('Target.getTargets');
  return targetInfos.filter((t) => (t.url || '').startsWith('chrome-extension://'));
}

/**
 * 无头 Edge 里常驻一堆内置扩展，靠「能不能看到我们注入的全局函数」认出自己。
 */
export async function findOurSw(cdp, probe = '__browserAgentSelfTest', timeoutMs = 25000) {
  const deadline = Date.now() + timeoutMs;
  const last = new Map();
  for (;;) {
    const targets = await findExtensionTargets(cdp);
    for (const cand of targets.filter((t) => /\/background\.js$/.test(t.url))) {
      let type = 'err';
      try {
        type = await evaluateIn(cdp, cand.targetId, `typeof globalThis.${probe}`);
      } catch (e) {
        type = 'err';
      }
      if (type === 'function') return cand;
      // service worker 可能是刚被唤醒、模块还没执行完，会短暂拿到 undefined，继续等
      if (last.get(cand.url) !== type) {
        last.set(cand.url, type);
        log(`  · 候选 ${cand.url.slice(0, 60)} → ${type}`);
      }
    }
    if (Date.now() > deadline) return null;
    await sleep(400);
  }
}

export async function launchEdge({ port, headed = false, extPath = ROOT }) {
  if (!BROWSER_PATH) throw new Error('找不到浏览器，可以用 BROWSER_PATH 环境变量指定 chrome.exe / msedge.exe');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'edge-agent-'));
  const args = [
    `--user-data-dir=${profile}`,
    `--remote-debugging-port=${port}`,
    `--load-extension=${extPath}`,
    `--disable-extensions-except=${extPath}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-sync',
    '--disable-gpu',
    '--window-size=1280,900',
    'about:blank',
  ];
  if (!headed) args.unshift('--headless=new');
  log(`启动 ${BROWSER_NAME}（${headed ? '有界面' : '无头'}），调试端口 ${port}，扩展目录 ${path.basename(extPath)}`);
  const child = spawn(BROWSER_PATH, args, { stdio: 'ignore' });
  return { child, profile, port };
}

export async function cleanup({ child, server, profile }) {
  try {
    child?.kill('SIGKILL');
  } catch {
    /* ignore */
  }
  try {
    server?.close();
  } catch {
    /* ignore */
  }
  await sleep(700);
  if (profile) {
    try {
      fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    } catch {
      /* 临时目录，删不掉无所谓 */
    }
  }
}

export function randomPort() {
  return 9500 + Math.floor(Math.random() * 400);
}

export function printChecks(report) {
  log('');
  for (const c of report.checks) log(`  ${c.ok ? '✓' : '✗'} ${c.name.padEnd(18)} ${c.detail || ''}`);
  log('');
  log(`结果：${report.passed}/${report.total} 通过`);
}
