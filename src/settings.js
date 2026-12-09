// 设置：多模型来源（provider）+ 当前选用哪个模型。
// getSettings() 会把「当前来源 + 当前模型」摊平成 apiKey / baseUrl / model / vision，
// 这样 agent / tools / vision 那些地方不用关心多来源的存在。

export const PROTOCOLS = ['openai'];

/** 内置预设：只是「添加来源」时的模板，不是固定绑定。 */
export const PRESETS = {
  deepseek: () => ({
    id: 'deepseek',
    label: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com',
    apiKey: '',
    protocol: 'openai',
    sendThinking: true,
    headers: {},
    models: [
      { id: 'deepseek-flash', label: 'DeepSeek V4.1 Flash', vision: true },
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', vision: false },
    ],
  }),
  'opencode-go': () => ({
    id: 'opencode-go',
    label: 'OpenCode Go',
    baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    apiKey: '',
    protocol: 'openai',
    sendThinking: false,
    // 网关强制要求会话头，值留空 = 运行时自动生成
    headers: { 'x-opencode-session': '' },
    models: [
      { id: 'deepseek-v4.1-flash', label: 'DeepSeek V4.1 Flash', vision: true },
      { id: 'glm-5.3', label: 'GLM-5.3', vision: false },
      { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash', vision: false },
      { id: 'kimi-k3', label: 'Kimi K3', vision: false },
      { id: 'grok-4.7', label: 'Grok 4.7', vision: false },
    ],
  }),
};

export const PRESET_LABELS = {
  deepseek: 'DeepSeek 官方（含 thinking）',
  'opencode-go': 'OpenCode Go（Chat 协议线）',
};

export const DEFAULTS = Object.freeze({
  providers: [],
  activeProviderId: '',
  activeModelId: '',
  thinking: false,
  thinkingEffort: 'low',
  maxSteps: 30,
  showOutline: true,
  drawGrid: false,
  confirmRisky: true,
  // 后台工作：任务期间不把目标标签页切到前台，用户可以继续用别的标签页。
  // 代价是后台标签页不一定产帧，截图失败时自动退化成「元素清单 + 正文」。
  background: false,
  settleMs: 400,
  bridge: { enabled: false, port: 8766, token: '' },
});

function randomId(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeHeaders(input) {
  const out = {};
  if (!input || typeof input !== 'object') return out;
  for (const [rawKey, rawValue] of Object.entries(input)) {
    const key = String(rawKey || '').trim();
    if (!key) continue;
    out[key] = String(rawValue ?? '').trim();
  }
  return out;
}

function sanitizeModel(input) {
  if (!input) return null;
  const id = String(input.id || input.model || '').trim();
  if (!id) return null;
  return {
    id,
    label: String(input.label || input.name || id).trim(),
    vision: input.vision === true,
  };
}

export function sanitizeProvider(input) {
  if (!input || typeof input !== 'object') return null;
  const models = (Array.isArray(input.models) ? input.models : []).map(sanitizeModel).filter(Boolean);
  if (!models.length) return null;
  return {
    id: String(input.id || randomId('p')),
    label: String(input.label || input.name || input.baseUrl || '未命名来源').slice(0, 60),
    baseUrl: String(input.baseUrl || '').trim().replace(/\/+$/, ''),
    apiKey: String(input.apiKey || ''),
    protocol: PROTOCOLS.includes(input.protocol) ? input.protocol : 'openai',
    sendThinking: input.sendThinking === true,
    headers: sanitizeHeaders(input.headers),
    models,
  };
}

export function sanitizeProviders(list) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const provider = sanitizeProvider(item);
    if (!provider || seen.has(provider.id)) continue;
    seen.add(provider.id);
    out.push(provider);
  }
  return out;
}

function migrateLegacy(stored) {
  // 老版本只有一份 apiKey/baseUrl/model，把它变成一个来源，别让用户的 key 丢了。
  const providers = [];
  const legacyBase = String(stored.baseUrl || '').trim().replace(/\/+$/, '');
  const legacyModel = String(stored.model || '').trim();
  if (stored.apiKey || legacyBase || legacyModel) {
    const isDeepSeek = !legacyBase || /deepseek\.com/i.test(legacyBase);
    const preset = isDeepSeek ? PRESETS.deepseek() : null;
    const provider = preset
      ? { ...preset, apiKey: String(stored.apiKey || '') }
      : {
          id: randomId('p'),
          label: '原有配置',
          baseUrl: legacyBase,
          apiKey: String(stored.apiKey || ''),
          protocol: 'openai',
          sendThinking: /deepseek\.com/i.test(legacyBase),
          headers: {},
          models: [{ id: legacyModel || 'default', label: legacyModel || 'default', vision: /flash|vision/i.test(legacyModel) }],
        };
    if (preset && legacyModel) {
      provider.models = provider.models.some((m) => m.id === legacyModel)
        ? provider.models
        : [{ id: legacyModel, label: legacyModel, vision: /flash|vision/i.test(legacyModel) }, ...provider.models];
      provider.activeModelId = legacyModel;
    }
    providers.push(provider);
  }
  // 全新安装：给两个预设打底
  if (!providers.length) providers.push(PRESETS.deepseek());
  // 顺带把 opencode 预设也放进去，省得用户还要去「添加」
  if (!providers.some((p) => p.id === 'opencode-go')) providers.push(PRESETS['opencode-go']());
  return providers;
}

export function normalizeSettings(stored = {}) {
  const sources = Array.isArray(stored.providers) ? sanitizeProviders(stored.providers) : [];
  const providers = sources.length ? sources : migrateLegacy(stored);

  const merged = {
    ...DEFAULTS,
    ...stored,
    providers,
  };
  delete merged.apiKey;
  delete merged.baseUrl;
  delete merged.model;

  merged.maxSteps = clampInt(merged.maxSteps, 3, 80, DEFAULTS.maxSteps);
  merged.settleMs = clampInt(merged.settleMs, 0, 3000, DEFAULTS.settleMs);
  merged.thinkingEffort = ['low', 'high', 'max'].includes(merged.thinkingEffort) ? merged.thinkingEffort : 'low';
  merged.thinking = merged.thinking === true;
  merged.showOutline = merged.showOutline !== false;
  merged.drawGrid = merged.drawGrid === true;
  merged.confirmRisky = merged.confirmRisky !== false;
  merged.background = merged.background === true;

  const rawBridge = stored.bridge && typeof stored.bridge === 'object' ? stored.bridge : {};
  merged.bridge = {
    enabled: rawBridge.enabled === true,
    port: clampInt(rawBridge.port, 1024, 65535, 8766),
    token: String(rawBridge.token || ''),
  };

  if (!providers.length) providers.push(PRESETS.deepseek());

  const fallbackProvider = providers[0];
  const activeProvider =
    providers.find((p) => p.id === merged.activeProviderId) ||
    providers.find((p) => p.id === fallbackProvider.id) ||
    fallbackProvider;
  const legacyActive = activeProvider.activeModelId;
  const activeModel =
    activeProvider.models.find((m) => m.id === merged.activeModelId) ||
    activeProvider.models.find((m) => m.id === legacyActive) ||
    activeProvider.models[0];

  merged.activeProviderId = activeProvider.id;
  merged.activeModelId = activeModel.id;
  return merged;
}

export function resolveActive(settings) {
  const providers = settings.providers || [];
  const provider = providers.find((p) => p.id === settings.activeProviderId) || providers[0];
  if (!provider) return { provider: null, model: null };
  const model = provider.models.find((m) => m.id === settings.activeModelId) || provider.models[0];
  return { provider, model };
}

/** 摊平视图：agent / tools 直接用。 */
export async function getSettings() {
  const stored = await chrome.storage.local.get(null);
  const settings = normalizeSettings(stored);
  const { provider, model } = resolveActive(settings);
  return {
    ...settings,
    providerId: provider?.id || '',
    providerLabel: provider?.label || '',
    apiKey: provider?.apiKey || '',
    baseUrl: provider?.baseUrl || '',
    headers: provider?.headers || {},
    sendThinking: provider?.sendThinking === true,
    model: model?.id || '',
    modelLabel: model?.label || model?.id || '',
    vision: model?.vision === true,
  };
}

export async function saveSettings(patch) {
  await chrome.storage.local.set(patch);
}

export async function saveProviders(providers) {
  const clean = sanitizeProviders(providers);
  await chrome.storage.local.set({ providers: clean });
  return clean;
}

function clampInt(v, lo, hi, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, Math.round(n)));
}
