# AGENTS.md

## 调试日志（不在界面中暴露）

- 主日志：`~/Library/Logs/Yi/main.log`（5MB 轮转为 `main.old.log`；未打包运行时可用 `YI_LOG_DIR` 改目录，端到端测试用它写进各自的临时目录）。记录启动环境、每次 IPC 调用与耗时、Datalab / 模型请求的状态与耗时、转换与翻译的每个阶段、文件夹与文档操作，以及渲染进程的报错、无响应与崩溃。
- 每篇文档另有 `debug.log`（在该文档文件夹内），只含这篇文档的转换与翻译过程。
- 开发模式（`npm run dev`）下控制台同步输出 debug 级别。
- 隐私约定（改日志代码时必须遵守）：密钥在落盘前统一脱敏；不记录文档正文和译文，只记录长度、数量、耗时与状态。对话 Agent 的消息、用户的偏好原文、整理与复核留下的疑问、全局查找的查找词同样不进日志（`chat:*`、`memory:*`、`locationOcr:*`、`search:*` 在 IPC 日志里只记通道名、耗时与成败，不记参数和错误内容）。对话记录 `chat.json`、整理与复核留下的疑问 `review-questions.json`、复核快照 `review-baseline.txt` 只存在文档文件夹里，不进日志。
- 图片工具（对话 Agent 的 `crop_image` 等）只能改当前文档 `assets/` 下的图片，改前自动备份到 `.image-history/`；不要给 Agent 接 `bash`、`write` 之类通用的执行或写入工具——论文正文是不可信输入。
