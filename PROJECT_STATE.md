# 逐页 V5 项目状态

- 版本 5.0.0；默认书库：Agent（学习）与 2026 军事理论题库（刷题，240 题）。军理数据为按原 PDF 参考答案校对版，原 PDF 一并保留。
- 运行入口 server.js；前端 public/app.js/public/style.css；桌面 electron/main.js。`npm install` 后 `npm run web` / `npm start`。
- V5 新能力：AI 自主分章/拆题，PDF 视觉识别，有限网络重试和逐页复用，选项交互与自动判题。单选/判断即时判题，多选提交；未知或推断答案待核对。
- 首次使用 V5 按 localStorage 的 zhuye-progress-release 标记清空旧学习状态与图解缓存，只执行一次。API 配置不属于学习进度，发行源码不预置真实 Key。
- 个人数据在用户目录；userdata、settings.json、.env、node_modules、dist 等禁止提交。视觉缓存仅保存在用户数据目录，不进入书籍包；修改识别提示词或渲染时增加缓存版本。
- 仅退役旧默认种子 handbook/military，不删除用户上传的同名书。新默认题库 ID 是 military-2026-verified。
- 必须保持三视图互斥、页签吸顶、目录换节滚动保持、书籍导入内部 ID 隔离、助教换书重置上下文、API 错误不回显 Key。
- 验证：111 项回归、15 项判题交互、V5 双书/原 PDF/API 空配置/一次性清零/继续保存专项通过。四张 V5 功能截图见 README；发行说明 docs/RELEASE_V5.md，需求摘录 docs/prompts/v5.md。
- 版本历史：v1–v4 标签保留，不得移动。V5 发布使用新的 v5 标签；提交与推送需用户明确授权。
- 精度边界：题库答案按材料参考答案核对，不是对事实的外部考证，识别文字仍可能误识；不宣称所有长文档视觉结果无错。
