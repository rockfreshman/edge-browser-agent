// 截图 + 缩放 + 可选坐标网格。全部走 OffscreenCanvas，service worker 和侧边栏都能用。

function withTimeout(promise, ms, message) {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  let s = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    s += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(s);
}

function drawGrid(ctx, width, height) {
  ctx.save();
  ctx.strokeStyle = 'rgba(255, 60, 60, 0.22)';
  ctx.fillStyle = 'rgba(255, 60, 60, 0.75)';
  ctx.lineWidth = 1;
  ctx.font = '11px ui-monospace, Consolas, monospace';
  for (let x = 100; x < width; x += 100) {
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, height);
    ctx.stroke();
    if (x % 200 === 0) {
      ctx.fillText(String(x), x + 3, 12);
      ctx.fillText(String(x), x + 3, height - 4);
    }
  }
  for (let y = 100; y < height; y += 100) {
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(width, y + 0.5);
    ctx.stroke();
    if (y % 200 === 0) {
      ctx.fillText(String(y), 3, y - 3);
    }
  }
  ctx.restore();
}

/**
 * 从一张 data URL 截图里裁一块并放大，用于「定位后放大确认」。
 * rect 是图片像素坐标；返回的 dataUrl 里会画一个红框标出目标。
 */
export async function cropImage(dataUrl, rect, { padding = 16, scale = 4, maxSide = 720, box = true } = {}) {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) throw new Error('不是合法的 data URL');
  const header = dataUrl.slice(0, comma);
  const bytes = base64ToBytes(dataUrl.slice(comma + 1));
  const type = header.includes('png') ? 'image/png' : 'image/jpeg';
  const bitmap = await createImageBitmap(new Blob([bytes], { type }));
  const iw = bitmap.width;
  const ih = bitmap.height;

  const x0 = Math.max(0, Math.floor(rect.x - padding));
  const y0 = Math.max(0, Math.floor(rect.y - padding));
  const x1 = Math.min(iw, Math.ceil(rect.x + rect.w + padding));
  const y1 = Math.min(ih, Math.ceil(rect.y + rect.h + padding));
  const cw = Math.max(1, x1 - x0);
  const ch = Math.max(1, y1 - y0);
  const s = Math.min(scale, maxSide / Math.max(cw, ch));

  const canvas = new OffscreenCanvas(Math.max(1, Math.round(cw * s)), Math.max(1, Math.round(ch * s)));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, x0, y0, cw, ch, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();

  if (box) {
    const bx = (rect.x - x0) * s;
    const by = (rect.y - y0) * s;
    ctx.strokeStyle = '#ff2d55';
    ctx.lineWidth = Math.max(2, Math.round(s));
    ctx.strokeRect(bx, by, rect.w * s, rect.h * s);
  }

  const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
  const buf = new Uint8Array(await outBlob.arrayBuffer());
  return {
    dataUrl: `data:image/jpeg;base64,${bytesToBase64(buf)}`,
    offset: { x: x0, y: y0 },
    scale: s,
    width: canvas.width,
    height: canvas.height,
  };
}

/**
 * 截取当前视口。
 * 返回的图片尺寸 = CSS 视口尺寸（除非超过 maxWidth，此时 scale < 1 并给出换算比例）。
 */
export async function captureViewport(cdp, { maxWidth = 2560, grid = false, quality = 0.85, timeoutMs = 30000 } = {}) {
  // 后台标签页可能一直不产帧：CDP 会挂到超时，所以这里显式限时，交给调用方降级。
  const capture = cdp.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    captureBeyondViewport: false,
  });
  capture.catch(() => {});
  const shot = await withTimeout(capture, timeoutMs, '截图超时：标签页可能不在前台（后台标签页不产帧）');
  if (!shot?.data) throw new Error('截图失败：CDP 没有返回图像数据');

  let metrics = null;
  try {
    metrics = await cdp.send('Page.getLayoutMetrics');
  } catch {
    metrics = null;
  }
  const view = metrics?.cssVisualViewport || metrics?.cssLayoutViewport;
  const cssWidth = Math.round(view?.clientWidth || 0);
  const cssHeight = Math.round(view?.clientHeight || 0);

  const blob = new Blob([base64ToBytes(shot.data)], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  const naturalW = bitmap.width;
  const naturalH = bitmap.height;

  const cssW = cssWidth > 0 ? cssWidth : naturalW;
  const cssH = cssHeight > 0 ? cssHeight : naturalH;
  const scale = Math.min(1, maxWidth / cssW);
  const width = Math.max(1, Math.round(cssW * scale));
  const height = Math.max(1, Math.round(cssH * scale));

  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close?.();
  if (grid) drawGrid(ctx, width, height);

  const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  const buf = new Uint8Array(await outBlob.arrayBuffer());
  return {
    dataUrl: `data:image/jpeg;base64,${bytesToBase64(buf)}`,
    width,
    height,
    cssWidth: cssW,
    cssHeight: cssH,
    scale,
    naturalWidth: naturalW,
    naturalHeight: naturalH,
    bytes: buf.length,
  };
}
