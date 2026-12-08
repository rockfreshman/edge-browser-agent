# 上架操作手册

目标：让扩展从「开发者模式」变成「商店正常安装」——装的人不用开开发者模式，自动更新，没有「由你的组织管理」的徽章。

## 先说清楚：为什么非得上架

在这台机器上，除了商店，没有别的路：

| 方式 | 结果 |
| --- | --- |
| 企业策略强装本地 .crx | ❌ `chrome://policy` 显示 `[BLOCKED]`——Chromium 只在**受管理的 Windows**（AD 域 / Azure AD join / CBCM）上允许策略安装商店之外的扩展 |
| `--load-extension` 启动参数 | ❌ Chrome 品牌版直接忽略这个参数 |
| 注册表「外部扩展」 | ❌ 同样受商店限制，且会被默认禁用 |
| 开发者模式 | ✅ 但每次启动有提示条，且随时可能被禁用 |
| **商店** | ✅ 唯一同时满足「免开发者模式 + 自动更新 + 可分享」的路 |

## 两条商店，选一个

| | Edge Add-ons | Chrome Web Store |
| --- | --- | --- |
| 费用 | 免费 | $5 一次性 |
| 覆盖 | 只有 Edge | 只有 Chrome |
| 审核 | 1~3 个工作日 | 1~3 个工作日 |

扩展是同一份代码，两个商店都能上。只用 Edge 就上 Edge Add-ons（免费）；要用 Chrome 就上 Chrome Web Store。

## 步骤

### 0. 打包

```powershell
node tools\pack.mjs
```

产物：`dist/edge-browser-agent-store.zip`（上传用）。

### 1. 注册

- Edge：<https://partner.microsoft.com/dashboard/microsoftedge/> —— 免费，个人 Microsoft 账号即可
- Chrome：<https://chrome.google.com/webstore/devconsole> —— $5 一次性，需要绑定信用卡

### 2. 上传 zip

新项目 → 上传 `dist/edge-browser-agent-store.zip`。

### 3. 填资料

`store/listing.md` 里有可直接复制的：名称、简短描述（≤132 字符）、详细描述、分类、语言。

### 4. 隐私政策

已经发布好了，直接用这个 URL：

```
https://rockfreshman.github.io/edge-browser-agent/privacy.html
```

源文件是 `docs/privacy.md`，改完推上去几十秒自动重建（Pages 配置：main 分支 /docs）。

### 5. 截图

上传 `store/screenshot-1280x800.png`。

### 6. 权限理由

`store/permissions.md` 里每条权限都写好了，直接复制。重点是 `debugger` 那一条——这是唯一会让审核员停下来看的权限。

### 7. 提交，等 1~3 个工作日

审核可能回来的问题，提前准备好答案：

- **「为什么需要 debugger 权限？」** → `store/permissions.md` 第一条。
- **「这个扩展和别的浏览器自动化扩展有什么区别？」** → 它是给普通用户用的自然语言操作，不是给测试框架用的脚本录制。
- **「截图会发到哪里？」** → 用户自己配置的模型接口，开发者不收。
- **「能不能只申请 activeTab？」** → 不能：任务进行中需要跨步骤持续读取同一页面，`activeTab` 在导航后就失效；而且侧边栏与页面是两个上下文。

## 审核通过之后

- 用户点「添加至 Chrome」即可安装，不需要开发者模式；
- 以后更新：改 `manifest.json` 的 `version` → `node tools\pack.mjs` → 上传新 zip → 再等一次审核；
- 已安装的用户会自动更新。

## 常见坑

- **版本号必须递增**，同一个版本号不能重复上传。
- **zip 里不能有 `dist/`、`tests/`、`tools/`**——`pack.mjs` 已经排除了，产物是 31 个条目。
- **描述里别写「自动化测试」「爬虫」**，容易踩到「与单一用途不符」。
- **Edge Add-ons 上架不等于 Chrome 能用**，两个商店互相独立。
