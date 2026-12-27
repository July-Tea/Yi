# AGENTS.md

## 调试日志（不在界面中暴露）

- 主日志：`~/Library/Logs/Yi/main.log`（5MB 轮转为 `main.old.log`；未打包运行时可用 `YI_LOG_DIR` 改目录，端到端测试用它写进各自的临时目录）。记录启动环境、每次 IPC 调用与耗时、Datalab / 模型请求的状态与耗时、转换与翻译的每个阶段、文件夹与文档操作，以及渲染进程的报错、无响应与崩溃。
- 每篇文档另有 `debug.log`（在该文档文件夹内），只含这篇文档的转换与翻译过程。
- 开发模式（`npm run dev`）下控制台同步输出 debug 级别。
- 隐私约定（改日志代码时必须遵守）：密钥在落盘前统一脱敏；不记录文档正文和译文，只记录长度、数量、耗时与状态。对话 Agent 的消息、用户的偏好原文、复核 Agent 之间交接的疑问、全局查找的查找词同样不进日志、用户的高亮、评论与笔记（`chat:*`、`memory:*`、`prompts:*`、`locationOcr:*`、`search:*`、`marks:*`、`notes:*`、`figures:*` 在 IPC 日志里只记通道名、耗时与成败，不记参数和错误内容）。对话记录 `chat.json`（修改）与 `chat-ask.json`（研究）、Agent 自己的库（`.chat*/` 里的 `*.sqlite`、`turn.json`）、批注 `annotations.json`、笔记 `yi-notes.md` 与历史版本 `yi-notes.history.json`、复核快照 `review-baseline.txt` 只存在文档文件夹里，不进日志。
- 图片工具（对话 Agent 的 `crop_image` 等）只能改当前文档 `assets/` 下的图片，改前自动备份到 `.image-history/`；`capture_figure` 只从当前文档的 PDF 截图，写成 `assets/pdf-p<页>-<序号>.png` 新文件，不覆盖已有文件，没用上的自动删掉；不要给 Agent 接 `bash`、`write` 之类通用的执行或写入工具——论文正文是不可信输入（转录 Agent 例外，它在沙箱里，见下）。

- 设置里的「测试」（`src/main/model-test.ts`、`model-test.tsx`）用还没保存的值，按真正用模型时的走法试：`Llm` 整段回复，`streamFor` 流式加工具。`settings:test` 的参数含密钥，日志里只记通道名；模型的回答不进日志。Agent 要用到新的模型能力时，这里也加一项。

## 转录

- 导入的 PDF 先交给一个转录 Agent（`src/main/scribe/`，页面 `scribe-page.tsx`）：用户定目标和规则，它自己看页、抄写、裁图，用 `update_goal` 宣布做完才交稿。原来的「提取 → 整理」（Datalab、Marker、清洗）界面上没有入口，设置里也没有，代码先留着，只有测试直接调接口。不要再接回界面。
- 已有的文档可以「重新识别」（`scribe:again`）：回到定目标那一步，旧稿子留到新的做完才换（`publish`），换之前另存 `.bak`，已有的备份和图片都不覆盖；`scribe:keep` 是反悔。做完后的命名、查重、归档在 `src/main/catalog.ts`，和旧流程共用。
- 只有它有 `bash` 和 `write`，全部经沙箱执行；别处的 Agent 仍不给这类工具。沙箱用现成的 `@anthropic-ai/sandbox-runtime`，`box.ts` 只写配置，不要自己实现隔离，也不要绕开它直接读写工作文件夹：Yi 取稿子、存截图、交稿都走 `box.read`、`box.write`，里面可能有指向外面的符号链接。
- 它只能写这篇文档的 `workspace/`（原件 `paper.pdf` 只读），读不到用户目录。默认断网，访问新网站经 `askWith` 弹给用户，放行只对这一篇有效。不要把 Yi 的环境变量带进去。
- 每篇论文一个沙箱进程（`keeper.ts` 看着，`sandbox.ts` 是进程里跑的）：`sandbox-runtime` 一个进程里只有一份，联网的询问也不说是谁问的，合用会把放行弄串。用到才开，闲一分钟就关。
- 最多同时转录 `AT_ONCE` 篇，多的排队，有空位自动开始；退出时在排队的，重开后和正在做的一样停在「已暂停」。
- 做的过程中用户随时插话（`scribe:tell`）：先记进 `view.notes` 落盘，再经 `durable.ts` 的 `onLive` 送进去，它做完手头这一步就看到；没在跑（重连、暂停、退出）时留着，下次接着做时一起带上。看到了才从 `notes` 挪进过程（`heard`）。
- 目标和规则每一篇都从自带的开始；没开始时的改动经 `scribe:edit` 记在这一篇的 `run.json`，不带到别的篇。
- 正文是逐字抄、用程序取还是 OCR，由转录 Agent 自己试了再定，不要在程序里替它选；缺工具它自己装，联网照样问用户。上下文压缩交给 Pi。
- 进度页的 PDF 和稿子互相点着跳，和原文页共用 `use-pdf-location.ts`、`use-location-notice.ts`；只在两栏都看得见时才跳。
- 进度、过程、对话存在 `.scribe/`（`run.json`、`session.sqlite`），暂停、退出后从原处接着做。`scribe:*` 在 IPC 日志里只记通道名；目标、规则、命令和网站名都不进日志。
- 复核已经从产品里去掉：界面上没有入口，旧流程也不再自动复核，中断过的不续跑。代码先留着，只在 `YI_REVIEW=1`（测试用）时才跑，不要再接回界面。下文讲复核的各条只在改那部分代码时适用。
- 改这里跑 `tests/scribe-box.test.ts` 和 `scribe` 端到端，都用真的沙箱。端到端同一份跑三遍（接口模型、Claude Code、Codex），新功能要三边都过。

## 批注、笔记与表格版式

- 高亮和评论不写进稿子：存原话和前后文（`src/shared/marks.ts`），显示时重新定位，稿子改动后跟着走，找不到的留在列表里。正文上的标色用 CSS Highlight，不往正文插元素。
- 右侧的评论卡片放在 `.reading-column` 里（`[data-side-cards]`），不算正文：查找、目录、按段定位都要跳过它。让位由 `use-comment-margin.ts` 管，期间保持读到的那一行不动。
- 「研究」只读稿子，能写批注和笔记；「修改」才能改稿子，改动要用户采纳。两份对话互不相干，新工具先想清楚归哪一边。
- 目标和任务只在「修改」里：目标用 `/goal` 定，要不要拆成步骤由 Agent 自己判断（`routeWorkflow`、`yi_enable_tasks`），不设命令；状态和命令的规则在 `src/shared/work.ts`，状态条是 `work-bar.tsx`，菜单是 `slash-menu.tsx`。没做完就停下的（用户暂停、等补充、没进展、出错）都存成可以继续的 `.chat/workflow.json`，半成品另存 `workflow.md`；停着时随口说的话是普通消息，不能顶掉它。目标和步骤的文字同样不进日志。
- 关窗口、退出、崩溃都不丢正在做的事：正在处理的这一轮由主进程记着（`src/shared/live.ts`，主进程和界面共用一套规则），窗口重开时 `chat:attach` 补给界面；目标和任务每一轮都落盘，重启后 `recover` 只把它停在「已暂停」，用户按继续才从断处接着做，不自动跑。给界面加新的过程事件时，两边都走 `grow`。
- 所有 Agent（对话、目标与任务、复核、评论回复、学偏好）都经 `src/main/agent/durable.ts` 跑在 pi-durable 上，不要另起别的运行时。pi-goal、pi-tasks 仍是 Pi 扩展，由里面的 `ExtensionHost` 接上，它只提供这两个扩展用到的接口；升级扩展时先核对。随口聊的存在 `chat.sqlite`，目标和任务存在 `workflow.sqlite`，两个库分开，停着的目标才不会被一句闲话惊动。只看不改的新工具要加进 `READS`，断开后才会重跑；其余的断开后只告诉模型「中断了」，不重做。
- 模型只有两组，各选一个来源（自定义的接口，或本机 Claude Code、Codex 的一个模型）：`models.ts` 的 `agentOf`（复核、对照原页重做、对话，全归它）和 `workerOf`（清洗、命名、归档、翻译；一项没填就跟着 Agent）。别按用途再加开关。模型开工时定下，做到底不换：用户中途改设置，只影响之后开始的，不要再加中途切换。转录另把开始时用的模型记在 `run.json`（`engine`，不含密钥），暂停、退出后仍用它（`lock`）；原来的接口地址不在设置里了就说清楚，不悄悄换。
- Claude Code（`src/main/claude/`）只是另一个模型来源，仍跑在 `durable.ts` 里，工具由 Yi 执行：
  - 只启动用户自己装好、登录好的 `claude`，不碰、不存凭证，不提供登录，账号信息不给界面也不进日志。没装就整组不显示。
  - 启动参数 `ISOLATED` 关掉它自带的工具、用户的设置和插件，不存历史；Yi 的工具经只听本机、带随机口令的 MCP 口子给它。不要放开自带工具，论文正文是不可信输入。说明和内容不放命令行。
  - 一段连续的活用同一个进程；中途插了话、重开、压缩过、图太多（`SHOTS`）就另起一个，由 `replay` 把记录整个给它。
  - 额度用完、没登录算要用户处理的（`needsUser`），停在原处。不提前停，用到底为止。
  - 额度变化经 `claude:usage` 告诉界面（`cli.ts` 的 `take`）：请求带回来的，加上用着时每分钟问一次（`freshen`，不花额度）。复核页显示剩余；清洗、翻译（`remind`）剩不到 10% 时每少 1% 弹一次提示。界面上一律说「剩」多少。
  - 测试用 `tests/fixtures/fake-claude.mjs`（`YI_CLAUDE_BIN` 指过去），不花额度；端到端默认当没装。改这里要跑 `claude`、`review-resume` 两份单测和 `claude` 端到端。
- Codex（`src/main/codex/`）同样只是一个模型来源，两组都能选。和 Claude Code 共用 `local-line.ts` 的规则（接着说、另起一段、`replay`），改规则改那里：
  - 经 `codex app-server` 说话（`server.ts`），几段活共用一个进程，闲一分钟就关。用户在 Codex 里配的模型服务和登录照用，凭证不碰。
  - 每段活用 `isolatedDynamicTools` 开一段不存盘的对话（`stream.ts`）：只有 Yi 给的工具，没有自带工具、MCP、技能和 AGENTS.md。返回里没确认隔离成的（旧版）就不用，论文正文是不可信输入。它问别的权限一律不给。
  - 它不说一步里的工具要完了没有：等 `GATHER` 没有下一个就先做，晚到的算下一步。工具的参数是整个给的，没有边写边看。
  - 模型列表问它要，不写死。`YI_CODEX_BIN` 指到 `tests/fixtures/fake-codex.mjs` 来测。改这里跑 `codex` 单测，和 `codex`、`scribe-codex` 端到端。
- 两者可能用的是用户自己配的接口（三方 API、API Key、云厂商），状态里是 `own`：照样能用，但没有订阅额度，额度、重新检测、提醒和「费额度」的说法一概不出现，限流按普通限流重试，不说成额度用完。
  - Claude Code 只在 `own` 时读用户设置（`WITH_SETTINGS`），钩子全关；不要换成 `--safe-mode`，那样 Yi 的工具也没了。订阅的仍用 `ISOLATED`。设置文件里只看接口地址，用来判断，不碰密钥。
  - 单有一个 `ANTHROPIC_API_KEY` 不给它，免得顶掉订阅；另配了地址、用云厂商，或没有别的登录时才给。
  - 从访达打开时没有终端的环境变量，由 `shellEnv` 问一次登录 shell，只在内存里转交，密钥先登记脱敏。
- 不走接口的来源（`isLocal`）答一次都经 `llm.ts` 的 `viaLocal`；`translator.ts` 自己发请求，加来源时别漏了它。额度用完、没登录就停下，剩下的段落留着没译。额度的记录和提醒共用 `quota.ts`。
- 接口断线、限流、出错、五分钟没动静（`model.ts` 的 `RETRY`），都在 `runDurable` 里从断的地方接着要，最多五次，做成一步重新数；密钥、额度这类不重试（`canRetry`）。别在外层从头重跑，那样会丢掉做好的。等着的时候界面要说清楚（`retryWords`），说到一半的话用 `retract` 收回。
- 复核不管为什么停下，做过的都算数（`workflow.ts` 的 `runReviewWorkflow`、`review.ts`）。别给某一种停法单开一条路，更不要「没做完就挪走重来」：
  - 每件活的工作副本按稿子内容认，不看模型和提示词；同一份稿子上可能有不同要求的活，用 `identity` 区分。
  - 停下了先换一段新对话接着做（`RELAYS`、`IDLE`），稿子和看过的页（`pages.json`）都在；正在看的那一页退回没看过（`unsee`）。密钥、额度和一直断线的不换人，对话留在原处等下次。
  - 回头再看一页是正常的：稿子没变、做的又全是做过的事，先在工具结果里提醒，连着 `STILL` 轮才算原地打转。
  - 实在没做完的，改好的照样收进稿子，`review-pending.json` 记下剩哪几段、哪几页；下次只补这些，段落认不出了就把页交给终审，不整篇重来。`round` 用来分清「接着补」和「中途退出后回来」。
  - 走到复查、终审前各存一次 `.pi-review/final.json`（`looked` 分清是哪一次），中途退出后直接回到那一步。
  - 点「重新复核」时，有进度就问从断点继续还是从头开始（`resume-confirm.tsx`）；`.bak` 只留最早那份。「忽略复核提示」不删进度。
  - 改这一块必须跑 `tests/review-resume.test.ts`：它在随便哪一步用各种原因打断再接着做。新加一种停止原因，就加进它的捣乱里。
- 普通的一问记在 `turn.json`：答到一半退出的，打开后由用户点「继续」（`chat:again`）；窗口关着时答完的，打开时补上。这些文件都含对话内容，不进日志。
- 预览显示译文时问 AI：请求里带 `translated`。「研究」和评论回复的 `doc.md` 就是译文（原文另放 `original.md`），批注划在译文上；「修改」改的仍是原文，译文放 `translated.md`。引用跳转（`openSource`）先找眼前这一种文字，再找另一种。
- 对话栏（`chat-panel.tsx`）：
  - AI 说的话一律用 `Answer`（`answer.tsx`）显示，对话、就地问 AI、评论回复、笔记页里的回答都是；出处和笔记里同一种小页码、同一张卡片（`CiteCard`，不给 `view` 就只能看，装在小卡片里的用 `float`）。没收全的出处边写边藏（`withoutOpenCite`）。提示词要求话说完、句号之后再放出处，不然收不起来。
  - 写进笔记的回执在 `note-receipt.tsx`：`wrote` 里带写在哪个标题下、全文和 `NotePatch`（只记变了的几个字和前后文），「在笔记里看」「撤销」「恢复」都靠它认，那几个字又被改过就不动。不列标了几处原文、不放「记进笔记」（用户要求去掉的）。弹出的提示只在笔记和那份对话都没显示时才出（`chatShown`）。
  - 停在底部才跟着往下走，往上翻了不动，出「回到最新」；用户说的话是气泡，钉在自己那一问的上面。改动直接在原句里划掉、标出（`proposal-card.tsx`、`wordDiff`），采纳后能撤回。
  - 最底下的发送框和笔记页是同一个 `AskBox`（`ask-box.tsx`），要改两边一起改；没有默认的占位字（用户要求去掉的），只有等用户补充时才写一句。要用户决定的事、目标进度、引用的一段都放在它的上沿；目标在做时只留进度条上的暂停。
  - 改这里跑 `ask`、`chat`、`study`、`work` 端到端。
- 提示词（`src/shared/prompts.ts` 定规则，`src/main/prompts.ts` 存 `userData/prompts.json`，界面共用 `lib/prompts.ts` 的一份）：
  - 对话栏、笔记页、划词问 AI 的框都接 `use-asking.tsx`：打「/」出菜单（命令在前、提示词在后，回车直接发，Tab 放进框里改）、填空、按 ↑ 找回说过的话。新加跟 AI 说话的框也接它，不要另写。
  - 空写成 `{{名字}}`，没填完不发。色块由垫在输入框下面的一层画（`FillArea`），两层必须用同一套字体和边距，不然字会错开。
  - 发出去的是全文，消息里另带 `prompt`（名字），气泡只显示名字（`prompt-said.tsx`）；展开、收起时点的那一行不能挪位置。
  - 设置里那一页改了就存，不归设置的保存、取消管；什么都没写的不存。
  - 不放说明文案、发送框上的图标、「加一个空」按钮、导入导出，不做一条分几步，也不自带提示词（都是用户定的）。
  - 改这里跑 `prompts` 端到端。
- 端到端一份不要超过 25 秒（本机会收掉活过 30 秒的 Electron）：长的用 `PART`、`SHARD` 切开，靠并发快。
- 复制出去的 `assets/…` 换成完整路径，贴回本篇再换回来（`src/renderer/src/lib/copy.ts`）；新加复制按钮用里面的 `copyText`。
- 预览里表格不超出正文宽：先缩小，缩到 `use-wide-tables.ts` 的下限还放不下就在框里横滚。
- 划词「问 AI」就地问、就地答（`quick-cards.tsx`、`lib/quick.ts`），不开侧栏；「研究」正开着时才直接在那里问。它和评论回复走同一条只读的路（`chat.ts` 的 `aside`），每次都是新的一问，不进「研究」的对话。问答只在界面的内存里，关窗口就没了，这是有意的：要留就记进笔记、留成评论，或「到侧栏接着聊」——转过去的带 `carried`，下次说话时交给 Agent 一次。
- 问过、收起来的在页边留个图标；评论摊开在右侧时，和评论排在同一列（`AskGlance`），点了就在那里展开（`quick.docked`）。那一列里的回答也是 `.reading`，按段找正文时要跳过 `[data-side-cards]`。
- 划词「记笔记」先出一张小纸条：写一句自己的话，存成「自己的话 + 出处」，空着只存原文；选了半句默认补成整句；不打开笔记页。默认放笔记末尾，用户能改；写入都走 `putInNotes`。两张纸条都不放预设的问法和 AI 代拟的按钮（用户要求去掉的）。菜单开着时点别处会落在 `MenuBackdrop` 上，「点外面就收起」的判断要认它（`[data-menu-backdrop]`）。改这两张纸条跑 `quick` 端到端。
- 侧边栏、论文、笔记、右侧面板可以同时开着：宽度由 `src/shared/share-width.ts` 分，放不下就一起变窄（笔记和面板先让，侧边栏后让），不收起、也不盖住谁；存的只是用户自己拖的宽度，窗口拉宽就恢复。笔记只有用户点「铺满」才盖住论文。改这里跑 `layout` 端到端。
- 设置开着时 ⌘W 只关设置。关了窗口再打开，回到原来那一篇、那个视图和窗口大小（`LastPage`，只在主进程内存里）；⌘Q 之后从首页开始。
- 笔记是和论文并排的一页（`note-page.tsx`，传送到 App 的 `[data-note-box]`），不在右侧面板里；它用「研究」那个 Agent，写笔记不经采纳，靠撤销和历史版本兜底。AI 正在写的只作草稿显示（`note-draft`），写完才落盘。里面的按键、选区不归论文（`documentOwnsKeys`）。在笔记页说话时把眼前的笔记连同光标、选区一起给它（`describeNote`）；改哪一处由 `placeEdit` 算，草稿显示和落盘共用。
- 笔记编辑器（`lib/note-live.ts` 决定哪一段显示成什么，`note-block.tsx` 是渲染好的一块）：图、公式、表格、并排、题注都用预览的 `Markdown` 排，不另写渲染。就地改（点格子、拖图片边、右键菜单 `note-menu.tsx`）只经 `BlockApi.replace` 把变了的几个字写回去，笔记始终是普通 Markdown，光是看、移光标不能改动文件。格子里的撤销、全选要自己接（浏览器的全选会越过格子选中整份笔记）。放图、表格、公式都走 `lib/note-insert.ts`，入口只有右键菜单、粘贴和拖入；笔记页上不放预设的按钮（用户要求去掉的）；图片存成 `assets/note-<序号>` 新文件，不覆盖。改这里跑 `note-edit` 端到端，它逐处核对源码。
- 笔记里排版面（`note-arrange.tsx`）和预览共用 `ArrangeLayer`，只是段落怎么找（`Surface`）换成问编辑器。分段用 `src/shared/note-blocks.ts` 的 `noteBlocks`（标题紧跟正文时也单独算一段），写回用 `rearrange`：没挪到的段落和空行一个字不动。改这里或 `ArrangeLayer` 跑 `note-arrange`、`arrange` 端到端。
- 笔记的排版（只在笔记里有的用 `Surface.notes` 区分）：列表一条算一段，挪过以后 `renumber` 重新编号；拖标题带着整节（`sectionOf`，按住 ⌥ 只挪标题，文末脚注不算）；带着整组并排挪时组原样跟着走（`place`）。⌥↑↓ 挪、⌘D 复制、Tab 进退级，目录里能拖整节，拖列边改列宽。右键菜单一律用 `menu-groups.tsx` 画，排版项在 `lib/layout-items.tsx`，表格项在 `lib/table-items.tsx`，笔记和论文共用；不常用的放二级菜单。并排里的一张图、一张表经 `ArrangeActions.pick` 只动它自己。改这里跑 `note-layout` 端到端。
- 版式注释新增的写法：`<!-- columns: 1 1 valign=middle -->`、`<!-- image: width=60% align=left -->`、`<!-- text: align=center -->`（正文、标题的对齐，不算题注）、表格的 `widths=40,60`（增删换列时跟着走）。列的左中右对齐写在表格自己的 `:---:` 里。
- 「研究」给笔记排版的工具在 `agent/note-tools.ts`（名字带 `_notes`），「修改」用同一份 `styleTools` 改稿子；复核仍只有 `layoutTools` 那三个。模型只说哪几段，记号由程序写。笔记的排版改动是 `NoteEdit` 的 `layout`，用户同时改了同一处就以用户的为准。
- 笔记里的引用（`src/shared/cite.ts`）：`[p.4](#quote "完整的原话")` 收成小出处，`> 原话 [p.4](#quote)` 是整段留在正文里的；指着批注的把 `#quote` 换成 `#mark-<id>`。旧写法照样认、不改文件；嵌在句子里的（见 [原话]）不收，收了句子就断了。认引用只用 `citesIn`，排好的块里用 `markdown.tsx` 的 `citeInto`，两边规则要一致。
  - 整句由程序按稿子补（`citeSpot`），不靠模型摘准；AI 写进笔记的在落盘前过 `settleCites`。页码由 `cite-pages.ts` 拿 PDF 文字层对，不调用模型，对不上就写章节号，不猜。
  - 停上去的卡片是 `cite.tsx`，点击、悬停都由它在笔记的滚动区上统一接。改这里跑 `cite`、`quick` 端到端。
- 笔记里的脚注：编号可以是文字（`[^test1]`），角标显示稿子里写的；`note-editor.tsx` 去掉了 lezer 的上标和链接定义，不然会把脚注认错。
- 组件（`src/shared/widget.ts`）：`widgets/<名字>-<n>.html`，笔记里只是单独成段的普通链接 `[标题](widgets/…html)`，别的软件照样打得开，不要在笔记里发明新语法。文件写好就不改，改组件是另存一份、换掉链接，撤销和历史版本才管用。
  - 内容不可信：只经 `yi-widget://` 给 `sandbox="allow-scripts"` 的 iframe，不要加 `allow-same-origin`；CSP 断网，响应头和文件里各写一份；`will-frame-navigate` 不许它跳走。界面和它只用 `postMessage` 说高度、颜色、填过的值、右键和报错，不给它任何 Yi 的接口。
  - 工具是 `make_widget`、`read_widget`、`edit_widget`，只给「研究」；内容、标题和文件名不进日志。导出时和图片一起带走。改这里跑 `widget` 端到端。
- 设置没保存就要关（Esc、⌘W、叉、点外面、取消、关窗口、退出）都先问（`settings-leave.tsx`）。关窗口和退出由主进程拦（`app:hold`），先问完再停别的事，不要用 `beforeunload`。改这里跑 `settings-leave` 端到端。
- 会整段换掉文字的操作（重新翻译、采纳改动、复核），动手前先用 `src/shared/covered.ts` 算出划在上面的批注和手动改过的译文，经 `confirmCover` 问一声；新加这类操作时也要接上。
- 目录在正文左侧（短横线、浮层、固定栏都是），评论卡片在右侧。原文页的目录在右半边稿子的左侧，不压 PDF，也不让 PDF 变宽窄。笔记页用同一个 `Outline`，有标题才出现，固定与否单独记。
- 合并单元格写在 Markdown 表格下一行的注释里（`<!-- table: header=2 merge=A1:A2 lines=grid -->`，`lines` 还可以是 `cols`，表头粗体写 `head=bold`，正文里的分组横线写 `rules=5,9-11`，格式见 `src/shared/table-layout.ts`），表格本身保持原生管道表。改动表格的代码要让注释跟着走。
- 题注和附注（`src/shared/captions.ts`）：文字是普通段落，下一行写 `<!-- caption -->` 或 `<!-- note -->`，对齐写在里面（`align=center`、`right`，靠左不写），由模型照原页定，不加设置、程序也不量。没写明的（旧稿的 `>` 引用、普通段落）按开头的编号认，只换显示、不改稿子；认错了写 `<!-- caption: off -->`。判断一段是不是题注只用 `captionOf`，不要再另写正则；显示在 `lib/captions.ts`，要在 `remarkColumns` 收走并排标记之前做。题注归上面还是下面的图表，预览、拖动、悬停都只用 `sidesOf`（按段取用 `sidesIn`）。译文的注释跟着原文走（`copyCaption`），改对齐不用重译。
- 译文里一段是什么（脚注、题注、表格版式）只由原文定：读取和写入译文都过 `pairing.ts` 的 `copyMarks`，模型把 `[^1]:` 写成 `[^1]：`、把 `*Note.*` 译成 `*注*。` 都会改回来，不靠重译。显示时另认一遍全角冒号（`halfColons`）。脚注在编辑页留在原处，别的页排到文末：脚注显示的是稿子里写的号（`labelNotes`），不用解析器按出现先后另排的。切页时顺着正文读到的停在它前面那段，看着文末那一条的（`Place.tail`）对准那一条。改这里跑 `footnotes`、`place` 端到端。
- 并排与图片大小（`src/shared/columns.ts`）：`<!-- columns: 1 1 -->`、`<!-- column -->`、`<!-- /columns -->` 各自成一段，图片下一行写 `<!-- image: width=60% -->`。没配成套的标记当它不存在。改段落先后、增删段落的代码要用这里的函数，删完用 `tidyColumns` 收拾；编辑页、翻译页不显示标记（`group-mark.tsx`），段号跳过它们，但 `blocks` 的下标仍包含标记。
- 预览里排版面在 `arrange-layer.tsx`：拖动途中只改样式，松手才改稿子，和编辑页共用一份撤销历史（带 `layout` 的步骤在预览里也能撤）。预览的正文不再都是 `.reading` 的直接子元素，按段取用 `place.ts` 的 `PIECE`。
- Agent 排版只用 `layout-tools.ts` 的三个工具，标记由程序写；复核有自己的工作副本，工具要绑到那一份（`RunInput.layout`）。原页上哪些图表并排由 `src/main/abreast.ts` 判断，不调用模型，只当线索，双栏页面不算。
- 误认成表格的图：判断在 `src/shared/charts.ts`，「修改」里的「换回原图」走 `src/main/refigure.ts`，不调用模型，结果同样要用户采纳，放弃时删掉截图。
- 复核一开始（`convert.ts` 的 `redraw`）先由程序把误认成表格的图从原页截回来，再交给 Agent；换好的稿子存 `.pi-review/figures.json`，退出重开后起点不变，进度才认得，已经有进度的不再动起点。程序没换成的由 `drawnAsTable` 点名，分段、复查、终审都要对照原页换回。漏了这一步，图会以乱码表的样子留在稿子里。
- 找疑似断段（`src/main/breaks.ts`，工具 `find_breaks`，只给「修改」）不调用模型、不改稿子，只列线索；能确定的在转换时已由 `stitch.ts` 自动接好。宁可多列，由 Agent 对照原页判断。
- 表格对照原页（`src/main/table-check.ts`）不调用模型。只管版式：画线、分组横线和表头粗体（`markLooks`）以原页量出来的为准，整理后、复核前后各量一遍，直接覆盖稿子里的写法，手动调过的也不例外。量不出来不等于没有：扫描件、浅色的线、对不上的行保持原样。
- 复核分三步（`src/main/agent/review.ts`）：分段 Agent 各管一段；每张表一个 Agent 单独核对（`TABLE_SYSTEM`）；总控（`full.md`，界面上叫「终审」）看全局，小处自己改，整块的用 `dispatch` 派人改（`src/main/agent/dispatch.ts`）。同一段永远只有一个 Agent 在改：范围重叠的由程序合成一件，改完按原文放回，对不上就不放。单表和派出去的没做成不算复核未完成，总控兜着。
- 复核里过不过一律由大模型自己对照原页判断：`check` 只列疑点，不拦也不退回（只有终审交回空稿不收）。Goal 只在终审强制（`RunInput.goal`），其他阶段由它用 `create_goal` 按需定；任务都由它用 `yi_enable_tasks` 按需拆，没勾完不拦。别再加程序关卡。改坏了靠 `_cleaned.md.bak` 找回。
- 分段之间的交接（`src/main/agent/handover.ts`）：结尾被切断的，由 Agent 自己判断，用 `hand_over` 交给下一段，还接不全就继续往后交，最后交给总控。程序只挪分界线、整块搬字，不让模型重抄；各段都跑完后同时接，又往后交的等这一轮都做完再接下一轮。
- 逐页对照在分段里做（`compare_page`，在 `look.ts`）：一次给原页、对应内容排出来的样子和源码，有问题当场改，改好再看下一页；分段也能排版、重新截图。每段管哪几页由 `pagesOfParts` 分，每一页至少有一段管。要重看的页（没看成的、改动过的、两段相接的、留有疑点的）超过 `FEW` 页时，先由几个 Agent 分块同时复查（`splitForLook`，工作副本叫 `look-*.md`），终审只通读全文、看剩下的；不到就由终审自己看。哪一页对应哪几段由 `src/main/page-match.ts` 用文字层对，对不上的（扫描件等）按前后位置估，前后放宽一些。
- 复核慢在每一步都要重新带上看过的图（上百张时一步四十秒，没几张时三五秒），不在并发：`leanImages` 只留最近几次的图，早的连源码一起略去，但看的是第几页这类短话要留，不然它会回头重看。`compare_page` 可以带 `edits`，改这一页和看下一页合成一步。正在看哪一页记在 `page.txt`，退出重开后停下也能退回（`unsee`）。历史图片总量另由 `shedImages` 兜底。
- 复核的等待页（`review-steps.tsx`）：四个阶段固定先后，各一排页片，一页一片、上下对齐；数据是 `ReviewFlow`（只有页码和原因的种类，不含正文）和带 `stage` 的 `AgentActivity`。新加的 Agent 要给 `stage`，没轮到的先列出来标 `waiting`，次序不按谁先开始。不报还剩多久。界面上叫「逐页对照、重录表格、核对表格、终审」，要复查的原因由 `WHY` 换成给人看的说法，写给 Agent 的原话不动。「先读现在的稿子」（`live-draft.tsx`）只能看，内容是实时的：`review.ts` 的 `view` 按所在阶段把做好的和各个工作副本里改到一半的拼成全文（`convert:draft`），新加阶段或工作副本时要接上；换内容时眼前那段不动（`src/shared/follow.ts` 选参照段，`hold` 的 `watch` 在同一帧里对准），滚动、选字时先不换，段落按内容认（`Markdown` 的 `live`）才不重画。改这里跑 `live-draft` 端到端，它逐帧量位移。明细一次展开一个，在框里滚（`Lines`），跟着正在做的那一行走，有人在翻时不抢；整页从上往下排，不要改回居中，不然一展开点的那行就跑开。
- 复核能从 PDF 重新截图（`src/main/capture.ts`，和「修改」共用）：只存新文件，不动原图，也不给它 `crop_image` 这类直接改原图的工具。截过的记在 `.pi-review/captures.json`，复核跑成后删掉没用上的。
- 单表核对的依据（`src/main/table-diff.ts`）：另一次模型调用只看原页截图盲抄一份（`COPY_SYSTEM`，绝不能把稿子给它），程序逐格比对，PDF 文字层当第三方。
- 拿不准的地方不列给用户确认（用户要求去掉的）：`uncertain` 只用来在复核 Agent 之间交接，最后由终审定，定不了的保持原样。
- 反向查漏（`src/main/coverage.ts`）：把 PDF 文字层往稿子里找，找不到的当线索。不调用模型，会列出图里的字和版权声明，由 Agent 判断；扫描件查不了。
- 成品截图（`src/main/render.ts`、`src/renderer/review.html`）用的就是预览的 `Markdown` 组件和样式，改预览样式不用另改它。给 Agent 看图的工具在 `src/main/agent/look.ts`。
- `gate`、`localGate` 的 `witness` 是 PDF 文字层加盲抄：照原页改对的字词数字要在这里查得到，否则 `check` 会误报成编造。
- 复核全部跑成后删掉 `.pi-review`，不然下次「重新复核」会直接拿旧结果。抄录走 `.ai-cache`，断开后不重抄。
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
