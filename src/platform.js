// 浏览器差异集中在这里。Edge 和 Chrome 都是同一个 Chromium，真正要区分的只有：
// 品牌名（提示文案用）和内部页协议（chrome:// / edge:// 都不能操作）。

export function detectBrowser(ua) {
  const s = String(ua || '');
  if (/Edg\//.test(s)) return 'Edge';
  if (/OPR\//.test(s)) return 'Opera';
  if (/Brave/.test(s)) return 'Brave';
  if (/Vivaldi/.test(s)) return 'Vivaldi';
  if (/Chrome\//.test(s)) return 'Chrome';
  return 'Chromium';
}

function userAgent() {
  try {
    return typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  } catch {
    return '';
  }
}

/** 'Edge' | 'Chrome' | 'Opera' | 'Brave' | 'Vivaldi' | 'Chromium' */
export const BROWSER = detectBrowser(userAgent());

export const IS_EDGE = BROWSER === 'Edge';

/** 两个浏览器自己的内部页都不能用调试器操作。 */
export const RESTRICTED_SCHEMES = /^(chrome|edge|about|devtools|view-source|chrome-extension|edge-extension|extension):/i;

export function isRestrictedUrl(url) {
  return RESTRICTED_SCHEMES.test(String(url || ''));
}
