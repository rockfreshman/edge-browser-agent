// 视觉定位：让模型在截图里指出「那个图标在哪」，再把那一小块放大让它自己确认。
// 单靠模型直接给点击坐标，小图标经常差十几像素；两步走能把这个偏差压下去。

import { chatOnce } from './deepseek.js';

const LOCATE_INSTRUCTION = `你是网页截图里的视觉定位器。用户给你一张截图和一句目标描述，你要在图中找到目标并给出它的边界框。

坐标用归一化小数（相对于整张图的宽高，0~1）：
{"found":true,"x":0.12,"y":0.34,"w":0.04,"h":0.03}
其中 (x,y) 是边界框左上角，w/h 是宽高。框要贴着目标本身，不要框一整行或整块区域。
找不到就输出 {"found":false}。只输出 JSON，不要解释。`;

const VERIFY_INSTRUCTION = (desc) =>
  `这张图是从网页截图里裁出来、按比例放大的局部，红框标出的区域是待确认的目标。它是不是用户说的「${desc}」？只回答 Y 或 N，不要解释。`;

/** 从模型回复里抠出 bbox；兼容 ```json 包裹、前后带解释、found:false。 */
export function parseBBox(text) {
  if (!text) return null;
  const cleaned = String(text).replace(/```(?:json)?/gi, '').trim();
  let data = null;
  try {
    data = JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        data = JSON.parse(match[0]);
      } catch {
        data = null;
      }
    }
  }
  if (!data || typeof data !== 'object') return null;
  if (data.found === false) return null;
  const nums = ['x', 'y', 'w', 'h'].map((k) => Number(data[k]));
  if (nums.some((n) => !Number.isFinite(n))) return null;
  return { x: nums[0], y: nums[1], w: nums[2], h: nums[3] };
}

/**
 * 归一化 bbox → 图片像素。容忍 0~1000 坐标制；拒绝过小、过大、越界的框。
 */
export function bboxToPixels(bbox, width, height, { minSize = 6, maxFraction = 0.5 } = {}) {
  if (!bbox || !(width > 0) || !(height > 0)) return null;
  let { x, y, w, h } = bbox;
  const biggest = Math.max(Math.abs(x), Math.abs(y), Math.abs(w), Math.abs(h));
  if (biggest > 1.5) {
    x /= 1000;
    y /= 1000;
    w /= 1000;
    h /= 1000;
  }
  if (!(w > 0) || !(h > 0)) return null;
  if (x < 0) {
    w += x;
    x = 0;
  }
  if (y < 0) {
    h += y;
    y = 0;
  }
  if (x >= 1 || y >= 1) return null;
  w = Math.min(w, 1 - x);
  h = Math.min(h, 1 - y);
  const px = {
    x: Math.round(x * width),
    y: Math.round(y * height),
    w: Math.round(w * width),
    h: Math.round(h * height),
  };
  if (px.w < minSize || px.h < minSize) return null;
  if (px.w > width * maxFraction || px.h > height * maxFraction) return null;
  return px;
}

export function looksLikeYes(text) {
  const t = String(text || '').trim().slice(0, 12);
  return /^(y|yes|是|对|正确)/i.test(t) || /^(是|对)/.test(t);
}

/**
 * 在截图里定位目标。
 * @param {{settings: object, shot: {dataUrl: string, width: number, height: number}, description: string, signal?: AbortSignal, feedback?: {x:number,y:number}}} args
 * @returns {Promise<{x:number,y:number,w:number,h:number}|null>} 归一化 bbox
 */
export async function locateIcon({ settings, shot, description, signal, feedback }) {
  const hint = feedback
    ? `\n\n补充：上一次你定位到的是原图 (${feedback.x}, ${feedback.y}) 附近，但放大后确认那里并不是目标，请重新找。`
    : '';
  const content = [
    { type: 'text', text: `${LOCATE_INSTRUCTION}\n\n目标：「${description}」。${hint}` },
    { type: 'image_url', image_url: { url: shot.dataUrl, detail: 'high' } },
  ];
  const raw = await chatOnce({
    apiKey: settings.apiKey,
    baseUrl: settings.baseUrl,
    model: settings.model,
    headers: settings.headers,
    sendThinking: settings.sendThinking,
    messages: [{ role: 'user', content }],
    signal,
    maxTokens: 200,
    json: true,
  });
  return parseBBox(raw);
}

/** 放大图里是不是目标。 */
export async function verifyIcon({ settings, cropDataUrl, description, signal }) {
  const raw = await chatOnce({
    apiKey: settings.apiKey,
    baseUrl: settings.baseUrl,
    model: settings.model,
    headers: settings.headers,
    sendThinking: settings.sendThinking,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: VERIFY_INSTRUCTION(description) },
          { type: 'image_url', image_url: { url: cropDataUrl, detail: 'high' } },
        ],
      },
    ],
    signal,
    maxTokens: 8,
  });
  return looksLikeYes(raw);
}
