// 键盘事件工具：把 "Ctrl+Shift+A" / "Enter" / "a" 翻译成 CDP Input.dispatchKeyEvent 参数。

const MODIFIERS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, command: 4, win: 4, shift: 8 };

const SPECIAL = {
  enter: { key: 'Enter', code: 'Enter', vk: 13 },
  return: { key: 'Enter', code: 'Enter', vk: 13 },
  tab: { key: 'Tab', code: 'Tab', vk: 9 },
  escape: { key: 'Escape', code: 'Escape', vk: 27 },
  esc: { key: 'Escape', code: 'Escape', vk: 27 },
  backspace: { key: 'Backspace', code: 'Backspace', vk: 8 },
  delete: { key: 'Delete', code: 'Delete', vk: 46 },
  del: { key: 'Delete', code: 'Delete', vk: 46 },
  space: { key: ' ', code: 'Space', vk: 32 },
  insert: { key: 'Insert', code: 'Insert', vk: 45 },
  home: { key: 'Home', code: 'Home', vk: 36 },
  end: { key: 'End', code: 'End', vk: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vk: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vk: 34 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vk: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vk: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vk: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vk: 39 },
};

for (let i = 1; i <= 12; i += 1) {
  SPECIAL[`f${i}`] = { key: `F${i}`, code: `F${i}`, vk: 111 + i };
}

// [未按 Shift 的字符, code, virtualKeyCode, 按 Shift 后的字符]
const BASE_KEYS = [
  ['`', 'Backquote', 192, '~'],
  ['-', 'Minus', 189, '_'],
  ['=', 'Equal', 187, '+'],
  ['[', 'BracketLeft', 219, '{'],
  [']', 'BracketRight', 221, '}'],
  ['\\', 'Backslash', 220, '|'],
  [';', 'Semicolon', 186, ':'],
  ["'", 'Quote', 222, '"'],
  [',', 'Comma', 188, '<'],
  ['.', 'Period', 190, '>'],
  ['/', 'Slash', 191, '?'],
  ['1', 'Digit1', 49, '!'],
  ['2', 'Digit2', 50, '@'],
  ['3', 'Digit3', 51, '#'],
  ['4', 'Digit4', 52, '$'],
  ['5', 'Digit5', 53, '%'],
  ['6', 'Digit6', 54, '^'],
  ['7', 'Digit7', 55, '&'],
  ['8', 'Digit8', 56, '*'],
  ['9', 'Digit9', 57, '('],
  ['0', 'Digit0', 48, ')'],
  [' ', 'Space', 32, null],
];

const CHARMAP = new Map();
for (const [ch, code, vk, shiftedCh] of BASE_KEYS) {
  CHARMAP.set(ch, { key: ch, code, vk, shift: false });
  if (shiftedCh) CHARMAP.set(shiftedCh, { key: shiftedCh, code, vk, shift: true });
}

/** 单字符 → 键位信息。 */
export function describeChar(ch) {
  if (typeof ch !== 'string' || ch.length !== 1) return null;
  const lower = ch.toLowerCase();
  if (lower >= 'a' && lower <= 'z') {
    return { key: ch, code: `Key${lower.toUpperCase()}`, vk: lower.toUpperCase().charCodeAt(0), shift: ch !== lower };
  }
  const hit = CHARMAP.get(ch);
  return hit || null;
}

/**
 * 解析组合键。
 * @returns {{key:string, code:string, vk:number, modifiers:number, text?:string} | null}
 */
export function parseKeyCombo(spec) {
  if (typeof spec !== 'string') return null;
  const raw = spec.trim();
  if (!raw) return null;
  const parts = raw.split('+').map((s) => s.trim()).filter((s) => s.length > 0);
  let modifiers = 0;
  const rest = [];
  for (const part of parts) {
    const low = part.toLowerCase();
    if (MODIFIERS[low] !== undefined) modifiers |= MODIFIERS[low];
    else rest.push(part);
  }
  if (!rest.length) return null;
  const token = rest.join('+');
  const low = token.toLowerCase();

  if (SPECIAL[low]) {
    const s = SPECIAL[low];
    return { key: s.key, code: s.code, vk: s.vk, modifiers };
  }

  if (token.length === 1) {
    const base = describeChar(token);
    if (!base) return null;
    const isLetter = /[a-z]/i.test(token);
    const ctrlLike = (modifiers & ~8) !== 0;
    // Ctrl+A 这种组合按小写算（就是「全选」的 a）；单独一个大写字母才当成真的按了 Shift。
    const literalUpper = isLetter && !ctrlLike && token === token.toUpperCase();
    const wantShift = (modifiers & 8) !== 0 || literalUpper || (!isLetter && base.shift === true);
    const mods = wantShift ? modifiers | 8 : modifiers;
    const key = isLetter ? (wantShift ? token.toUpperCase() : token.toLowerCase()) : token;
    return { key, code: base.code, vk: base.vk, modifiers: mods, text: ctrlLike ? undefined : key };
  }

  return null;
}

/**
 * 可打印 ASCII 字符的按键事件，用于逐字符输入（会触发真实 keydown/keypress/input）。
 * 非 ASCII（中文、emoji）返回 null，交给 Input.insertText。
 */
export function charKeyEvent(ch) {
  if (typeof ch !== 'string' || ch.length !== 1) return null;
  const codePoint = ch.codePointAt(0);
  if (codePoint < 0x20 || codePoint > 0x7e) return null;
  const base = describeChar(ch);
  if (!base) return null;
  return {
    key: base.key,
    code: base.code,
    vk: base.vk,
    modifiers: base.shift ? 8 : 0,
    text: ch,
  };
}
