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
* **自检、自修复，不用你通读复核**：每一块清洗结果都会由程序对照原文校验（丢段落、缺数字、表格掉行、凭空补写、重复输出）；没通过就带着“缺了什么”让模型重做，仍不行就把 PDF 原页的图片交给 Agent 模型对照着重做；还是不行则保留这一块原文，并列进「需要你确认」，绝不静默丢内容。
* **找回被抽坏的图**：矢量图常被提取成一堆空格子的“假表格”。Yi 会认出它们，按图号在 PDF 上找到原图并截回来；找不准的保持原样，不乱配。
* **需要你确认的地方一键直达**：整理和复核都拿不准的地方列在 Agent 面板里，点一条跳到稿子里那一处，点页码打开 PDF 对应位置并高亮。
* **并行 Agent 复核**：清洗后由几个基于 [Pi](https://github.com/earendil-works/pi) 的 Agent 分段并行核对，再由一个终审 Agent 看全篇。它们对着 PDF 页面补回遗漏、接上断段、整理文首、标题层级和脚注。Agent 只能读写自己那份工作文件（没有命令行工具）；改完丢了正文、编了内容或删了图，就退回改前版本。
* **自动命名**：转换完成后按文首识别论文原题（不翻译、不改写）作为侧边栏名称；你手动改过名的文档不会再被覆盖。
* **批量导入**：一次选择或拖入多个 PDF，按“同时处理篇数”排队处理，单篇失败不影响其他篇。可选“转换完成后自动翻译”（默认关闭）。
* **逐段双语对照与同步追踪**：哪段翻得不满意，支持单段重翻或直接手动修改。当你修改了原文，系统会自动标记对应译文为“已过时”，防止漏改。
* **开箱即用的 Markdown 编辑器**：内置编辑器支持所见即所得的修改，LaTeX 数学公式与复杂表格均可正常渲染。可像普通编辑器一样跨段选择（拖选、`Shift` + 点击或方向键）、复制粘贴，段首退格与段尾删除会合并段落；`⌘A` 先选本段，再按一次选全文。
* **读得舒服**：字体、字号、行距、版心宽度和纸张颜色可调；`⌘+` / `⌘-` 调字号，`⌘,` 开设置；`⌘B` 收起或展开左侧边栏，给正文让出整个窗口；双指轻点两下（或捏合）放大；右侧目录跟随当前章节；指到脚注、文献引用（`[12]` 或“作者, 年份”）和“图 3”“表 1”上即可预览，点一下跳过去；记住每篇读到哪了。
* **导出 Markdown**：原文或译文，一键复制，或连同图片存成文件；在左侧多选后可批量导出。
* **正文右键菜单**：选中文字后可复制、剪切、粘贴、查找或引用到 Agent 对话；在某一段上右键可编辑、插入、合并、删除（`⌘Z` 撤销），翻译页可重译或改译文；点在公式、链接、图片或表格上，可复制 LaTeX、链接、原图，或能直接贴进 Excel 的表格。
* **查找与替换**：`⌘F` 查找、`⌥⌘F` 替换，支持区分大小写、全字匹配和正则（`$1` 引用分组），`⌘G` / `⇧⌘G` 跳转。编辑页改正文，翻译页改译文（适合统一术语），替换可撤销。
* **轻量级文件夹管理**：文档和文件夹都能拖动归类、调整先后，支持多选一起拖；也可以按最近更新、标题或发表年份排序。
* **本地优先，数据完全掌控**：没有专有数据库锁定。每篇文档都是一个独立的普通文件夹（默认存储于 `~/Documents/Yi 文档库`），随时可用其他工具打开或备份。

## 开始之前

* **系统要求**：目前仅支持 **macOS**。
* **前置配置**（需自行准备）：
  1. PDF 提取二选一：**Datalab API Key** 与 **Pipeline ID**（云端，精度高、保留插图）；或在「设置 → 服务」里一键安装本机的 **Marker**（免费，需要先有 [uv](https://docs.astral.sh/uv/)，即 `brew install uv`）。Marker 只在转换时启动，转完即退出，不常驻后台。默认的「均衡」模式还需要 llama.cpp（`brew install llama.cpp`），没装时会退回快速模式，而快速模式不提取插图；设置页会检测并提示。
  2. **Agent 模型**：任意 OpenAI 兼容接口的地址、模型与 API Key，在「设置 → 服务」里填写；用于对照原页重做、复核和对话，需支持工具调用和图片输入。
  3. （可选）**清洗与翻译模型**：想用更快或更便宜的模型做版式整理和全文翻译时单独指定；不填则用 Agent 模型。
* **隐私说明**：选用 Datalab 时，PDF 文件将上传至 Datalab 进行解析（选用本机 Marker 则 PDF 不出本机）；提取后的文本内容会发送至你配置的模型服务商；整理时遇到反复校验不过的内容，以及开启 Agent 复核时，PDF 的页面图片也会发送给 Agent 模型。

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

## 致谢

感谢 [Pi](https://github.com/earendil-works/pi)，Yi 的复核 Agent 就建立在它之上。

## 许可证

[MIT](LICENSE)
