# 逐页 v1

把三本厚书拆成章节，再把每一章拆成可以读完的小步。一个 Windows 上双击就能打开的本地读书应用。

## 功能截图

| 书架首页 | Agent 分步阅读 |
|---|---|
| ![书架首页](docs/screenshots/01-书架首页.jpg) | ![Agent 分步阅读](docs/screenshots/02-Agent分步阅读.jpg) |

| 阅读步骤 | 标记已读 |
|---|---|
| ![阅读步骤](docs/screenshots/03-阅读步骤.jpg) | ![标记已读](docs/screenshots/04-已读完成.jpg) |

| AI 助教 | 军理课冲刺 |
|---|---|
| ![AI 助教](docs/screenshots/05-AI助教.jpg) | ![军理课冲刺](docs/screenshots/06-军理课冲刺.jpg) |

![窄屏适配](docs/screenshots/07-窄屏适配.jpg)

## 功能

- 固定书架：Agent、本科生手册、军理课。
- 章节目录：按组折叠，支持长目录滚动。
- 分步阅读：每一节自动切成多个阅读步骤，一次只显示一步。
- 阅读导航：上一步 / 下一步 / 上一节 / 下一节 / 标记已读。
- 本地进度：阅读位置、完成状态、上次读到的书和章节都会保存。
- 军理冲刺：7 天题库、考试倒计时、单题显示答案、显示全部答案。
- AI 页面助教：DeepSeek 流式回答，自动带上当前书籍与章节上下文。
- Windows 桌面壳：Electron 单实例窗口，内置本地 Node 服务。

## 运行

```bash
npm install
npm start        # 打开 Electron 桌面窗口
npm run web      # 启动本地服务，浏览器访问 http://127.0.0.1:5301
```

要求：Windows 10/11、Node.js 18+。应用运行时除 Electron 外没有第三方依赖。

## 打包

```bash
npm run pack
```

产物：

```text
dist\逐页-v1-win32-x64\逐页-v1.exe
```

打包脚本会先检查 `逐页-v1.exe` 是否正在运行，再校验前端、数据、服务端和主进程文件是否完整复制。

## 目录

```text
zhuye-v1/
├─ electron/main.js         Electron 主进程、端口探测、单实例锁
├─ public/
│  ├─ index.html            页面骨架与 SVG 图标
│  ├─ style.css             纸面阅读视觉、响应式布局
│  ├─ app.js                书架、阅读器、题库、AI 抽屉
│  └─ data/
│     ├─ agent.json         12 组 / 91 节
│     ├─ handbook.json      3 组 / 50 节
│     └─ military.json      7 天 / 197 题
├─ server.js                本地 HTTP 服务与 DeepSeek 流式代理
├─ tools/pack.js            一键打包与产物校验
└─ PROMPT-v1.md             生成项目时使用的需求提示词
```

## AI 配置

仓库里不包含真实 API Key。程序按以下顺序读取：

1. 环境变量 `DEEPSEEK_API_KEY`
2. 项目根目录的 `.env`（已被 `.gitignore` 忽略）
3. 桌面上的 `API.txt`

首次运行可以复制模板：

```powershell
Copy-Item .env.example .env
# 编辑 .env，填写自己的 DEEPSEEK_API_KEY
npm start
```

也可以直接把 Key 写进桌面的 `API.txt`，程序启动时会自动读取。不要提交 `.env`、`API.txt` 或任何真实密钥。

接口地址为 `https://api.deepseek.com/chat/completions`，模型为 `deepseek-chat`。AI 只接收当前书籍、当前章节摘要和最近对话，不会上传整本书。

## 数据说明

三份 JSON 已从原始 PDF 清洗成固定结构，开箱即用。军理课的考试日期写在 `public/data/military.json` 的 `examDate` 字段；如果日期已经过去，服务端启动时会自动顺延 7 天，方便演示倒计时。

## 验收清单

- 首页出现 3 本书，书卡高度一致。
- 打开 Agent，目录显示 12 个组；展开后共 91 节。
- 阅读页右侧出现分步导轨，左右方向键可以翻步。
- 最后一步可以标记已读；刷新页面后进度仍在。
- 军理课首页显示 7 天后考试；每天 30 题左右，单题和全部答案都能展开。
- AI 抽屉可以打开、快捷提问、流式输出、清空对话。
- 1440px 桌面与 390px 窄屏都没有横向滚动。