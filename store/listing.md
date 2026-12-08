# 商店资料（复制粘贴用）

## 基本信息

| 字段 | 值 |
| --- | --- |
| 名称 | 浏览器助手 · Browser Agent |
| 版本 | 0.2.0 |
| 分类 | 生产力工具（Productivity） |
| 语言 | 中文（简体） |
| 官网 / 支持 | https://github.com/rockfreshman/edge-browser-agent |

## 简短描述（Chrome Web Store ≤132 字符）

```
让模型看见当前网页，并用真实的鼠标键盘替你操作：截图观察 + CDP 输入事件，支持 DeepSeek / OpenCode 等 OpenAI 兼容模型。
```

## 详细描述

```
一句话：模型看得见你的网页，也能真的去点。

它不是「读一遍网页然后告诉你该点哪」，而是通过 Chrome DevTools Protocol 发出真实的鼠标、键盘事件——mousePressed / mouseReleased / keyDown / insertText，网页那边收到的是和你自己点击完全一样的事件。

■ 怎么工作
1. 观察：截取当前视口，并列出页面上所有可交互元素（按钮、输入框、链接，带编号和中心坐标）
2. 决策：把截图和清单发给你配置的模型，模型返回一个动作
3. 执行：动作被翻译成 CDP 事件，打在真实标签页上
4. 回填：把「页面变成什么样」告诉模型，继续下一步，直到任务完成

■ 能做什么
· 「在 Bing 搜 X，读前 3 条结果并总结」
· 「把这个表单按我给的资料填了」
· 「点右上角那个蓝色的分享图标」——按外观找图标，先裁剪放大确认，再点
· 「点右下角那个悬浮按钮」——相对坐标，窗口大小变了也不会错
· 新开/切换标签页、前进后退、原生下拉框、等待加载

■ 安全
· 点击「支付 / 下单 / 删除 / 注销 / 转账」这类按钮前会弹确认，你点允许才继续
· 只能操作 http/https 页面，碰不到浏览器地址栏、系统弹窗、文件选择框
· 随时可以按「停止」立刻打断

■ 模型
需要你自己填一把 API Key。内置 DeepSeek 官方和 OpenCode 网关两个来源，也可以填任何 OpenAI 兼容的 /chat/completions 地址（自建 vLLM、中转都行）。设置页有「测」按钮，会先测文字再测图片，直接告诉你这个模型能不能收截图。

■ 隐私
扩展没有自己的服务器。截图和页面文字只发给你自己配置的模型接口，API Key 只存在本机。详见隐私政策。

■ 开源
MIT 许可，代码在 https://github.com/rockfreshman/edge-browser-agent
```

## 截图

`store/screenshot-1280x800.png`（1280×800，Chrome Web Store 要求的最小尺寸之一）。

## 隐私政策 URL

把 `store/privacy-policy.md` 的内容发布到一个公开 URL。最省事的做法是开 GitHub Pages：

1. 仓库 Settings → Pages → Source 选 `main` / `/docs`（或新建 `docs/privacy.md`）
2. 得到 `https://rockfreshman.github.io/edge-browser-agent/...`

也可以直接贴到 GitHub 的 Gist，用它的 raw 链接。

## 提交时会被问到的几个问题

**单一用途说明（Single purpose）**

```
在当前网页上代替用户执行操作：由用户配置的模型决定点哪里、输入什么，扩展通过 Chrome DevTools Protocol 发送真实的鼠标键盘事件。
```

**权限理由**

见 `store/permissions.md`。

**远程代码（Remote code）**

```
否。所有代码都在扩展包内，不加载、不执行任何远程脚本。
```

**数据使用（Data usage）**

```
扩展会在用户启动任务后读取当前页面的截图和文字，并发送到用户在设置中自行填写的模型接口地址。
不收集与任务无关的数据，不出售、不共享、不用于广告。
```
