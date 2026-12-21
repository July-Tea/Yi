# PDF 原文定位 Implementation Plan

**Goal** 在原文页用点击双向定位，并在阅读设置中统一控制编辑页和原文页。

**Architecture** PDF.js 提取可搜索文字的页面几何。共享匹配模块输出置信度与区域。主进程提供有边界的 OCR 和文档索引缓存。原文页协调点击、提示、跳转和取消。

**Tech Stack** Electron、React、PDF.js、OCRmyPDF、Vitest、Playwright。

- [ ] 实现并验证匹配、重复文本保守降级与双栏组织。
- [ ] 接入 OCR 工具检测、按页识别、进程清理、缓存和设置。
- [ ] 接入两栏单击定位、选区保护、提示和目标高亮。
- [ ] 跑构建、单测及 Electron 回归，并用真实 OCR 验证。
