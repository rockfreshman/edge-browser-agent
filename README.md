# 浏览器助手 · Browser Agent

一个 Chromium 扩展（**Edge / Chrome 通用**），两种用法：

- **侧边栏内置助手**：模型看网页、自己决定点哪，全在扩展里跑。
- **MCP 桥接**：把浏览器变成 MCP 工具集，opencode / DSH / Claude Code 这类 agent 直接驱动它（[说明](mcp/README.md)）。

模型走任意 **OpenAI 兼容接口**——DeepSeek 官方、OpenCode 网关（`oc_sk_`），或自建 vLLM / 中转；操作走 Chrome DevTools Protocol（`chrome.debugger`），所以是真正的 `mousePressed / mouseReleased / keyDown / insertText`，不是 `element.click()` 那种模拟。

![侧边栏](docs/panel.png)

---

## 一分钟装好

1. 打开 `edge://extensions`（Chrome 就是 `chrome://extensions`），右上角打开「开发人员模式」。
2. 点「加载解压缩的扩展」，选中本目录（含 `manifest.json` 的那一层）。
3. 扩展会自动打开设置页。里面预置了两个来源：**DeepSeek 官方** 和 **OpenCode Go**，给要用的那个填 API Key，点模型行上的「测」——它会先测文字，再用一张红圆图测「到底能不能收图片」，结果直接写回那个模型的「看图」勾选。
4. 打开任意普通网页，点工具栏上的扩展图标（或按 `Ctrl+Shift+Y`），右侧出现「浏览器助手」。
5. 在右上角选来源和模型，输入框里写要做什么，回车。

第一次点击「开始」时，浏览器顶部会出现一条 **「正在调试此浏览器」** 的黄色提示条。这是 `chrome.debugger` 的固定提示，不是出错；任务结束（或点「停止」）后自动消失。

---

## 不想挂在开发者模式下？

三条路，按「长期省事」排序（Edge / Chrome 都适用）：

| 方式 | 要审核 | 要开发者模式 | 适合 |
| --- | --- | --- | --- |
| **浏览器商店**（Edge Add-ons 免费 / Chrome Web Store $5） | 要（1~3 天） | 不要 | **个人机器唯一稳的路** |
| **企业策略强装本地 .crx** | 不要 | 不要 | 只在受管理的 Windows 上有效 |
| **开发者模式加载目录** | 不要 | 要 | 改代码时（现在这个） |

> **先说结论里的坑**：策略安装不是「个人机器也能用」的捷径。Chromium 的硬规则是——Windows 必须加入 AD 域、Azure AD join、或注册 CBCM，否则**拒绝**用策略安装商店之外的扩展。`chrome://policy` 里那条会显示 `[BLOCKED]`，扩展一点都装不上。脚本现在会先检查这台机器是否受管理，不满足就直接劝你去商店。

### 方式一：策略强装（仅限受管理的 Windows）

```powershell
node tools\pack.mjs
powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1                  # Edge + Chrome 都装
powershell -ExecutionPolicy Bypass -File tools\install-policy.ps1 -Browser chrome  # 只装 Chrome
```

脚本默认写 `HKCU`（当前用户）；如果这个键被系统锁成只读，它会自己弹 UAC 提权。它给每个目标浏览器做三件事：

1. `ExtensionInstallForcelist` → 静默安装 `dist/edge-browser-agent.crx`，并按 `dist/updates.xml` 检查更新；
2. `DeveloperToolsAvailabilityAllowlist` → **允许这个策略安装的扩展使用 CDP**；
3. `DeveloperToolsAvailabilityBlocklist` → 放一条占位，把白名单限定在本扩展。

第 2 条不是可选项：**Edge 149 起，策略强装的扩展默认不能访问 DevTools/CDP**，`chrome.debugger` 会直接失效——装上了、图标在、但一点就报错。Chrome 侧同理（同一条策略）。UiPath 的浏览器自动化扩展也是这么配的（[官方文档](https://docs.uipath.com/studio/standalone/latest/user-guide/extension-for-edge-chromium)里 `DeveloperToolsAvailabilityAllowlist` 那一段）。

跑完完全退出浏览器再打开，`edge://extensions` 里能看到它，`edge://policy` 里三条策略都显示 OK。

脚本会把 `.crx` 和更新清单拷到 `%LOCALAPPDATA%\edge-browser-agent`，所以仓库挪位置、甚至删掉都不影响已装的那份。以后改了代码：`node tools/pack.mjs` → 再跑一遍安装脚本 → 重启 Edge 就自动升级。

代价：`edge://extensions` 里会标「由你的组织管理」，策略期间不能自己删（要先用 `uninstall-policy.ps1` 撤策略）。
撤销：`powershell -ExecutionPolicy Bypass -File tools\uninstall-policy.ps1`（会一并清掉 `%LOCALAPPDATA%` 里的副本）。

### 方式二：上商店（Edge Add-ons 或 Chrome Web Store）

`node tools/pack.mjs` 产出的 `dist/edge-browser-agent-store.zip` 就是上传包（31 个条目，不含测试和工具），**两个商店用同一个包**。

资料已经备齐，在 [`store/`](store/)：

| 文件 | 内容 |
| --- | --- |
| [store/README.md](store/README.md) | 从注册到提交的完整步骤 + 审核会被问什么 |
| [store/listing.md](store/listing.md) | 简短/详细描述，直接复制 |
| [store/privacy-policy.md](store/privacy-policy.md) | 隐私政策全文（发到 GitHub Pages 就能当 URL 用） |
| [store/permissions.md](store/permissions.md) | 每个权限的理由，逐条复制 |
| [store/screenshot-1280x800.png](store/screenshot-1280x800.png) | 商店截图 |

隐私政策已经发布：<https://rockfreshman.github.io/edge-browser-agent/privacy.html>（源文件 `docs/privacy.md`）。

| | Edge Add-ons | Chrome Web Store |
| --- | --- | --- |
| 注册费 | 免费 | $5 一次性 |
| 审核 | 1~3 个工作日 | 1~3 个工作日 |
| `debugger` | 人工审核 | 人工审核 |

- `debugger` 权限必然进人工审核。能过——UiPath 那种浏览器自动化扩展就带着它上架了——但**必须写清楚用途**：为什么需要调试协议（发真实鼠标键盘事件、截图）、为什么需要 `<all_urls>`（用户当前在哪页就要操作哪页）、数据去了哪（只发给你自己配的模型服务）；
- 还需要一个隐私政策 URL 和至少一张 1280×800 截图。

### 方式三：继续用开发者模式

改代码最快，`dist/stage` 每改一次重跑 `node tools/pack.mjs` 就行。代价是每次浏览器重启会有「开发者模式扩展」提示条，某些版本会直接禁用。

> `dist/edge-browser-agent.pem` 是签名密钥，它决定扩展 ID。想换机器后保持同一个 ID（同一份策略、同一套设置）就把它带上；丢了只能重新签、ID 会变、策略得重写。

### Chrome 的两点差异

1. **Chrome 品牌版不认 `--load-extension`。** 实测 Chrome 158：命令行加载未打包扩展会被静默忽略，`--disable-extensions-except` 还会直接打印 `not allowed in Google Chrome, ignoring`。手动在 `chrome://extensions` 里「加载解压缩的扩展」不受影响；自动化测试要么跑 Edge，要么用 [Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/)。
2. **内部页前缀不同**（`chrome://` vs `edge://`），以及提示条文案里的浏览器名——这两处由 [`src/platform.js`](src/platform.js) 统一处理，其余代码不需要分叉。

功能上没有差异：`sidePanel`、`offscreen`、`debugger` 都是 Chromium 标准 API。

---

## 接入 OpenCode 网关

设置页里已经预置了 **OpenCode Go** 这个来源，填上 key 就能用：

| 字段 | 值 | 说明 |
| --- | --- | --- |
| Base URL | `https://opencode.ai/inference/go/openai/v1` | 插件自己拼 `/chat/completions`，别填整条 URL |
| API Key | `oc_sk_…` | OpenCode Console 的 Personal API key |
| 额外 Header | `x-opencode-session:` | **必须**。值留空 = 每次运行自动生成一个；网关缺这个头直接 400 `MissingSessionID` |
| 额外参数 | 不勾 | `thinking` / `reasoning_effort` 是 DeepSeek 官方扩展参数，网关不认，发了可能 400 |
| 模型 | `deepseek-v4.1-flash`、`glm-5.3`、`glm-5.3-flash`、`kimi-k3`、`grok-4.7` | 每行一个；只有勾了「看图」的模型才会收到截图 |

关于「看图」：它不是猜的。点模型行的「测」，插件会先发一句纯文字，再发一张红圆图问颜色；图片没送到（或模型不支持）就会把「看图」自动取消勾选，之后它自动退化成纯文字模式（元素清单 + 正文 + 坐标），`click_icon` 也会从工具列表里消失。

**协议范围**：只实现了 OpenAI 的 `chat/completions`（也就是 `/openai/v1` 这条线）。OpenCode 的 `gpt-*` 走 `/responses`、`claude-*` 走 `/anthropic` + Messages 协议，插件没做——要接得在 `src/deepseek.js` 里加一层协议适配，工作量大概是半天。

**会话头**：网关靠 `x-opencode-session` 做会话一致性和提示缓存。插件每次运行固定一个 `edge-agent-<uuid>`，同一次任务的多轮请求吃同一条路由；也可以填死一个字符串，那样所有任务共用一个会话。

**换成别的网关**（自建 vLLM、OpenRouter、one-api 之类）：点「+ 空白来源」，填 Base URL 和 Key，模型 id 照服务商写的填。只要它兼容 `chat/completions` + `tools` + `image_url`，就能直接用。

---

## 它能做什么

| 你这样说 | 它做的事 |
| --- | --- |
| 「在 Bing 搜索 DeepSeek V4，读前 3 条结果并总结」 | 打开 bing.com → 点搜索框 → 输入 → 回车 → 滚动读结果 → 总结 |
| 「点右上角那个蓝色的分享图标」 | 视觉定位 → 裁剪放大 → 确认 → 点中心 |
| 「把这个页面的表单按我给的资料填了」 | 逐个点输入框、输入、必要时选下拉框 |
| 「点页面右下角那个悬浮按钮」 | 用相对坐标 `(95%, 90%)` 点，窗口大小变了也不怕 |
| 「把当前页所有价格低于 300 的商品名字列出来」 | 滚动 + 读正文 + 汇总 |

它也能新开标签页、切标签页、前进后退刷新、等页面加载、在拿不准的时候反过来问你。

### 认图标这件事，两条路

1. **清单里有名字的**：`observe` 会把图标元素单独标出来（`#12 button ⟡图标 "分享" @(1180,42) 24×24`），模型直接 `click({ref:12})`，坐标是浏览器量出来的，一像素不差。
2. **清单里没有的**（canvas 画的、纯图片按钮、没名字的图标）：`click_icon` 走「视觉定位 → 裁剪放大 → 模型确认 → 点中心」。第二次确认是拿放大 4 倍的局部图问模型「红框里是不是你说的那个东西」，答 N 就不点、重新找。代价是每次多 2 次模型调用（约 1~3 秒、2~4k token），换来小图标不点偏。

面板里点开任意一张截图，鼠标移动时会显示 `(x, y)` CSS 坐标，点一下复制——想手动指定位置时直接说「点 (412, 318)」。

---

## 怎么工作的

```
┌──────────────────────┐
│ 侧边栏 (panel.html)  │  ← agent 循环、聊天记录、确认卡片都在这里
│  src/agent.js        │
└───────┬──────────────┘
        │ ① 观察                    ② 决策                    ③ 动作
        ▼                           ▼                          ▼
  截图 + 元素清单  ──────►  模型 API（OpenAI 兼容 /chat/completions） ──────►  chrome.debugger
  (Page.captureScreenshot)                                   (Input.dispatchMouseEvent /
                                                              Input.dispatchKeyEvent)
```

1. **观察**：`Page.captureScreenshot` 拿一张视口截图（缩放到和 CSS 像素 1:1），再用 `Runtime.evaluate` 扫一遍页面，列出视口内所有可交互元素——每个都带 `#编号`、角色、文字和**中心点坐标**。
2. **决策**：截图 + 清单一起发给当前选的模型（来源和模型在侧边栏右上角切换），模型通过 function calling 返回一个动作（`click` / `type` / `press` / `scroll` / …）。
3. **动作**：动作被翻译成 CDP 输入事件，打在真实标签页上。
4. **回填**：动作结果（页面变成什么样）作为 tool 消息回填，模型继续。任务结束时调用 `done` 给出最终答复。

**还有第二个入口**：MCP 桥接把同一批工具原样暴露给外部 agent（`src/bridge.js` + `mcp/server.mjs`），那条链路自己不做决策——决策在 opencode / DSH 那边。两条链路共用 `tools.js`，所以「点得准」的优化对两边同时生效。

**为什么同时给截图和元素清单**：光看截图，模型估坐标容易偏几个像素，点空；光看清单，遇到 canvas、纯图片按钮就瞎了。两个一起给，点得准也看得懂。截图超过 3 张会自动从上下文里回收，控制 token。

**为什么 agent 跑在侧边栏而不是 service worker**：MV3 的 service worker 会被浏览器随时回收，一个跑 30 秒的任务很容易被掐断；侧边栏是普通文档，只要开着就一直活着。副作用是关掉侧边栏 = 任务结束，这正好是一个好用的急停开关。

---

## 工具集

| 工具 | 作用 |
| --- | --- |
| `observe` | 截图 + 元素清单（含 `⟡图标` 标记）+ 页面概况（唯一能「看见」画面的工具） |
| `read_text` | 只读正文文字，比截图省 token |
| `click` | 真实鼠标点击：`ref`（清单编号）/ `x,y`（像素）/ `x_pct,y_pct`（相对位置） |
| `click_icon` | 按外观找图标：视觉定位 → 放大确认 → 点中心；清单里没有的图标用它 |
| `type` | 真实键盘输入，ASCII 逐字符发 `keyDown`，中文走 `insertText` |
| `press` | `Enter` / `Tab` / `Esc` / `Ctrl+A` / `ArrowDown` … |
| `scroll` | 鼠标滚轮 |
| `navigate` / `history` | 打开网址 / 前进后退刷新 |
| `select_option` | 原生 `<select>`（这种下拉在截图里看不到、鼠标也点不中，只能按值选） |
| `open_tab` / `switch_tab` / `close_tab` | 多标签页 |
| `wait` | 等加载、等动画 |
| `ask_user` | 遇到登录、验证码、拿不准的选项时问人 |
| `done` | 收尾并给最终答复 |

---

## 给外部 agent 用（MCP）

设置页里勾上「MCP 桥接」，把那条启动命令填进 MCP 客户端，浏览器就变成一组工具：

```
opencode / DSH / Claude Code
   │ stdio
   ▼
mcp/server.mjs  ──HTTP 长轮询(127.0.0.1:8766)──▶  offscreen 文档 ──消息──▶  service worker ──CDP──▶  标签页
```

`browser_observe` 返回截图 + 元素清单，`browser_click({ref: 5})` 就用真实鼠标点下去；`browser_zoom` 负责把小图标放大给人（或 agent）看。共 15 个工具，接入步骤和四种客户端的配置片段在 [mcp/README.md](mcp/README.md)。

安全上，这条通道**没有人可以点「允许」**，所以危险点击（支付/下单/删除/注销/转账）一律直接拦下报错，让调用方自己去问用户。

两种用法可以共存，但同一个标签页只能挂一个调试器——侧边栏任务在跑的时候，MCP 那边会附着失败，反之亦然。

---

## 安全与隐私

- **只动网页**：碰不到地址栏、下载弹窗、系统文件选择框、支付密码窗口、其他程序。
- **危险动作拦截**：点击前会命中检测该位置的元素；文字命中「支付 / 下单 / 删除 / 注销 / 转账 / buy / delete」等词时，侧边栏弹出确认卡片，你点「允许」才继续。可在设置里关，但没必要。
- **只能 http/https**：`javascript:`、`file:`、`chrome://` 一律拒绝。
- **数据去向**：截图和页面文字会发给你选的模型来源（DeepSeek 官方或 OpenCode 网关）。API Key 存在 `chrome.storage.local`，只在本机，不参与浏览器账号同步。
- **随时能停**：侧边栏的「停止」会立刻 abort 请求并解附调试器。

---

## 已知限制

- 需要 `debugger` 权限，所以同一个标签页开着 F12 DevTools 时无法附着（先关 DevTools）。
- 跨域 iframe 里的控件**能点**（坐标是真的），但不会出现在元素清单里。
- 每次 `observe` 截图前会把目标标签页切到前台（后台标签页在无头/最小化窗口里不产帧，截图会挂住）。所以任务进行时你切到别的标签页，会被切回来——这是有意的。设置里打开「后台工作」可以关掉这个行为：扩展不再抢前台，但后台标签页可能截不到图，`observe` 会自动退化成「元素清单 + 正文」，`click_icon` 也不可用；把标签页切回来截图就恢复。
- 原生 `<select>` 下拉、文件选择框、浏览器级对话框不在页面渲染层，鼠标点不到，靠 `select_option` 之类的兜底。
- 视口宽度大于 2560 时截图会等比缩小，坐标换算写在观察结果里。
- 深色模式、窄侧边栏、高 DPI 都测过，但不同站点 CSS 千奇百怪，遇到点不动的控件优先用 `read_text` 定位后再点。

---

## 开发

```
manifest.json          MV3 清单（debugger / tabs / sidePanel / storage）
background.js          service worker：首次安装打开设置页、工具栏点击开侧边栏、自测入口
src/settings.js        多来源（provider）配置：预设、迁移、当前模型解析、摊平视图
src/agent.js           agent 主循环（观察 → 决策 → 动作 → 回填），历史与截图剪枝
src/cdp.js             chrome.debugger 薄封装：附着、命令、事件、解附
src/capture.js         截图 + 缩放 + 坐标网格 + 裁剪放大（OffscreenCanvas，SW 和页面都能跑）
src/page.js            注入页面执行的只读脚本：概况、元素清单（含图标）、正文、命中测试、选下拉
src/tools.js           工具 schema + 执行（真实输入事件的实现都在这里）
src/vision.js          视觉定位：让模型给 bbox，再把那块裁出来放大确认
src/deepseek.js        OpenAI 兼容客户端（SSE + tool_calls 拼接 + 会话头 + 错误翻译）
src/keys.js            按键解析（"Ctrl+Shift+A" → CDP 参数）
src/loop-test.js       集成测试用的脚本化假模型（不联网）
src/bridge.js          MCP 桥接执行端：把外部命令翻成工具调用，串行执行
mcp/server.mjs         MCP server（stdio JSON-RPC）+ 给扩展用的本地长轮询端点
mcp/README.md          四种客户端的接入配置
offscreen.html/js      常驻长轮询（MV3 service worker 会被回收，所以放这儿）
sidepanel/             侧边栏 UI
options/               设置页（来源编辑、模型探测、桥接开关）
tests/                 单元测试 + 四个无头 Edge 端到端测试
tools/                 图标生成、界面预览、打包（pack.mjs）、策略安装/卸载脚本
dist/                  打包产物：.crx / .pem / updates.xml / 商店上传 zip / 策略脚本
```

### 测试

```powershell
node tests/unit.test.mjs     # 53 项纯逻辑：多来源设置/迁移/会话头、按键映射、SSE 解析、bbox、危险点击
node tests/e2e.mjs           # 21 项：真开无头 Edge，截图/清单/图标/点击/相对坐标/输入/换页/侧边栏/设置页
node tests/agent-loop.mjs    # 15 项：假模型驱动真 agent：ref 点击 + 视觉找图标 + 回填 + done
node tests/mcp-e2e.mjs       # 11 项：假 MCP 客户端 → server.mjs → 扩展 → CDP → 页面，含危险点击拦截
node tests/package-e2e.mjs   # 20 项：把 dist/stage 当扩展加载，跑完整自测（防打包漏文件）
node tools/preview.mjs       # 重新生成 docs/panel.png 与 docs/options.png
node tools/pack.mjs          # 打包：.crx + updates.xml + 商店 zip
```

`tests/e2e.mjs` 会真的启动 Edge、加载本扩展、开一个本地测试页，用 CDP 点它，然后断言页面状态；`tests/agent-loop.mjs` 用脚本化的假模型跑完整 agent 循环（不联网、不烧 token，走的是和线上一样的代码路径），包括 `click_icon` 的定位子调用；`tests/mcp-e2e.mjs` 则是完整的 B 方向链路，从 stdio 握手一路走到页面上真的多出「clicked」。当前 53 / 21 / 15 / 11 全绿。

> 在受限沙箱里跑会看到 `FATAL:mojo platform_channel Check failed: 拒绝访问`——那是命名管道被拦，不是扩展的问题，需要在普通终端里跑。

### 改模型 / 加来源

全部在设置页里加，不用改代码。代码里唯一要动的是 `src/settings.js` 的 `PRESETS`——如果你想给团队预置一个来源。

新增来源后记得点那个模型的「测」：只有探测到能收图片，「看图」才会被打勾；不勾的模型走纯文字模式（元素清单 + 正文），agent 会自动把 `click_icon` 从工具列表里摘掉。

---

## FAQ

**点「开始」报 401**：Key 没填或填错，去设置页重填。
**报 402**：账户余额不足（OpenCode 是按模型分别算额度的，某个模型用满不影响别的）。
**报 400 `MissingSessionID`**：OpenCode 的「额外 Header」里少了 `x-opencode-session`，或者值被清空了——留一个空值也行，插件会自动补。
**报 400 说 `thinking` / `reasoning_effort` 不合法**：某个来源的「额外参数」被勾上了；OpenCode 等网关要取消勾选。
**模型说看不到页面**：那个模型的「看图」没勾（跑一次「测」确认），此时只能靠元素清单和正文。
**MCP 调用 60 秒超时**：server 没起 / 端口或令牌和扩展设置不一致 / 桥接没启用。浏览器打开 `http://127.0.0.1:8766/health`，`connected: true` 才算通。
**MCP 报「这个操作需要人工确认」**：目标被判成危险按钮，外部 agent 模式不提供「允许」，让它先问你。
**报「调试器没有附着」/ 点不动**：DevTools 开着，或者页面是 `edge://`、扩展商店这类受限页。
**看不到「正在调试」提示条**：Edge 版本较老，或启动参数禁用了 infobar；不影响功能。
**想让它别问那么多**：设置里关掉「危险操作」确认——不建议。
**截图里是空白**：标签页被最小化或窗口在后台；把窗口拉到前台再试。

---

## License

MIT —— 用、改、商用、再发布都行，保留版权声明即可。见 [LICENSE](LICENSE)。
