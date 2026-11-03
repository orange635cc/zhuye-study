# 逐页 · 分章节带学

把一本厚书拆成「章节 → 小步 → 自测」的学习桌面应用。默认内置《Agent：AI Agents in Depth（中文版）》，也可以上传自己的 PDF / Word / EPUB / TXT / Markdown，当场做成同样结构的书。

- 默认书库只有一本《Agent》，不再附带本科生手册和军理题库。
- 学习模式和刷题模式分两个书架。
- 阅读 / 图解 / 要点卡片三个视图页签固定在顶部，翻到任何位置都能直接切换。
- AI 助教、智能拆卡、AI 图解可以分别配置 API，也可以让后两者继承主 API。

## V4 功能展示

> 截图来自 V4 源码实际运行，对应本次迭代新增或修改的功能。

### 1. 默认书库只剩《Agent》
![首页：默认只保留《Agent》](docs/screenshots/01-home.png)
首页只保留一本内置书，本科生手册、军理题库和考试倒计时都已移除；右侧是学习 / 刷题两个书架。

### 2. 阅读 / 图解 / 要点卡片固定在顶部
![阅读页：三个视图标签固定在顶部](docs/screenshots/02-reader-sticky-tabs.png)
三个视图标签吸顶，滚动到章节任何位置都能直接切换，不用再滑回顶部。

### 3. AI 图解：按本节内容生成结构图
![AI 图解](docs/screenshots/03-ai-diagram.png)
图解会生成输入、机制、中间结果、输出和反馈 / 失败边界，不再只是把目录排成树。

### 4. 图解点击放大
![图解放大查看](docs/screenshots/04-diagram-lightbox.png)
点击图解可全屏查看，支持 Esc、点击遮罩关闭，大图可横向和纵向滚动。

### 5. 知识卡片收藏
![知识卡片星标收藏](docs/screenshots/05-card-favorites.png)
每张卡片右上角可点星标收藏，工具栏可切换「只看收藏」。

### 6. 按章节 AI 重做卡片
![按章节选择 AI 重做](docs/screenshots/06-smart-redo-by-chapter.png)
普通方式制作的书，可以多选或全选章节，只让选中的章节调用智能拆卡重新制作。

### 7. 书签
![书签](docs/screenshots/07-bookmarks.png)
书签会记住章节、当前视图和阅读位置，恢复后回到原处，也可以单条删除。

### 8. 多 API 配置
![多 API 配置](docs/screenshots/08-api-settings.png)
主 API、智能拆卡 API、AI 图解 API 可以分别设置 Base URL、模型和 Key；后两者不单独配置时继承主 API。源码处于未配置状态。

### 9. 窄屏布局
![窄屏布局](docs/screenshots/09-narrow-layout.png)
窄屏下固定标签栏和卡片星标仍然可见，不会互相遮挡。
## 快速开始

```bash
npm install
npm run web      # 浏览器访问 http://127.0.0.1:5177
npm start        # Electron 桌面窗口
```

V4 采用源码迭代方式验证，不要求重新打包 exe；`dist/` 中如有旧产物，仅作历史版本参考。

## 主要功能

### 1. 分章节、分步骤阅读

- 左侧树形目录细到小节，支持搜索、展开 / 收起、滚动联动高亮。
- 每一节按标题和段落拆成若干步，步骤导轨跟随滚动，点一下跳到对应段落。
- 底部固定「上一节 / 完成本节 / 下一节」，进度自动保存在本机。

### 2. 阅读 / 图解 / 要点卡片

- **阅读**：原文按步骤排版，支持小节锚点跳转。
- **图解**：本节结构图 + AI 生成的流程图 / 概念关系图 / 时间轴，Mermaid 在本地渲染并缓存。
- **要点卡片**：从正文提炼关键词和要点；智能制作的书优先展示 AI 拆出的知识卡片。
- 三个页签吸顶显示，滚动阅读时不会消失；切换后只显示当前视图，不会把原文再重复一遍。

### 3. AI 助教

- 右侧常驻对话栏，自动携带当前书籍、章节标题和正文摘录。
- 支持流式输出、常用追问按钮、刷题时针对单题提问。
- 调用「主 API」。

### 4. 新增书籍与智能制作

- 支持 PDF、DOCX、EPUB、TXT、Markdown。
- 学习模式：按目录 / 标题 / 自然段切节，生成步骤和细目。
- 刷题模式：切题、拆选项、识别答案，支持自测、错题本和掌握情况统计。
- 普通制作：用固定规则拆节、拆卡片。
- 智能制作：调用「智能拆卡 API」把每节拆成知识卡片；失败会自动降级为普通卡片，并在导入结果里提示。
- 扫描版 PDF 会先走本机 Windows OCR，识别文字后重新排版。

### 5. 导出与导入

任意一本书都可以导出为 `.zhuye` 分享包，包含书籍 JSON 和原始文件；对方在首页「导入书籍包」即可使用。API Key 不会写进书籍或导出包。

## API 设置

打开右上角「设置」，有三组独立的 Provider：

| 用途 | 默认行为 | 可配置项 |
|---|---|---|
| 主 API | AI 助教使用 | Base URL、模型、API Key |
| 智能拆卡 API | 未单独配置时继承主 API | Base URL、模型、API Key |
| AI 图解 API | 未单独配置时继承主 API | Base URL、模型、API Key |

- 兼容 DeepSeek、OpenAI 以及任何提供 OpenAI 风格 `/chat/completions` 的服务。
- Base URL 可以填 `https://api.deepseek.com`、`https://api.openai.com/v1` 或自建网关地址；如果已经以 `/chat/completions` 结尾，会直接使用。
- 可选 API 勾选「使用主 API」时不保存单独配置；取消勾选后，留空的字段会继续继承主 API。
- 可选 API 的 Key 留空时，会使用主 API 的 Key；填了则使用自己的 Key。
- Key 只保存在本机用户数据目录的 `settings.json`，界面只显示掩码。也可以通过环境变量 `AI_API_KEY`、`AI_BASE_URL`、`AI_MODEL`（兼容 `OPENAI_*` / `DEEPSEEK_*`）提供默认值。
- 源码、书籍 JSON、导出包和日志中都不包含真实 Key。

## 数据目录

| 运行方式 | 用户数据 |
|---|---|
| Electron | `%APPDATA%\逐页\` |
| `npm run web` | `study-app\userdata\` |

其中 `books/` 存书籍 JSON，`files/` 存上传的原始文件，`catalog.json` 是书目，`settings.json` 是本机 API 配置。首次启动只会播种《Agent》一本内置书；旧版本遗留的内置《本科生手册》《军理题库》会在启动时清理，用户自己上传的同名书不会被误删。

## 目录结构

```text
study-app/
├─ server.js                 # 零依赖 Node HTTP 服务、书库 API、AI 代理
├─ electron/main.js          # Electron 主进程
├─ public/
│  ├─ index.html
│  ├─ app.js                 # 前端全部逻辑
│  ├─ style.css
│  ├─ data/                  # 内置 Agent 书与目录
│  └─ vendor/mermaid.min.js  # 本地图解渲染
├─ src/                      # 文档抽取、建书、OCR、ZIP
└─ tools/                    # 打包与验证脚本
```

## 验证

```bash
node --check server.js
node --check public/app.js
```


V4 已用临时数据目录完成浏览器与接口验证：

- 首页只有一本《Agent》，无军理倒计时、无本科生手册。
- 阅读页滚动后三个视图页签仍吸顶，切换视图不会回到页面顶部。
- 主 API、智能拆卡 API、AI 图解 API 分别请求到各自配置的地址和模型；图解 Key 留空时正确继承主 API。
- 设置接口只返回掩码，书籍 JSON 和 `.zhuye` 导出包中扫描不到测试 Key。

## 迭代提示词

v1–v4 的开发提示词按版本归档在 [`docs/prompts/`](docs/prompts/README.md)，保留原文。
