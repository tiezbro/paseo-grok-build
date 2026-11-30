# MAACS-0009｜Grok Build 1.0.92 原生能力与逐项验收

**给你审阅的 Stage 1 附件。** 对照 [方案修订 7](../SCHEME.md) 的 Q1–Q6。目标是让你在 Paseo 里使用官方 Grok Build，并能逐项看出功能是否真的跑通。下面是验收动作和当前证据，尚无条目标记为「新插件已通过」。[点开交互原型](../MAACS-0009-prototype-grok-flows-v01.html)，可以走一遍重试、Plan、追问和试用回退。

建议按以下顺序读：**A 先恢复看得见的回合状态，B 再验需要人操作的交互；C–G 仍全部列入范围。** 一个功能可以复用 Paseo 的同等操作，也可以由 Grok 在后台原生执行，用户在 Paseo 得到真实结果。纯终端或主机管理功能建议通过 Paseo 的终端使用官方命令；该入口和信任、数据、作用范围也要验。若某项在宿主内无法闭环，必须标明卡在何层、可操作的替代路线和补齐条件，请用户确认处置；不能把有终端命令、按钮可点或单次握手当作完全支持。

### 基准和证据（2026-11-29）

| 记号 | 第一手证据 | 只证明什么 |
| --- | --- | --- |
| **H** | 未改动的官方二进制 `grok 1.0.92 (b06756fd6256)`，SHA-256 `add4d201dbf2c0bd6077a36feb55a76939de30bae48dbb06f16b2307d38ceacb`；空目录和临时 HOME 下执行 `grok --help`、各顶层子命令的 `--help`，以及 agent、marketplace、worktree 管理的子帮助 | 已安装版本的命令、参数、枚举；不执行命令。 |
| **D** | 随 CLI 安装的官方用户指南（本次找到 28 份）：`01-getting-started` 到 `28-moving-from-rhai-workflows`。下文的 Dnn 对应文件前缀。另核对 [xAI 文档索引](https://docs.x.ai/llms.txt) 的 24 个 Grok Build 文档页面，重点是[命令](https://docs.x.ai/build/modes-and-commands.md)、[权限](https://docs.x.ai/build/features/permissions.md)、[配置](https://docs.x.ai/build/settings/reference.md)和[企业部署](https://docs.x.ai/build/enterprise.md) | 是文档证据。本机指南比滚动站点更接近本机；目录没有独立可核对的版本清单，遇到差异听同版本现场。 |
| **I** | [同版隔离握手](./grok-1.0.92-acp-probe.md)和本次复核：临时 HOME、空项目、不继承凭证；禁用 socket、connect、io_uring_setup，IPv4、IPv6、Unix socket 实测全拒；无推理、无真实帐号、未接 Paseo | 真实 1.0.92 的 ACP 握手、声明、命令列表和模式切换。 |
| **S** | [Paseo ACP 插件接口](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/plugin/src/server/acp.ts)、[通用会话映射与模式发现](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts)；[官方旧源码与协议笔记](grok-responses-upstream-contract.md)；[Grok-UI、Grok App、Zed 对照](grok-responses-community-practices.md) | 公开源码证据。Grok 1.0.45 不能证明目标 1.0.92 的字段或完整处理。 |
| **R** | [既有运行与旧链路](grok-build-responses-baseline.md)；[历史运行观察](grok-responses-upstream-contract.md#34-同版日志统计1092-安装后历史运行) | 失败场景和原始事件候选；不能锁定所有入口或确认首轮失败根因。 |

本次 I 新读回的范围：`initialize` 宣告 image、embeddedContext（audio 为 false）、会话 load/list/resume/close、MCP HTTP/SSE；扩展元数据宣告文件通知、部分 hook 决策和部分 X 工具覆盖。这些都只是声明。空会话 `session/new` 只有 `model` 配置项且没有 `modes`，`plan` 与 `default` 切换各自有模式回报；两批 `available_commands_update` 实际列出 `compact`、`always-approve`、`context`、`session-info`、`feedback`、`deep-research`、`workflow`、`goal`、`loop`，还看到了 setup 和 MCP 初始化类通知。只看到命令名，不代表点了能完成，也不保证其他账号、模型或连接路径有同一清单。D15 的 `x.ai/` 写法与已观察到的 `_x.ai/` 扩展通知需按实际 wire 区分。

下文区分文档、源码、安装配置、隔离运行、历史观察、测试、业务验收和发布部署证据。当前隔离握手只覆盖协议发现与模式切换，尚无实际插件验收或发布。

### A｜先验收：回合状态、取消和三种用量（Q4）

| 项目 | 责任层／证据 | 实际验收动作和缺口 |
| --- | --- | --- |
| A01 正常进入、输出、结束 | Grok → 标准 ACP → Paseo；D15/S/R | 发送普通两轮；比对 CLI 与 Paseo 的文字、工具执行顺序、正常终止。首轮另做干净纯文本正对照，再测边缘字符；只有 1.0.92 可重现时才归因。当前新入口未跑。 |
| A02 重试次数、原因、恢复 | 模型通道触发，Grok 决定重试，插件映射原生通知；S/R | 用可控测试端点分别给出短暂 502/503、断流、429，随后恢复；比对官方和 Paseo 尝试次数、已知上限、原因、回合归属和继续输出。再跑正常通道；无重试不显示重试，缺上限不猜。旧样本用于复验，不增加宿主自己的重试。 |
| A03 最终失败或耗尽 | Grok 通知、prompt 终结与宿主收尾；S/R | 持续错误直到耗尽，另验认证/配额失败、CLI 退出和连接中断；显示已失败、不再转圈、下一轮仍可操作。保留部分输出，不把异常 EOF 当成功；不把用户取消归为上游失败。实测确认旧候选事件在 1.0.92 的字段和先后。 |
| A04 用户取消和竞争 | 原生 `session/cancel` 与 Paseo 会话协调；D03/S | 首 token 前、工具运行中、退避重试中、等待权限/Plan/追问时分别点停止；有确认才显示已取消。无确认或进程丢失给真实结果。双击和迟到事件不得重启旧回合；新一轮、另一会话正常，检查进程及后台任务的原生取消规则。 |
| A05 回合用量／本会话汇总 | Grok 声明的数据、厂商回合通知或持久记录；H `grok usage <id> [turn]`、D17/R | 用同会话的原生记录对照各回合输入、输出、缓存等实报字段及可用的成本；核对重试/取消/重连下的去重和归属。部分字段未给则各自显示未知；有证据的 0 才是 0，不把最后一轮当累计。 |
| A06 当前上下文占用 | Grok 模型与压缩事件；I `context`、D04/D17/S/R | 多轮增加占用，再手动和自动压缩；核对占用、窗口上限和恢复后的变化。旧 usage proxy 提供的上下文数不能充当回合消耗或剩余额度；仅可得上限就只显示上限。 |
| A07 账户配额／计费 | xAI 账户和计划，或独立的上游账户；H/D04/D17 | 用获准测试账号查看原生 `/usage` 或无参 `grok usage`，核对账户、额度与重置时间；切自带通道后，只有该通道声明等价额度才显示。无权限、无服务或无限制不能混写成 0，不能将 CLI token 换算成账号余额。 |

### B｜再验收：人决定后才继续（Q2、Q3）

| 项目 | 责任层／证据 | 实际验收动作和缺口 |
| --- | --- | --- |
| B01 权限选项和规则 | Grok 策略、标准 ACP 权限、Paseo 对话框；H/D22/S | 在临时目录逐项对照「允许一次／记住（原生提供时）／拒绝一次／拒绝并停止」与命令最终效果；跨会话验记忆范围，核对显式 deny 优先、Auto-review 和 Always-approve、`acceptEdits`/`dontAsk` 的实际入口与原生可用条件。对话框用原生选项，按钮要验证真实权限结果。 |
| B02 沙盒与信任 | Grok 子进程、平台沙盒、项目/组织策略；H/D07/D10/D18/D22 | 用无害的临时路径测试可写和拒绝，比较正常、受限、自定义策略以及用户配置和管理策略冲突，恢复后保持同等限制。项目 MCP/hook/LSP 未信任前不得自动运行；拒绝后仍可用基础会话。记录 Linux/macOS 沙盒差异、主进程与子进程网络范围。 |
| B03 进入 Plan 和编辑边界 | Grok 模式，ACP 发现与切换，插件按版本补发现；I/D19/S | 手动进入、切回、空闲与运行中切换、Agent 主动请求时允许和拒绝；实际观察 mode 回报。对照目标 toolset 的允许写入范围、shell/MCP/子代理的独立限制，不能承诺「所有进程只读」。1.0.92 证明切换，尚未证明完整流程；不以 `grok agent stdio` 的启动 flag 冒充切换。 |
| B04 预览、评论、批准、退回、退出和回合停止 | 标准 ACP `plan` 为展示；Grok 原生 Plan 进出请求及用户回应是另一条路；I/D03/D19/S | 请 Grok 为临时项目写计划，看到全文或原生空态；未批先验无实施改动；退回加说明或行内评论，仍在 Plan，展示新版；批准（含批注）才继续并核对改动；另验退出计划和停止回合各自的状态、保存预览、断连/恢复时没有悬挂或越过审批。原生支持哪些按钮按实回传；跨会话和重复点击用反例。 |
| B05 原生追问 | Grok 的 `ask_user_question`、厂商双向请求、Paseo 问答入口；D03/D19/S | 实际触发原生请求，对照单选、多选、多题、自由输入、跳过与停止回合；答案要被 CLI 收到并用于下一步。普通聊天不得误当答案；错误/过期请求不可串到别的回合，断连后明确失效或恢复。旧结论为请求路径候选，需记录目标版本的方法、回包及等待状态。 |
| B06 MCP 询问和认证 | 工具服务器、标准/厂商 ACP、OAuth 和用户；I/D03/D07 | 用本地测试 MCP 触发表单和 URL 同意，验输入错误可更正、提交被工具收到、拒绝或取消能解除等待。切换 MCP server 或会话不会把值回给另一台；OAuth 用专用账号，回调成功后再调用一次真实工具。标准 permission、Grok 问答、MCP elicitation 各自闭环。 |

`AcpTransformer.notification` 提供的是单向翻译（commands/config/timeline/notice），没有对厂商请求回包的入口。先核对现有权限、问答、计划组件能承接什么，再用真实请求证明是否需要最小的公共接口。一条普通文本回复、把追问冒充权限、或只画出计划卡，都不能通过 B 组。

### C｜会话、内容、工具和 MCP

| 项目 | 责任层／证据 | 实际验收动作和缺口 |
| --- | --- | --- |
| C01 会话身份和作用目录 | Grok + 标准 ACP + Paseo；H/I/D01/D17/S | 手动开两条同目录新会话；另对照指定 ID/title、`--continue`、`--cwd`、`--add-dir`、按路径找会话。读写只落在约定项目；模型/模式的有效范围要和官方一致。会话 ID 不混用。 |
| C02 恢复、历史、去重、关闭和归档 | Grok 存储 + Paseo 会话；I/D17/S | 原生 CLI、试用入口各自创建持久会话，重新连接/重启隔离宿主后核对同一原生 ID、工具记录、模式、用量和下一轮；分别验 `load`、`resume`、`list`、`close` 与旧会话行为。用一次归档/恢复、搜索、重命名和临时会话删除对照，区分关闭、归档与不可恢复删除。 |
| C03 分叉与回退 | Grok 会话/文件快照 + Paseo 历史与 Git；H/D04/D15/D17/S | 分叉后 ID 不同、历史起点相同且彼此独立；用两个文件快照分别验对话回退、代码恢复（含 `--restore-code`）和无变更取消。用临时分支验不误删其他编辑或接管原会话。 |
| C04 文本、附件和路径引用 | ACP 内容能力，CLI 与 Paseo 附件 UI，必要时模型；I/D01/D03 | 发送 Markdown、代码块、图片、路径引用/嵌入内容，实际读到预期文件/看懂图片；验找不到文件与不支持格式。音频在当前握手未声明，文档中的 voice 单列 F08。 |
| C05 编辑和终端工具 | Grok 执行器；ACP 文件/终端、工具事件与 Paseo UI；I/D01/D15/D26/S | 用确定的临时文件验证读取、搜索、列目录、逐行编辑/补丁、差异显示与普通命令输出；对照失败工具、工具过滤、超时、输出截断。分别记录标准与兼容工具、目录边界和取消后的真实副作用。 |
| C06 文件监听、索引、查找、Git 与终端扩展 | 厂商扩展或 Paseo 已有等价操作；I/D15/S | 在测试仓库实际新建/改/删文件，看到索引和差异更新；测试 fuzzy 文件/变更/内容、Git status/stage/commit/diffs/discard 和 terminal create/output/kill/wait。若用 Paseo 既有动作，验证同一目录、路径边界和退出结果；不引入第二套 Git/终端界面。 |
| C07 MCP 配置与工具调用 | Grok 解析用户/项目/兼容配置，Paseo 的 ACP 会话可传 MCP；H/I/D07/D15 | 分别调用 stdio、Streamable HTTP、SSE 的本地回显工具；对照配置优先级、启动状态、list/add/update/remove/enable/disable/doctor、动态发现和运行中切换。验证重名、凭证变量、工具过滤、启动/调用超时、OAuth 与子代理继承；MCP 初始化成功不等于工具成功。 |
| C08 本地与服务端搜索、引用 | CLI 内置 web search/fetch、Grok-hosted 的 Web/X search/代码执行、模型与通道；I/D11/D26/S | 使用公开测试页或确定结果，分别证明客户端请求和上游工具确实执行、结构化引用保留；禁用后不执行。X 搜索子类支持按实际目录、版本、账号逐项核对。服务端不支持就写明端点限制；客户端回退另标，不能当作同一证据。 |
| C09 命令发现、队列、侧问 | ACP manifest、CLI、Paseo composer；I/D03/D04/D20 | 区分 shell 命令、TUI 本地命令、用户技能和托管工作流；实际触发每种，验证未知或禁用指令按该原生路径处理。运行中排队两条、编辑/取消/发送，做一次 `/btw`；对照顺序、作用范围、是否改变主回合。 |
| C10 压缩、待办与历史查看 | Grok 状态，ACP/厂商通知，Paseo timeline；I/D04/D17/S | 验手动/自动 compact 的前后占用和保留事实、结构化 todos 四态和恢复、`/session-info`，以及查找/跳转/时间线/历史搜索是否仍能看到同一回合。待办不算运行中的后台进程。 |

### D｜扩展、记忆和后台工作

| 项目 | 责任层／证据 | 实际验收动作和缺口 |
| --- | --- | --- |
| D01 项目规则、提示与 Agent profile | Grok 启动和项目发现，ACP `_meta`，Paseo 现有设置；H/D12/D15/D26 | 给仓库、子目录、用户和会话各写不同标记，核对优先级、兼容 rules、忽略范围、规则追加和明确覆盖。分别验命名 profile 与临时定义，辨认 shell/leader 差异，不能静默降成默认 agent。 |
| D02 技能 | Grok 用户/项目/插件技能，Paseo 命令入口；D04/D08/I | 加载一个无害技能，验模型自动选用与用户显式唤起、仅手动/禁用、同名限定名和作用目录；用输出标记证明技能内容确实生效。区分 Grok 技能与 MAACS 的 skill inject。 |
| D03 Grok 插件和 Grok 市场 | 由官方 Grok 管理，区别于本项目 npm 插件；H/D09 | 用专用本地 fixture 走 validate、安装、details、启/停、更新、移除、marketplace 的列出/添加/刷新/移除、临时 `--plugin-dir`；用一项行为证明版本改变。验证本地 tag、管理员限制、优先级与信任；不依赖真实市场、不对外推送。 |
| D04 Hooks | Grok 发现/执行，厂商通知或请求，Paseo 展示；I/D10/D26/R | 本地脚本和 HTTP fixture 记录各事件：会话起止、提交 prompt、工具前/后/失败、权限拒绝、通知、回合 Stop/失败、子代理、压缩；验用户/项目/兼容/受管来源、热载/禁用和信任。重点对照 `PreToolUse`、`Stop`、`SubagentStop` 的拦截、续轮，以及超时/异常的实际默认；D/握手与官网的拦截范围表述不完全相同，按目标路径实跑。 |
| D05 记忆与隐私 | Grok 自己的持久存储和账号策略；H/D04/D13/D24 | 用非敏感标记验记忆开关、`/remember`、`/flush`、`/dream`、`/memory`、工作区/全局清理、关闭后不新写，恢复验证实际可见性。企业/ZDR 单验，不通过 Paseo 复制一份记忆库。 |
| D06 原生子代理、角色、Persona | Grok 内部 agent 生命周期，厂商事件；H/D16/R | 用临时项目验证 general-purpose、explore、plan、用户角色、persona、schema、只读限制、继承 MCP/权限、独立上下文、消息往返、观察子记录、完成/失败/取消、深度与工作树隔离。可在 Paseo 看到原生父子结果；不为同一 child 再跑一条 MAACS 委派。 |
| D07 后台命令、monitor、调度 | Grok 进程与厂商通知、Paseo 状态；I/D20/R | 将本地长命令移到后台，父会话继续，读输出、结束或杀掉；用测试计数器验监听消息、持久 monitor 和 scheduler 创建/列出/取消；`/loop` 验即时触发、下一次新回合、过期/限额/停止，并查重连、取消与后台唤醒。Paseo 自己的 schedules 不替代 Grok 原生任务。 |
| D08 Goal、Workflow、Deep Research | Grok 原生工作流与版本、模型通道；I/D04/D28 | 只用临时项目的无害任务；验 Goal 状态、预算、暂停/继续/清除与完成证据；验创建/保存定义、运行列表、状态控制和错误/部分结果。官网的 `/create-workflow` 未在 I 的清单出现，分别核对 TUI、shell 和 daemon 的创建入口。区分 shell 的 Rhai 和 daemon 的 JS/迁移差异，浏览两边真实支持的管理动作；研究用公开资料验来源与取消。命令出现在 I 不代表所有控制可用。 |
| D09 原生 Dashboard | Grok TUI 或 Paseo 的等价项目/会话操作；H/D23/D04 | 以两个隔离会话验切换、预览、回复/派发、置顶、重命名、停止、附着；单验 Tasks/工作流面板与 top-level dashboard 的区别。若一项只能在官方 TUI 操作，列清保留入口和 IPC/账号条件；不把 Paseo 列表当成完整原版。 |

### E｜模型、Fast、媒体与认证

| 项目 | 责任层／证据 | 实际验收动作和缺口 |
| --- | --- | --- |
| E01 模型目录、会话切换、推理强度/窗口 | CLI、标准配置选项/动态厂商通知，账号/通道决定目录；H/I/D04/D11/D15/D26/R | 分别在新会话和进行中会话选择/刷新模型，验实际请求、动态目录增加/删减、当前会话恢复、推理档和不同窗口。禁用/隐藏/不支持档位验真实反馈；当前隔离只有 model 项，不能预填选项。 |
| E02 Fast | 可能是独立型号、特定 agent 的模型设置，或模型 API 服务层；H/I/D04/R | 先取目标账号+通道实时目录并运行一次已列 Fast 选项，与普通选项对照真实模型或 tier 回执和用量。隔离 `fast` 配置被拒，历史目录的 `grok-4.7-build-fast` 不是当前证明；其他 agent 的 bracket selector、API `service_tier` 和推理档不能相互替代。 |
| E03 真实 Responses 承载 | Grok 到目标 Responses 兼容端点；D11/D26/[公开合同](https://developers.openai.com/api/docs/guides/migrate-to-responses#incremental-rollout-checklist)/[本迭代上游笔记](./grok-responses-upstream-contract.md#35-responses-依赖grok-客户端实际发什么) | 在有明确授权的测试配置采集脱敏请求与响应，验文本、工具结果 ID 往返、后续轮、推理兼容、用量、终止事件和不支持的负对照；按实际流判断是否有 replay/续接 ID、加密推理、引用、超时/取消。只在功能失败或确需确认时逐跳定位；HTTP 200 不算通过。 |
| E04 生图、视频和存储 | CLI 原生命令 `/imagine`、`/imagine-video`、xAI 账号、Paseo 附件及 [ZDR 存储](https://docs.x.ai/build/settings/zdr-video-storage.md)；D04 | 用无敏感测试题验证原生模型可用、进度、实际生成、应用能打开/保存、取消与无权限；验证 ZDR 拒绝或获准专用存储。账号未开通/有费用时单列，没有运行证据不展示假能力。 |
| E05 登录、重认证和托管配置 | CLI、账号/设备、企业管理员；H/D02/D05/D26/S | 在隔离用户目录对照 Browser OAuth、device code、API key、OIDC、外部 provider 及 allowlist，验拒绝/过期/刷新/退出后下一轮；`inspect` 和 `setup` 对照本地/项目/managed/requirements 的实际作用。Paseo 不保存或转发本来不需要的密钥。 |
| E06 遥测、排障与数据留存 | Grok 诊断/账号/团队，Paseo 呈现边界；H/D04/D24/D26/[企业政策](https://docs.x.ai/build/enterprise.md) | 用本地 collector/测试账号对照匿名运行数据、出处与开关，验用途、脱敏和用途限制；`trace --local` 先验真实文件，分享/反馈/trace 上传/隐私管理分别验显式动作与拒绝。没有真实授权不触发外发，用缺口保留上传/账号闭环。 |

### F｜终端、主机和其他官方入口

终端侧能力也要逐项判定。如果 Paseo 提供等价操作，用同一个测试项目比对结果；若保留官方命令，则验用户能在 Paseo 的目标主机终端调用且结果相同，明确它是 CLI 能力，不在会话附件中另造界面。远程服务/系统维护按官方管理路径验，不自动启动，账号、平台或授权不足的仍列缺口。

| 项目 | 责任层／证据 | 实际验收动作和缺口 |
| --- | --- | --- |
| F01 Headless 与 SDK | 官方二进制和自动化调用面；H/D14/D15 | 同一无害任务从终端 `-p`、stdin、prompt-file/JSON、verbatim 运行，验 plain、JSON、两类 stream、partial、schema 校验、max turns、非零退出、会话 ID/恢复/命名、权限模式与 tool filter。脚本确认的是 CLI 自动化；它不替代会话以 stdio ACP 流式接入。 |
| F02 ACP 传输、WebSocket/leader/远程 | CLI/宿主进程；H/I/D15/D23 | 用户日用交付只需 stdio。单独在隔离实例验 `agent serve`、代理远端、`agent headless` 中继、`agent leader`/共享连接和 `leader list/info/kill` 实际生命周期；没有账号或远端时给明确限制。不能从 stdio 握手推断 leader、远端或 TLS/代理兼容。 |
| F03 Grok 工作树与 Grove | Git、本机文件系统、Grok leader；H/D17/D27 | 用种子仓库验证 `-w`/ref、create/list/show/rm/gc、恢复关联，独立验 Grove lazy clone、历史补齐、detach/salvage、目录重定向及 clean-artifacts、redirect list/add/del/fixup/unmount、db stats/path/rebuild。记录 FUSE/NFS、凭证访问和隔离保留条件；避免操作现有挂载和工作树。 |
| F04 Cursor 私有 Worker | Grok + Cursor Cloud Agents、账号和主机；H/D26 | 在获准测试组织下核对 worker start/status/stop/controller、leader worker 入口、声明的目录及退出时释放 claim。私有 worker 是官方主机功能，和 Q1 的模型通道、Paseo 自动委派分别记账；未获账号/权限前保留帮助证据。 |
| F05 会话导入/导出、复制与分享 | Grok 会话存储、Paseo 剪贴板/终端、账号；H/D04/D17/官网 | 用临时会话验证 Markdown、指定路径、剪贴板、已存在文件不覆盖，独立验导入和分享链接的权限及删除。随装指南写 `/import-claude`，滚动官网另列 `grok import`，顶层帮助没列后者且 `grok import --help` 只回顶层帮助；`/share` 同样待确认版本、账号与客户端。不能把帮助返回 0 当作命令正常。 |
| F06 终端操作、呈现和可访问性 | TUI/pager、终端/OS，部分有 Paseo 等价操作；H/D03/D04/D06/D21/D25 | 核对帮助/教程/文档/更新日志，欢迎/退出，搜索/跳转/展开/全历史，输入模式和外部编辑器，键鼠/剪贴板/粘贴图像，主题、密度、时间戳、状态栏及其脚本、fullscreen/minimal、Vim、OSC52/`wrap`。浏览器/桌面验证用户操作，终端功能保留官方对照；按 OS/SSH 分别标差异。 |
| F07 安装、版本、诊断和维护 | 官方安装、主机和 Grok 配置；H/D01/D05/D21/D26/官网 | 验 CLI 缺失/版本不兼容时有可执行提示；分开验 `version`/`--version`、`help`、`completions`、`doctor [fix]`、`du`、`inspect`、`setup`、`update` 的检查和固定版本。变更型动作只对临时主机；自动更新相关 CLI 旗标按该子命令的实际帮助核对。 |
| F08 其余文档配置项 | CLI/团队策略／模型或设备；D05/D26/[Settings](https://docs.x.ai/build/settings/reference.md) | 对 voice、代理/TLS、更新通道、兼容扫描、LSP、日志、文件加速、工具集/流式输出及组织限制，用最小配置正反对照。输入能力受 OS/账户限制；本次 ACP 声明 audio=false，不推定语音能进 Paseo。 |

### G｜并排试用、独立分发与交付证据（Q5、Q6）

| 项目 | 责任层／证据 | 实际验收动作和缺口 |
| --- | --- | --- |
| G01 并排试用和回退 | Paseo 入口与持久数据、独立插件；Q5/H/S | 先记录旧会话恢复和实际默认/自动委派；仅手动为新会话选择插件；验试用会话对话、恢复和取消。停用入口后重开会话列表，核对旧入口、旧会话、默认、委派不变；试用会话可见其真实状态，验证重新启用后恢复，停用时不偷换 provider。 |
| G02 一个包，官方宿主可安装 | Paseo npm 安装机制、独立仓库与官方 CLI；Q6/[发布说明](https://paseo.sh/docs/plugins/publishing.md)/[插件来源](https://paseo.sh/docs/plugins/reference.md#plugin-sources) | 检查实际 npm tarball 文件清单，再在干净官方 Paseo 用受控 npm 来源走安装 → 手动试用 → 升级 → 回退/停用 → 再恢复。验证无需额外全局适配器，缺 CLI 和缺接口有明确提示；包不带官方二进制、密钥、私有端点或路径。记录实际通过的最早官方宿主版本；仅 MAACS 可用则按实说。 |
| G03 版本复测、产品界面与真实运行 | 官方 CLI、官方宿主、MAACS 与实际 UI 各层；Q2–Q6/界面验收 | 固定 Grok 版本与哈希、宿主版本、包版本、模型通道、账号类型和平台；升级复测未声明能力及接口变更。对可见流程使用隔离 Playwright，真模型、干净安装与用户操作分别留证。原型和测试夹具都不能认证真实模型、安装或生产。 |

### 命令核对索引

以下覆盖 H 的 25 个顶层子命令（`disk-usage` 和 `v` 是别名）；`-p` 与不带子命令的 TUI 单列。D04 的命令按下表归并到用户操作；额外的官网指令和部署约束也保留，不假设在 1.0.92 都能用。

| 原生命令 / 入口 | 验收项 |
| --- | --- |
| `agent`；`leader`；`worker` | C、F02、F04 |
| `clone`；`worktree` | C03、F03 |
| `dashboard`；`sessions`；`export` | C01–C03、D09、F05 |
| `completions`；`doctor`；`du`；`help`；`inspect`；`setup`；`update`；`version`；`wrap` | E05、F06、F07 |
| `login`；`logout`；`trace`；`usage`；`models` | A05–A07、E01、E05–E06 |
| `mcp`；`memory`；`plugin` | B06、C07、D02–D05 |
| TUI：`/new`、`/resume`、`/dashboard`、`/compact`、`/context`、`/session-info`、`/fork`、`/rewind`、`/copy`、`/export`、`/quit`、`/home`、`/delete`、`/rename` | A06、C01–C03、C10、D09、F05–F06 |
| TUI：`/model`、`/models`、`/effort`、`/context-window`、`/always-approve`、`/auto-review`、`/plan`、`/view-plan` | B01–B04、E01–E02 |
| TUI：`/history`、`/multiline`、`/compact-mode`、`/density`、`/vim-mode`、`/edit-prompt`、`/minimal`、`/fullscreen`、`/theme`、`/doctor`、`/release-notes`、`/docs`、`/tutorial`、`/settings`、`/timestamps`；官网另列 `/help`、`/terminal-setup` | C09–C10、F06–F08 |
| TUI：`/memory`、`/flush`、`/dream`、`/remember`、`/hooks`、`/plugins`、`/marketplace`、`/skills`、`/mcps`、`/config-agents`、`/personas` | B02/B06、C07、D01–D06 |
| TUI：`/loop`、`/goal`、`/deep-research`、`/workflow`、`/workflows`、`/btw`；官网另列 `/queue`、`/tasks`、`/create-workflow` | C09、D07–D09 |
| TUI：`/imagine`、`/imagine-video`、`/feedback`、`/import-claude`、`/login`、`/logout`、`/usage`、`/privacy`；官网另列 `/share`、`/find`、`/transcript` | A07、C10、E04–E06、F05–F06 |
| Headless：`-p`、提示词输入、流、schema、命名/恢复和工具过滤 | F01 |

### 验收怎么记，哪些地方要先过目

- 一条验收记录至少包括：本表 ID、版本/连接路径/账号类型、官方原版操作及实际结果、Paseo 同场景操作及结果、负对照、证据引用。缺项写「待验证」或「受限」，并注明具体层、缺什么和补齐办法。若 CLI 单独具备但 ACP 未暴露，先证明缺口；验证已有等价入口，或提出最小公共接口，或请用户确认保留的官方终端入口与例外。**官方原版也跑不通的场景，不能用宿主模拟测试打勾。**
- 已有的浏览器参考：`acp-provider-catalog.spec.ts`（入口）、`agent-timeline-resume.spec.ts`（恢复）、`agent-stream-ui.spec.ts`（流式状态）、`plan-card-markdown.spec.ts`（内容）和 `acp-permission-choices.real.spec.ts`（真实 ACP 权限形态）。仅在实现触及相应流程时复用或扩展；新增 Grok 的重试/用量、交互卡、试用回退由对应规格覆盖。届时从项目根跑 `npm run e2e:spec -- e2e/browser/<flow>.spec.ts`，真模型使用 `*.real.spec.ts`。这一轮无产品变更，未跑产品 E2E。
- 本附件记录验收提案。尚待确认的是：本清单对「全部功能接入」的处置方式（特别是 F 组的终端入口）、原型中的交互行为，以及整份方案本身。评审通过后再进入规格与实现；生产通道与默认切换单独验证。
