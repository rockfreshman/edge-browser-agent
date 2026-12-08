// 打包：把运行时文件挑出来 → 用 Edge 自带的 --pack-extension 签成 .crx → 算扩展 ID → 生成 updates.xml 和商店 zip。
// 运行：node tools/pack.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DIST = path.join(ROOT, 'dist');
const STAGE = path.join(DIST, 'stage');
const KEY = path.join(DIST, 'edge-browser-agent.pem');
const CRX = path.join(DIST, 'edge-browser-agent.crx');
const XML = path.join(DIST, 'updates.xml');
const ZIP = path.join(DIST, 'edge-browser-agent-store.zip');

const EDGE =
  process.env.EDGE_PATH ||
  [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ].find((p) => fs.existsSync(p));

const INCLUDE_FILES = ['manifest.json', 'background.js', 'offscreen.html', 'offscreen.js'];
const INCLUDE_DIRS = {
  src: ['agent.js', 'bridge.js', 'capture.js', 'cdp.js', 'deepseek.js', 'keys.js', 'page.js', 'platform.js', 'selftest.js', 'settings.js', 'tools.js', 'vision.js'],
  sidepanel: null,
  options: null,
  icons: null,
};

const log = (msg) => process.stdout.write(`${msg}\n`);

function copyTree(from, to, allow) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    if (allow && !allow.includes(entry.name)) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

function stageExtension() {
  fs.rmSync(STAGE, { recursive: true, force: true });
  fs.mkdirSync(STAGE, { recursive: true });
  for (const file of INCLUDE_FILES) fs.copyFileSync(path.join(ROOT, file), path.join(STAGE, file));
  for (const [dir, allow] of Object.entries(INCLUDE_DIRS)) {
    copyTree(path.join(ROOT, dir), path.join(STAGE, dir), allow);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(STAGE, 'manifest.json'), 'utf8'));
  if (!manifest.version) throw new Error('manifest 里没有 version');
  return manifest;
}

async function packCrx() {
  // Edge 的打包工具是 GUI 进程，退出得很快，只能轮询产物
  const args = [`--pack-extension=${STAGE}`];
  if (fs.existsSync(KEY)) args.push(`--pack-extension-key=${KEY}`);
  const child = spawn(EDGE, args, { stdio: 'ignore' });
  const produced = `${STAGE}.crx`;
  const generatedKey = `${STAGE}.pem`;
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline && !fs.existsSync(produced)) {
    await new Promise((r) => setTimeout(r, 250));
  }
  child.kill();
  if (!fs.existsSync(produced)) throw new Error('Edge 打包失败（没生成 .crx）');
  fs.rmSync(CRX, { force: true });
  fs.copyFileSync(produced, CRX);
  if (!fs.existsSync(KEY) && fs.existsSync(generatedKey)) {
    fs.copyFileSync(generatedKey, KEY);
    log(`· 生成了签名密钥 dist/edge-browser-agent.pem（决定扩展 ID，别丢）`);
  }
  fs.rmSync(produced, { force: true });
  fs.rmSync(generatedKey, { force: true });
}

/* ------------------------------------------------------------ crx 解析 */

function readVarint(buf, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  for (;;) {
    const byte = buf[pos];
    pos += 1;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result, offset: pos };
}

/** 从 protobuf 里找出某个字段的原始字节（只要 wire type 2）。 */
function findBytesField(buf, fieldNumber) {
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.offset;
    const field = tag.value >>> 3;
    const wire = tag.value & 7;
    if (wire === 2) {
      const len = readVarint(buf, pos);
      pos = len.offset;
      const data = buf.subarray(pos, pos + len.value);
      pos += len.value;
      if (field === fieldNumber) return data;
    } else if (wire === 0) {
      pos = readVarint(buf, pos).offset;
    } else if (wire === 1) {
      pos += 8;
    } else if (wire === 5) {
      pos += 4;
    } else {
      throw new Error(`不支持的 protobuf wire type ${wire}`);
    }
  }
  return null;
}

const ID_ALPHABET = 'abcdefghijklmnop';

function bytesToId(bytes) {
  return [...bytes].map((b) => ID_ALPHABET[b >> 4] + ID_ALPHABET[b & 0x0f]).join('');
}

/** CRX3：Cr24 + 版本 + 头长度 + 头（CrxFileHeader），头里 10000 号字段是 SignedData。 */
function readCrxId(crxBuffer) {
  if (crxBuffer.readUInt32LE(0) !== 0x34327243) throw new Error('不是 CRX 文件');
  const version = crxBuffer.readUInt32LE(4);
  if (version !== 3) throw new Error(`只认 CRX3，拿到的是 ${version}`);
  const headerSize = crxBuffer.readUInt32LE(8);
  const header = crxBuffer.subarray(12, 12 + headerSize);
  const signed = findBytesField(header, 10000);
  if (!signed) throw new Error('CRX 头里没有 signed_header_data');
  const crxId = findBytesField(signed, 1);
  if (!crxId || crxId.length !== 16) throw new Error('CRX 头里的 crx_id 不正常');
  return bytesToId(crxId);
}

function idFromPem(pem) {
  const der = crypto.createPublicKey(crypto.createPrivateKey(pem)).export({ type: 'spki', format: 'der' });
  const hash = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  return [...hash].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
}

/* ------------------------------------------------------------ 产物 */

function writeUpdateXml(id, version) {
  const codebase = encodeURI(`file:///${CRX.replace(/\\/g, '/')}`);
  const xml = `<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${id}'>
    <updatecheck codebase='${codebase}' version='${version}' />
  </app>
</gupdate>
`;
  fs.writeFileSync(XML, xml, 'utf8');
  return codebase;
}

function writeStoreZip() {
  fs.rmSync(ZIP, { force: true });
  const result = spawnSync('tar', ['-a', '-c', '-f', ZIP, '-C', STAGE, '.'], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`压缩失败：${result.stderr || result.error}`);
  const list = spawnSync('tar', ['-tf', ZIP], { encoding: 'utf8' });
  return (list.stdout || '').split('\n').filter(Boolean);
}

async function main() {
  if (!EDGE) throw new Error('找不到 msedge.exe（可以用 EDGE_PATH 指定）');
  fs.mkdirSync(DIST, { recursive: true });

  log('· 整理运行时文件…');
  const manifest = stageExtension();

  log('· 用 Edge 签名打包…');
  await packCrx();

  const crx = fs.readFileSync(CRX);
  if (crx.readUInt32LE(12 + crx.readUInt32LE(8)) !== 0x04034b50) throw new Error('CRX 里的 zip 头不对，打包可能被截断');
  const id = readCrxId(crx);
  const derived = fs.existsSync(KEY) ? idFromPem(fs.readFileSync(KEY, 'utf8')) : null;
  if (derived && derived !== id) throw new Error(`ID 对不上：CRX=${id}，密钥=${derived}`);
  log(`· 扩展 ID：${id}${derived ? '（与密钥推导一致 ✓）' : ''}`);

  const codebase = writeUpdateXml(id, manifest.version);
  const entries = writeStoreZip();
  for (const script of ['install-policy.ps1', 'uninstall-policy.ps1']) {
    fs.copyFileSync(path.join(ROOT, 'tools', script), path.join(DIST, script));
  }

  const size = (p) => `${(fs.statSync(p).size / 1024).toFixed(1)} KB`;
  log('');
  log(`  dist/edge-browser-agent.crx        ${size(CRX)}  （策略安装用）`);
  log(`  dist/edge-browser-agent.pem        ${size(KEY)}  （签名密钥，决定 ID，别丢）`);
  log(`  dist/updates.xml                   ${size(XML)}  （codebase: ${codebase}）`);
  log(`  dist/edge-browser-agent-store.zip  ${size(ZIP)}  （${entries.length} 个条目，商店上传用）`);
  log('');
  log(`  版本 ${manifest.version}｜名称 ${manifest.name}`);
}

main().catch((e) => {
  log(`✗ ${e?.stack || e}`);
  process.exit(1);
});
