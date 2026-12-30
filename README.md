<div align="center">

<img src="logo/logo.svg" width="112" alt="Yi 的 Logo">

# Yi

**把 PDF 变成干净的 Markdown，左栏原文、右栏译文，对着读。**

![platform](https://img.shields.io/badge/platform-macOS-lightgrey) ![license](https://img.shields.io/badge/license-MIT-green)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/compare-dark.png">
  <img src="docs/screenshots/compare.png" alt="对照阅读：左栏英文原文，右栏中文译文">
</picture>

</div>

从 PDF 里复制出来的论文，断行、页眉和乱掉的公式混在一起，翻译还得在几个窗口间来回切。Yi 把这些放进一个窗口：拖进 PDF，得到干净的 Markdown，然后翻译、批注、记笔记。

## 能做什么

### 交给 Agent 转录

定个目标，它自己逐页看、抄写、裁图，直到做完。过程和稿子实时可见，哪里不对，直接说一句。它只能动这一篇的工作文件夹，要联网会先问你。一次最多同时转录 2 篇，其余排队。

<img src="docs/screenshots/transcribe.png" alt="转录进行中：左边是 Agent 的过程，中间是原 PDF，右边是写到一半的稿子">

### 边读边问，边记笔记

划线、写评论，让 AI 在旁边回答，原文和译文两边同步标记；笔记和论文并排，你和 AI 写在同一页上。

<img src="docs/screenshots/notes.png" alt="预览页：正文上有高亮和评论，右边是这篇论文的笔记">

### 想改哪里，直接说

在「提问」里说要改什么，会自动交给「修改」去做。改动列成一张单子，采纳之前稿子不变，采纳了也能撤回。

<img src="docs/screenshots/ask.png" alt="提问栏里的改动单：删掉和新增的字标在原句里，可以采纳或放弃">

### 还有这些

- **逐段对照翻译**：不满意就单段重译或自己改；原文改了，对应的译文会标出来。
- **公式、表格、图片都能编辑**：支持合并单元格，图文可以拖成并排。
- **整库查找**：一次查遍所有文档的标题、原文和译文。
- **文件都是你的**：每篇就是一个普通文件夹，里面是 Markdown 和图片，随时能用别的软件打开。

## 开始之前

- 一台 **Mac**，目前只支持 macOS。
- 一个**模型**，三选一，在「设置 → 服务」里配置：
  - 任意 OpenAI 兼容接口，要支持工具调用和图片输入；
  - 电脑上装好的 Claude Code；
  - 电脑上装好的 Codex。

  后两种登录了订阅，或者自己配了三方接口，都能用。
- 想用更快或更便宜的模型翻译，可以另外指定一个。

转录时，页面图片和文字会发给你选的模型；翻译和对话时，发送的是相关文本。除此之外，文档只存在你的电脑上。

## 安装

### 自己打包（推荐，不会被 macOS 拦截）

需要先安装 [Node.js](https://nodejs.org)（建议 24）。

```bash
git clone https://github.com/July-Tea/Yi.git
cd Yi
npm install
cp .env.example .env
npm run deploy         # 打包并装进「应用程序」
```

装好后在「设置 → 服务」里选模型。以后更新代码，重新运行 `npm install` 和 `npm run deploy` 即可。

### 下载安装包

1. 到 [Releases](https://github.com/July-Tea/Yi/releases) 下载 dmg：M 系列芯片选 `arm64`，Intel 芯片选 `x64`。
2. 把 Yi 拖进「应用程序」。
3. 安装包没有经过 Apple 公证，每次安装或更新后，先在「终端」执行一次（只对从本仓库下载的安装包这样做）：

   ```bash
   xattr -cr /Applications/Yi.app
   ```

## 参与开发

```bash
npm run dev        # 启动开发模式
npm test           # 运行单元测试
npm run test:e2e   # 运行端到端测试（基于 Mock 服务，不消耗 API 额度）
```

* **技术栈**：Electron + TypeScript + React，UI 组件基于 shadcn/ui，核心编辑器采用 CodeMirror。

## 致谢

感谢 [Pi](https://github.com/earendil-works/pi)，Yi 的 Agent 都建立在它之上。

## 许可证

[MIT](LICENSE)
