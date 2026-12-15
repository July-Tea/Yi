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

读英文论文时，从 PDF 复制出来的文本往往排版错乱，边读边翻译还得在窗口间来回切换。

**Yi** 就是为了解决这个痛点而生的：把 PDF 拖进去，自动转换为排版干净的 Markdown，随后**左栏原文、右栏译文**，沉浸式对照阅读。

## 界面预览

| 对着原始 PDF 校对 | 源码与渲染同步编辑 |
| :---: | :---: |
| <img src="docs/screenshots/source.png" alt="原文页：左侧 PDF，右侧 Markdown"> | <img src="docs/screenshots/edit.png" alt="编辑页：左侧源码，右侧渲染结果"> |

## 核心功能

* **PDF 转 Markdown（支持断点续传）**：自动提取图片并保存至本地，由 AI 重构清晰版式。转换中途若遇网络中断可随时重试，AI 已整理好的部分无需重头再来。
* **自检、自修复，不用你通读复核**：每一块清洗结果都会由程序对照原文校验（丢段落、缺数字、表格掉行、凭空补写、重复输出）；没通过就带着“缺了什么”让模型重做，仍不行则交给主管模型，最后兜底保留原文，绝不静默丢内容。
* **对着 PDF 页面自动复核**：转换后让具备视觉能力的模型逐页对照 PDF 图片，补回遗漏、把被图表或分栏切开的段落接上、清掉页眉页脚碎片。模型只能提出“操作”，是否执行由代码按护栏决定——补写的文字必须能在该页 PDF 文本层里找到依据，删除只限重复内容。
* **自动命名**：转换完成后按文首识别论文原题（不翻译、不改写）作为侧边栏名称；你手动改过名的文档不会再被覆盖。
* **批量导入**：一次选择或拖入多个 PDF，按“同时处理篇数”排队处理，单篇失败不影响其他篇。可选“转换完成后自动翻译”（默认关闭）。
* **逐段双语对照与同步追踪**：哪段翻得不满意，支持单段重翻或直接手动修改。当你修改了原文，系统会自动标记对应译文为“已过时”，防止漏改。
* **开箱即用的 Markdown 编辑器**：内置编辑器支持所见即所得的修改，LaTeX 数学公式与复杂表格均可正常渲染。
* **轻量级文件夹管理**：通过新建文件夹与拖拽即可完成论文归类，上手零门槛。
* **本地优先，数据完全掌控**：没有专有数据库锁定。每篇文档都是一个独立的普通文件夹（默认存储于 `~/Documents/Yi 文档库`），随时可用其他工具打开或备份。

## 开始之前

* **系统要求**：目前仅支持 **macOS**。
* **前置配置**（需自行准备）：
  1. **Datalab API Key** 与 **Pipeline ID**（用于高精度解析 PDF 版面）。
  2. 任意 **OpenAI 兼容接口的 API Key**（用于版式整理与全文翻译）。
  3. （可选）**主管模型**：在「设置 → 服务」里再填一个更强、支持图片输入的模型，用来接手自检不过的块并做视觉复核；不填则由上面的模型兼任。
* **隐私说明**：使用过程中，PDF 文件将上传至 Datalab 进行解析，提取后的文本内容会发送至你配置的模型服务商；开启视觉复核时，PDF 的页面图片也会发送给复核所用的模型。

## 安装

推荐自己打包：代码和产物都在你手里，也不会被 macOS 拦截。不想装开发环境的话，可以直接下载现成的安装包。

### 方式一：自己打包（推荐）

需要先安装 [Node.js](https://nodejs.org)（建议 24）。

```bash
git clone https://github.com/July-Tea/Yi.git
cd Yi
npm install
cp .env.example .env   # 在 .env 中填入你的 API Key
npm run deploy         # 本地打包并自动安装至「应用程序」
```

日后更新代码，重新运行 `npm run deploy` 即可覆盖旧版本。

### 方式二：下载安装包

1. 到 [Releases](https://github.com/July-Tea/Yi/releases) 下载对应芯片的 dmg：Apple 芯片（M 系列）选 `arm64`，Intel 芯片选 `x64`。
2. 打开 dmg，把 Yi 拖入「应用程序」。
3. 安装包没有经过 Apple 公证，首次打开前需在「终端」执行一次：

   ```bash
   xattr -cr /Applications/Yi.app
   ```

   这条命令会清除下载时附带的隔离标记，请只对从本仓库下载的安装包使用。每次下载新版本覆盖安装后需要重新执行。
4. 打开 Yi，在「设置」中填入 API Key。

## 参与开发

```bash
npm run dev        # 启动开发模式
npm test           # 运行单元测试
npm run test:e2e   # 运行端到端测试（基于 Mock 服务，不消耗 API 额度）
```

* **技术栈**：Electron + TypeScript + React，UI 组件基于 shadcn/ui，核心编辑器采用 CodeMirror。
* **排错指南**：如遇运行问题，请查阅项目根目录下的 [AGENTS.md](AGENTS.md)。

## 许可证

[MIT](LICENSE)
