# AGENTS.md

## 调试日志（不在界面中暴露）

- 主日志：`~/Library/Logs/Yi/main.log`（5MB 轮转为 `main.old.log`；未打包运行时可用 `YI_LOG_DIR` 改目录，端到端测试用它写进各自的临时目录）。记录启动环境、每次 IPC 调用与耗时、Datalab / 模型请求的状态与耗时、转换与翻译的每个阶段、文件夹与文档操作，以及渲染进程的报错、无响应与崩溃。
- 每篇文档另有 `debug.log`（在该文档文件夹内），只含这篇文档的转换与翻译过程。
- 开发模式（`npm run dev`）下控制台同步输出 debug 级别。
- 隐私约定（改日志代码时必须遵守）：密钥在落盘前统一脱敏；不记录文档正文和译文，只记录长度、数量、耗时与状态。对话 Agent 的消息、用户的偏好原文、整理与复核留下的疑问、全局查找的查找词同样不进日志、用户的高亮、评论与笔记（`chat:*`、`memory:*`、`locationOcr:*`、`search:*`、`marks:*`、`notes:*`、`figures:*` 在 IPC 日志里只记通道名、耗时与成败，不记参数和错误内容）。对话记录 `chat.json`（修改）与 `chat-ask.json`（研究）、Agent 自己的库（`.chat*/` 里的 `*.sqlite`、`turn.json`）、批注 `annotations.json`、笔记 `yi-notes.md` 与历史版本 `yi-notes.history.json`、整理与复核留下的疑问 `review-questions.json`、复核快照 `review-baseline.txt` 只存在文档文件夹里，不进日志。
- 图片工具（对话 Agent 的 `crop_image` 等）只能改当前文档 `assets/` 下的图片，改前自动备份到 `.image-history/`；`capture_figure` 只从当前文档的 PDF 截图，写成 `assets/pdf-p<页>-<序号>.png` 新文件，不覆盖已有文件，没用上的自动删掉；不要给 Agent 接 `bash`、`write` 之类通用的执行或写入工具——论文正文是不可信输入。

- 设置里的「测试」（`src/main/model-test.ts`、`model-test.tsx`）用还没保存的值，按真正用模型时的走法试：`Llm` 整段回复，`streamFor` 流式加工具。`settings:test` 的参数含密钥，日志里只记通道名；模型的回答不进日志。Agent 要用到新的模型能力时，这里也加一项。

## 批注、笔记与表格版式

- 高亮和评论不写进稿子：存原话和前后文（`src/shared/marks.ts`），显示时重新定位，稿子改动后跟着走，找不到的留在列表里。正文上的标色用 CSS Highlight，不往正文插元素。
- 右侧的评论卡片放在 `.reading-column` 里（`[data-side-cards]`），不算正文：查找、目录、按段定位都要跳过它。让位由 `use-comment-margin.ts` 管，期间保持读到的那一行不动。
- 「研究」只读稿子，能写批注和笔记；「修改」才能改稿子，改动要用户采纳。两份对话互不相干，新工具先想清楚归哪一边。
- 目标和任务只在「修改」里：目标用 `/goal` 定，要不要拆成步骤由 Agent 自己判断（`routeWorkflow`、`yi_enable_tasks`），不设命令；状态和命令的规则在 `src/shared/work.ts`，状态条是 `work-bar.tsx`，菜单是 `slash-menu.tsx`。没做完就停下的（用户暂停、等补充、没进展、出错）都存成可以继续的 `.chat/workflow.json`，半成品另存 `workflow.md`；停着时随口说的话是普通消息，不能顶掉它。目标和步骤的文字同样不进日志。
- 关窗口、退出、崩溃都不丢正在做的事：正在处理的这一轮由主进程记着（`src/shared/live.ts`，主进程和界面共用一套规则），窗口重开时 `chat:attach` 补给界面；目标和任务每一轮都落盘，重启后 `recover` 只把它停在「已暂停」，用户按继续才从断处接着做，不自动跑。给界面加新的过程事件时，两边都走 `grow`。
- 所有 Agent（对话、目标与任务、复核、评论回复、学偏好）都经 `src/main/agent/durable.ts` 跑在 pi-durable 上，不要另起别的运行时。pi-goal、pi-tasks 仍是 Pi 扩展，由里面的 `ExtensionHost` 接上，它只提供这两个扩展用到的接口；升级扩展时先核对。随口聊的存在 `chat.sqlite`，目标和任务存在 `workflow.sqlite`，两个库分开，停着的目标才不会被一句闲话惊动。只看不改的新工具要加进 `READS`，断开后才会重跑；其余的断开后只告诉模型「中断了」，不重做。
- 接口断线、限流、出错、五分钟没动静（`model.ts` 的 `RETRY`），都在 `runDurable` 里从断的地方接着要，最多五次，做成一步重新数；密钥、额度这类不重试（`canRetry`）。别在外层从头重跑，那样会丢掉做好的。五次都不通，复核的半成品留在 `.pi-review` 原处，同一份再来时接着做；终审只认稿子是不是同一份（不看任务说明），各 Agent 记下的疑问存在工作副本旁的 `questions.json`，沿用时一起补回来。只差终审就停下的，`review-pending.json` 记着它从哪份稿子开始（`start`），补跑时稿子没动过就跳过表格直接接终审。等着的时候界面要说清楚（`retryWords`），说到一半的话用 `retract` 收回。
- 普通的一问记在 `turn.json`：答到一半退出的，打开后由用户点「继续」（`chat:again`）；窗口关着时答完的，打开时补上。这些文件都含对话内容，不进日志。
- 预览显示译文时问 AI：请求里带 `translated`。「研究」和评论回复的 `doc.md` 就是译文（原文另放 `original.md`），批注划在译文上；「修改」改的仍是原文，译文放 `translated.md`。引用跳转（`openSource`）先找眼前这一种文字，再找另一种。
- 复制出去的 `assets/…` 换成完整路径，贴回本篇再换回来（`src/renderer/src/lib/copy.ts`）；新加复制按钮用里面的 `copyText`。
- 预览里表格不超出正文宽：先缩小，缩到 `use-wide-tables.ts` 的下限还放不下就在框里横滚。
- 笔记是和论文并排的一页（`note-page.tsx`，传送到 App 的 `[data-note-box]`），不在右侧面板里；它用「研究」那个 Agent，写笔记不经采纳，靠撤销和历史版本兜底。AI 正在写的只作草稿显示（`note-draft`），写完才落盘。里面的按键、选区不归论文（`documentOwnsKeys`）。在笔记页说话时把眼前的笔记连同光标、选区一起给它（`describeNote`）；改哪一处由 `placeEdit` 算，草稿显示和落盘共用。
- 会整段换掉文字的操作（重新翻译、采纳改动、复核），动手前先用 `src/shared/covered.ts` 算出划在上面的批注和手动改过的译文，经 `confirmCover` 问一声；新加这类操作时也要接上。
- 目录在正文左侧（短横线、浮层、固定栏都是），评论卡片在右侧。笔记页用同一个 `Outline`，有标题才出现，固定与否单独记。
- 合并单元格写在 Markdown 表格下一行的注释里（`<!-- table: header=2 merge=A1:A2 lines=grid -->`，`lines` 还可以是 `cols`，表头粗体写 `head=bold`，正文里的分组横线写 `rules=5,9-11`，格式见 `src/shared/table-layout.ts`），表格本身保持原生管道表。改动表格的代码要让注释跟着走。
- 并排与图片大小（`src/shared/columns.ts`）：`<!-- columns: 1 1 -->`、`<!-- column -->`、`<!-- /columns -->` 各自成一段，图片下一行写 `<!-- image: width=60% -->`。没配成套的标记当它不存在。改段落先后、增删段落的代码要用这里的函数，删完用 `tidyColumns` 收拾；编辑页、翻译页不显示标记（`group-mark.tsx`），段号跳过它们，但 `blocks` 的下标仍包含标记。
- 预览里排版面在 `arrange-layer.tsx`：拖动途中只改样式，松手才改稿子，和编辑页共用一份撤销历史（带 `layout` 的步骤在预览里也能撤）。预览的正文不再都是 `.reading` 的直接子元素，按段取用 `place.ts` 的 `PIECE`。
- Agent 排版只用 `layout-tools.ts` 的三个工具，标记由程序写；复核有自己的工作副本，工具要绑到那一份（`RunInput.layout`）。原页上哪些图表并排由 `src/main/abreast.ts` 判断，不调用模型，只当线索，双栏页面不算。
- 误认成表格的图：判断在 `src/shared/charts.ts`，「修改」里的「换回原图」走 `src/main/refigure.ts`，不调用模型，结果同样要用户采纳，放弃时删掉截图。
- 找疑似断段（`src/main/breaks.ts`，工具 `find_breaks`，只给「修改」）不调用模型、不改稿子，只列线索；能确定的在转换时已由 `stitch.ts` 自动接好。宁可多列，由 Agent 对照原页判断。
- 表格对照原页（`src/main/table-check.ts`）不调用模型。字词和数字（`checkTables`）只列疑问，不自动改稿子，宁可漏报不误报；画线、分组横线和表头粗体（`markLooks`）以原页量出来的为准，整理后、复核前后各量一遍，直接覆盖稿子里的写法，手动调过的也不例外。量不出来不等于没有：扫描件、浅色的线、对不上的行保持原样。
- 复核分三步（`src/main/agent/review.ts`）：分段 Agent 各管一段；每张表一个 Agent 单独核对（`TABLE_SYSTEM`）；总控（`full.md`，界面上叫「终审」）看全局，小处自己改，整块的用 `dispatch` 派人改（`src/main/agent/dispatch.ts`）。同一段永远只有一个 Agent 在改：范围重叠的由程序合成一件，改完按原文放回，对不上就不放。单表和派出去的没做成不算复核未完成，总控兜着。
- 复核里过不过一律由大模型自己对照原页判断：`check` 只列疑点，不拦也不退回（只有终审交回空稿不收）。Goal 只在终审强制（`RunInput.goal`），其他阶段由它用 `create_goal` 按需定；任务都由它用 `yi_enable_tasks` 按需拆，没勾完不拦。别再加程序关卡。改坏了靠 `_cleaned.md.bak` 找回。
- 分段之间的交接（`src/main/agent/handover.ts`）：结尾被切断的，由 Agent 自己判断，用 `hand_over` 交给下一段，还接不全就继续往后交，最后交给总控。程序只挪分界线、整块搬字，不让模型重抄；各段都跑完后从前往后依次接，不并行。
- 逐页对照在分段里做（`compare_page`，在 `look.ts`）：一次给原页、对应内容排出来的样子和源码，有问题当场改，改好再看下一页；分段也能排版、重新截图。每段管哪几页由 `pagesOfParts` 分，每一页至少有一段管。终审只通读全文、重看列出来的页（没看成的、改动过的、两段相接的、留有疑点的），不再从头走到尾。哪一页对应哪几段由 `src/main/page-match.ts` 用文字层对，对不上的（扫描件等）按前后位置估，前后放宽一些。历史图片太多时由 `model.ts` 的 `shedImages` 成批略去最早的。
- 复核的等待页（`review-steps.tsx`）：四个阶段固定先后，各一排页片，一页一片、上下对齐；数据是 `ReviewFlow`（只有页码和原因的种类，不含正文）和带 `stage` 的 `AgentActivity`。新加的 Agent 要给 `stage`，没轮到的先列出来标 `waiting`，次序不按谁先开始。不报还剩多久。界面上叫「逐页对照、重录表格、核对表格、终审」，要复查的原因由 `WHY` 换成给人看的说法，写给 Agent 的原话不动。「先读现在的稿子」只能看。明细一次展开一个，在框里滚（`Lines`），跟着正在做的那一行走，有人在翻时不抢；整页从上往下排，不要改回居中，不然一展开点的那行就跑开。
- 复核能从 PDF 重新截图（`src/main/capture.ts`，和「修改」共用）：只存新文件，不动原图，也不给它 `crop_image` 这类直接改原图的工具。截过的记在 `.pi-review/captures.json`，复核跑成后删掉没用上的。
- 单表核对的依据（`src/main/table-diff.ts`）：另一次模型调用只看原页截图盲抄一份（`COPY_SYSTEM`，绝不能把稿子给它），程序逐格比对，PDF 文字层当第三方；到最后文字层仍支持抄录的，留成疑问给用户。
- 「需要你确认」（`question-card.tsx`）一次看一处。表格疑问的说法和解析都在 `src/shared/questions.ts`，改说法要两边一起改；「改成原页的」只在能确定是哪一格时才给（`takeReading`），稿子里已经解决的不再问（`openQuestions`）。
- 反向查漏（`src/main/coverage.ts`）：把 PDF 文字层往稿子里找，找不到的当线索。不调用模型，会列出图里的字和版权声明，由 Agent 判断；扫描件查不了。
- 成品截图（`src/main/render.ts`、`src/renderer/review.html`）用的就是预览的 `Markdown` 组件和样式，改预览样式不用另改它。给 Agent 看图的工具在 `src/main/agent/look.ts`。
- `gate`、`localGate` 的 `witness` 是 PDF 文字层加盲抄：照原页改对的字词数字要在这里查得到，否则 `check` 会误报成编造。
- 复核全部跑成后删掉 `.pi-review`，不然下次「重新复核」会直接拿旧结果。没跑成的那份挪到 `.pi-review/failed/`，查原因用，不会被接着用。抄录走 `.ai-cache`，断开后不重抄。
- 改了复核的提示词或流程，用 `tests/live-score.test.ts` 拿人工核对过的标准答案打分，前后对比。
- 终审附有全文的表格清单（`describeTables`），逐张对照。版式写错（合并越界、盖住内容等，`layoutProblems`）只在 `check` 里提醒。
- 预览里屏幕外的段落不排版（`content-visibility`），量文字位置前先滚过去。
- 编辑页、原文页先渲染看得见的段落，其余分批补上（`use-gradual.ts`）；整篇预览在后台线程里提前解析（`markdown-worker.ts`）。`markdown-tree.ts` 两边共用，里面不能碰 `document`。

## 性能

- 基准脚本 `tests/bench.mjs`（先 build）：自造 1500 段、300 页、120 张图的长文，量冷启动、切页、切文档、打字、滚动和动画。改了渲染、滚动、切换相关的代码要前后各跑一次；`OUT=` 存结果，`BASE=` 对比，`PROFILE=名字` 看剖析（用 `YI_PROFILE=1` 构建能看到函数名）。
- 外层容器上不要写 `:has()` 去找后代：长文有十几万个节点，页面上每插入一个元素都会把整棵树找一遍。
- 长文里按段取元素用 `place.ts` 的 `rowsOf`，不要对整个正文 `querySelectorAll`；键盘监听先看按键，再查弹窗。
- 编辑页、翻译页的段落用 `use-kept.ts` 沿用没变的元素：依赖写全，回调从 ref 里取最新的。屏外段落不排版，别去量里面的字（先用 `checkVisibility({ contentVisibilityAuto: true })` 判断）。
- 公式经 `math-cache.ts` 缓存，结果是共用的，后面的处理不能改它。
- 启动时不载入对话 Agent（几 MB）：先看有没有做到一半的任务，没有就等界面稳下来再载入。
