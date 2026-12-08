# MCP 桥接

把**你已经开着的 Edge** 变成 MCP 工具集，让 opencode / Claude Code / DSH 这类 agent 直接驱动它——不需要它们自己会截图、会算坐标。

```
opencode / DSH / Claude Code
        │  stdio（MCP JSON-RPC）
        ▼
  mcp/server.mjs          本地 HTTP 长轮询端点（127.0.0.1:8766）
        │  GET /poll · POST /result
        ▼
  扩展 offscreen 文档      常驻，不被 MV3 回收
        │  chrome.runtime 消息
        ▼
  service worker          chrome.debugger
        │  CDP
        ▼
      标签页               真实鼠标键盘事件
```

## 三步接上

1. **扩展设置页** →「MCP 桥接」→ 勾「启用」→ 点「生成」拿一个令牌 → 保存。页面上的「启动命令」就是下面要用的命令，可以直接复制。
2. 把那条命令填进 MCP 客户端（见下）。
3. 侧边栏内置助手照常可用；**两者不要同时占用同一个标签页**（`chrome.debugger` 一个标签页只能挂一个）。

命令长这样：

```
node "<项目路径>\mcp\server.mjs" --port 8766 --token <令牌>
```

## 客户端配置

### opencode

`opencode.json`（或 `~/.config/opencode/opencode.json`）：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "browser": {
      "type": "local",
      "command": ["node", "<项目路径>/mcp/server.mjs", "--port", "8766", "--token", "<令牌>"],
      "enabled": true
    }
  }
}
```

### Claude Code

```bash
claude mcp add browser -- node "<项目路径>\mcp\server.mjs" --port 8766 --token <令牌>
```

### Claude Desktop

```json
{
  "mcpServers": {
    "browser": {
      "command": "node",
      "args": ["<项目路径>/mcp/server.mjs", "--port", "8766", "--token", "<令牌>"]
    }
  }
}
```

### DSH

在 profile 的 `cordis.patch.yml` 里加一条（和你已有的 alphaxiv 那条同一个插件，只是换成 stdio）：

```yaml
- insert:
    - id: mcp-browser
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: browser
        transport: stdio
        command: node
        args:
          - <项目路径>\mcp\server.mjs
          - --port
          - '8766'
          - --token
          - <令牌>
        toolCallTimeoutMs: 120000
        failOnStartupError: false
```

> `command` / `args` 的字段名按你那个版本的 `dsh-mcp-client` schema 核对一下；`transport: stdio` 是这套客户端支持的形态。

## 工具

| 工具 | 作用 |
| --- | --- |
| `browser_status` | 桥接状态、当前接管哪个标签页 |
| `browser_observe` | 截图 + 可交互元素清单（带 `#编号` 和 CSS 坐标）+ 页面概况 |
| `browser_zoom` | 把截图某块裁出来放大 1~6 倍，辨认小图标 / 读小字 |
| `browser_read_text` | 只读正文文字 |
| `browser_click` | 真鼠标点击：`ref` / `x,y` / `x_pct,y_pct` |
| `browser_type` | 真键盘输入（可先点某个 ref 再输入、可回车提交） |
| `browser_press` | `Enter` / `Tab` / `Ctrl+A` … |
| `browser_scroll` | 滚轮 |
| `browser_navigate` / `browser_history` | 打开网址 / 前进后退刷新 |
| `browser_select_option` | 原生 `<select>`（截图里看不到、鼠标点不中） |
| `browser_open_tab` / `browser_switch_tab` / `browser_close_tab` | 多标签页 |
| `browser_wait` | 等待 |

`browser_observe` 返回的文本里每个元素长这样：

```
#5 button ⟡图标 "分享" @(616,378) 64×64
```

`@(616,378)` 就是 CSS 坐标，直接 `browser_click({x:616,y:378})`；或者 `browser_click({ref:5})`。**ref 在同一个标签页的后续调用里一直有效**，直到页面导航或下一次 observe。

## 安全

- 只监听 `127.0.0.1`，不对外网开放；建议设置令牌——本机任何进程知道端口 + 令牌就能驱动浏览器。
- **危险点击一律拦截**：命中「支付 / 下单 / 删除 / 注销 / 转账」的点击会直接返回错误（外部 agent 模式没有人能点「允许」）。外部 agent 想做得更彻底，应该自己先问用户。
- 接管期间 Edge 顶部有「正在调试此浏览器」提示条，这是 `chrome.debugger` 的固定提示。
- 关掉设置里的开关，长轮询立刻停止，浏览器不再响应任何 MCP 调用。

## 排错

**工具调用 60 秒超时**：九成是 `server.mjs` 没起、端口不一致、令牌不一致，或者扩展里没勾「启用」。先用浏览器打开 `http://127.0.0.1:8766/health`，看 `connected` 是不是 `true`。
**`/health` 打不开**：server 没跑起来（它应该由 MCP 客户端拉起，别手动开也行）。
**报「找不到可操作的普通网页」**：当前活动标签页是 `edge://`、扩展商店之类的受限页，切一个普通网页。
**报「这个操作需要人工确认」**：目标按钮被判成危险动作，换点别的，或者让用户自己点。
**和侧边栏同时用报附着失败**：同一个标签页只能挂一个调试器，等那边任务结束（或点停止）再试。
