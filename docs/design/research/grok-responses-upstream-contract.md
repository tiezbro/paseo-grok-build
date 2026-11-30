# Grok Build 原生能力基线与官方接入（1.0.92）— Responses 上游合同附注

> 后续[同版本隔离 ACP 实测](./grok-1.0.92-acp-probe.md)补充了本报告：`session/new` 不声明模式，但切换至 Plan 和 Default 都成功，并收到标准模式更新；握手也收到了命令清单。计划审批闭环、在线动态目录与 Fast 仍待验证。

## 核心结论（先行）

1. Paseo 0.18.1 走的是**官方 ACP 入口**（`grok agent stdio`），不是 TUI；文本、thought、工具调用、模型选择、会话续接、取消已映射。
2. **本机这条路未发现独立的 Fast 控件**：同版文档列出的 ACP config options 是 `model` 和 `reasoning_effort`；当前自定义目录没有 Fast。另有 [Paseo #7642](https://github.com/getpaseo/paseo/issues/7642) 的历史记录：Grok 1.0.62 曾在动态模型目录中提供 `grok-4.7-build-fast`。这是另一条模型选择路径，不能据此证明本机的 1.0.92 和自定义通道可用，也不能据静态目录否定它。
3. **Plan 模式有协议基础但未接到 Paseo**：1.0.92 二进制/官方源码支持 `session/set_mode` 与 `CurrentModeUpdate`，但同版文档说 `grok agent stdio` 忽略 plan 启动参数，且未证实 `session/new` 广告 modes；Paseo 当前没有模式入口。
4. **重试/hooks/子代理/后台任务/原生用量/skills 清单都走 `_x.ai/session/update` 或未出现**。Paseo 的 `extNotification` 只解析 vendor commands，这些 x.ai 通知基本全部丢弃；`grok-usage-proxy` 只用 `signals.json` 另行合成 `usage_update`。
5. **切 Responses 不会自动补齐上述 UI 能力**。它影响的是模型侧（加密推理、reasoning summary、上游若支持的服务端工具）；已读的 1.0.45 源码使用完整输入重放，不发送 `previous_response_id`/`store`。1.0.92 的实际请求未抓包。
6. **上游链只作依赖**：Sub2API 公开实现的 Grok 平台走 Responses，并对字段及 SSE 做部分改写；任意实际端点的事件保真、工具执行和用量仍需单独验证。HTTP 200 不等于能力完整。

## 1. 原题和范围

用户目标已纠正为：**Paseo 接入原生 Grok 的功能最佳实践**，而不是围绕代理链路设计一个 Responses 方案。

本笔记的主轴：

1. 以本机安装的 **Grok Build 1.0.92** 为目标，区分它的交互 TUI、官方 `grok agent stdio`（ACP）以及其他有证据的官方入口，逐项说明各自暴露哪些能力。
2. 优先检查：Fast、计划/权限模式、会话续接、工具/MCP、hooks/skills、取消、重试通知、用量。
3. 对照 Paseo 0.18.1 当前“通用 ACP + 外部 wrapper”的实现，标出哪些已映射、哪些遗漏、哪些官方接口未证实。
4. Responses 是模型侧格式；公开兼容端点的分析见附录，不作为代理部署方案。

边界：本轮只读。未读取或展示任何凭证；未访问需要凭证或可能计费的推理/管理接口；未修改生产或宿主配置；未启动/重启守护进程；未跑发布或测试。仅写本文件。

- 观察日期：2026-11-29（Asia/Shanghai）


## 2. 第一手来源

### 2.1 同版现场（Grok Build 1.0.92 / Paseo 0.18.1）

- **Grok 版本**（安装证据）：`grok --version` → `grok 1.0.92 (b06756fd6256)`。
- **同版官方随装指南**（文档证据）：重点为以下篇章。
  - `11-custom-models.md`：三种 `api_backend`、Responses 专属字段、`supports_backend_search`
  - `15-agent-mode.md`：ACP、stdio/serve/headless/leader、扩展方法、session config options、`_meta` 选项
  - `19-plan-mode.md`：plan mode 入口与限制
  - `22-permissions-and-safety.md`：Ask/Auto/Always-approve 与 `_meta.yoloMode`
  - `04-slash-commands.md`：Fast/effort 的模型设置写法
  - `26-config-reference.md`：`model.*` 字段全表
  - `14-headless-mode.md`：`-p`、输出格式、取消、用量
- **同版二进制字符串**（弱证据）：可观察到 `SetSessionModeRequest`、`SessionModeState`、`CurrentModeUpdate`、`UsageUpdate`、`retry_state`、`turn_completed`、`hook_execution` 等。
- **历史事件**（运行观察，非受控测试）：曾观察到标准 `session/update` 与扩展 `_x.ai/session/update`。见 §3.4。
- **对照配置**（安装证据）：此前测试使用自定义模型与 Chat Completions，不能证明目标 Responses 端点行为。
- **Paseo 配置**（安装证据）：Paseo 0.18.1 的对照 provider 使用通用 ACP。
- **Paseo ACP 适配器**（源码证据）：[通用 ACP](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts)。
- **对照环境的外部 wrapper**：启动 `grok agent stdio`、转发 JSON-RPC 并合成上下文占用通知。此 wrapper 不属于本项目或安装要求。

### 2.2 最新官方公开资料

- **docs.x.ai/build**（`documented capability`，最新线上文档）：
  - `https://docs.x.ai/build/overview`
  - `https://docs.x.ai/build/modes-and-commands`
  - `https://docs.x.ai/build/features/plan-mode`
  - `https://docs.x.ai/build/features/permissions`
  - `https://docs.x.ai/build/cli/headless-scripting`
  - `https://docs.x.ai/build/cli/reference`
  - `https://docs.x.ai/build/settings/reference`
- **docs.x.ai/developers**（`documented capability`，xAI API，不是 Grok Build 客户端）：
  - Responses REST 参考：`https://docs.x.ai/developers/rest-api-reference/inference/responses`
  - Reasoning：`https://docs.x.ai/developers/model-capabilities/text/reasoning`
  - Web Search：`https://docs.x.ai/developers/tools/web-search`
  - X Search：`https://docs.x.ai/developers/tools/x-search`
  - Pricing / Priority Processing：`https://docs.x.ai/developers/pricing`
- **xAI 官方公开源码快照**（`source-code behavior`，仅作方向性佐证）：
  - `https://github.com/xai-org/grok-build`，main commit `2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8`（2026-09-29），`Cargo.toml` 版本 `1.0.45`。
  - 该快照**早于**本机 1.0.92，不能当成同版源码；只用它确认请求构造、ACP 方法、模式枚举等结构性事实。
- **同版 docs 与最新 docs 的差异**：最新 `docs.x.ai/build` 的 ACP 页面基本与 1.0.92 同版文档一致（仍只文档化 `model` + `reasoning_effort` 两个 config option），没有新增 Fast/ACP 模式说明。公开源码快照 1.0.45 反而比 1.0.92 旧，且缺少 1.0.92 文档中的 daemon route 细节。结论排序：**本机 1.0.92 文档/日志/二进制 > 最新 docs.x.ai/build > 公开源码 1.0.45**。

### 2.3 无法确认的第一手来源

- 任何实际部署的兼容上游版本、配置及事件保真度尚未实测。公开源码只用于建立测试假设。

## 3. 每条来源支撑的事实结论

### 3.1 官方集成入口盘点（责任层：Grok Build）

| 入口 | 证据 | 暴露的能力 | 边界 |
|---|---|---|---|
| 交互 TUI `grok` | 同版 `01/04/19/22`；最新 `modes-and-commands` | 完整原生：模式循环（Normal/Plan/Auto-review/Always-approve）、plan 审阅、Fast（仅当模型目录/agent 支持）、hooks、skills、subagents、后台任务、重试 UI、用量、slash commands | 只能人机交互，Paseo 不能直接驱动 |
| Headless `grok -p` | 同版 `14`；最新 `headless-scripting` | 单轮/多轮 headless、`--output-format plain/json/streaming-json/streaming-messages-json`、`--resume/-c/-s`、plan hold、`--always-approve`、结果用量 | 无交互审批；`streaming-*` 只读，工具审批需 ACP |
| ACP `grok agent stdio` | 同版 `15`；最新 `headless-scripting#acp`；官方源码 1.0.45 | `session/new`、`session/load`、`session/resume`、`session/prompt`、`session/cancel`、流式 `session/update`、工具调用、reasoning、权限请求；`configOptions`（model + reasoning_effort）；`x.ai/*` 扩展 | 官方文档只保证上述面；plan/Fast 不在文档化 ACP 面内 |
| ACP `grok agent serve` | 同版 `15` | 同一 agent 的本地 WebSocket 服务（`--bind`、`--secret`） | 需自管进程/凭证 |
| ACP relay `grok agent headless` | 同版 `15`；官方源码 | 出站 WebSocket relay | 面向 Web UI，不是本地 Paseo 路径 |
| `grok agent leader` | 同版 `15`；官方源码 | 多客户端共享 leader | Paseo 当前不用；leader 重启会丢 always-approve |
| daemon route | 同版多处；最新 docs | 托管/桌面/远程会话的后台服务 | 不是 Paseo 可用的公开本地入口；本笔记不把它当接入点 |

Paseo 当前使用的是第 3 行：`extends: acp` + 外部 wrapper → `grok agent stdio`。这属于**官方 ACP 入口**，但不是完整 TUI。

### 3.2 逐项能力：Grok 原生 vs Paseo 当前映射

责任层缩写：G = Grok Build；A = ACP 协议/agent；P = Paseo 0.18.1 适配器；W = 外部 wrapper；M = 模型传输（Responses/上游）。

| 能力 | Grok 原生证据 | 责任层 | 证据类 | Paseo 当前状态 |
|---|---|---|---|---|
| **Fast** | 同版 `04-slash-commands.md` 只把 `fast=true` 描述为“某些 agent 自行解析的模型设置”，并给 `grok-4.7[fast=true]` / `grok-4.7-high-fast` 示例，同时明确说 built-in agent 既不解析 flat id 也不列 settings；同版 `11-custom-models.md` 的 `[model.*]` 字段表**没有** fast 字段；官方源码 1.0.45 未找到 model option 实现，chat modes 被硬关（`process_chat_mode_enabled() -> false`），Responses 请求 `service_tier: None`。 | G（模型目录/agent）；A（无 config option）；P（无控件） | documented capability + source-code behavior + installed state | **未暴露**。ACP `configOptions` 只有 `model` 和 `reasoning_effort`（同版 `15` + 源码 1.0.45 `session_config.rs`）；没有 Fast 开关，Paseo 无法显示。xAI API 的 `service_tier: "priority"` 是另一层能力；公开源码快照 1.0.45 的 Grok Build 客户端不发送 `service_tier`（1.0.92 未抓包）。 |
| **计划模式 Plan** | 同版 `19-plan-mode.md`：TUI 和 `grok -p` 支持；`grok agent stdio`/`serve` **忽略** `--permission-mode plan`。官方源码 1.0.45 仍有 `SessionMode::{Default, Plan, Ask}`、ACP `session/set_mode`、plan enter/exit 时发 `CurrentModeUpdate`。 | G（TUI/-p）；A（set_mode 存在但文档未承诺）；P（无模式入口） | documented capability + source-code behavior + 同版日志 | **未映射**。Paseo 的 ACP 适配器支持 `availableModes` 和 `setSessionMode`，但 `session/new` 请求只发 `cwd` + `mcpServers`，不发 `_meta`；Grok 1.0.92 是否在 `session/new` 响应里广告 modes 未被现场证实。历史 1.0.77 观察是无 modes；1.0.92 只有一条原生会话日志含 `current_mode_update: plan`，不足以证明 ACP 子进程会广告 plan。 |
| **权限模式** | 同版 `22`：ACP 客户端可在 `session/new/load/resume` 用 `_meta.yoloMode: true` / `autoMode: true`；无模式时 agent 会话从 **Ask** 开始（TUI 从 auto-review 开始）。 | G（Ask/Auto/Always）；A（`_meta`）；P（未发 `_meta`） | documented capability + source-code behavior | **部分映射，语义不同**。Paseo 不发 `yoloMode`/`autoMode`；它有自己的 `auto_accept`，只自动响应权限请求。结果是：Grok 仍处于 Ask 模式，deny 规则/hooks 仍生效；Paseo 的 auto-accept 不等于 Grok Always-approve。 |
| **会话续接** | 同版 `15`、`17-sessions.md`：ACP `session/new/load/resume`；`initialize` 广告 `loadSession`/`sessionCapabilities.resume`。 | A；P | documented capability + source-code behavior | **已映射**。Paseo 检测 `loadSession` 后调 `loadSession`，否则 `unstable_resumeSession`，均带 `cwd` + `mcpServers`。Wrapper 原样转发并存 `signals.json` 路径。 |
| **工具/MCP** | 同版 `15`：ACP 覆盖工具调用更新、权限、`session/new` 的 `mcpServers`；`07-mcp-servers.md` 有 ACP client filesystem 的限制说明。 | A；P | documented capability | **基础已映射**。Paseo 传 MCP servers；`tool_call` / `tool_call_update` 映射为时间线。Grok 的 `x.ai/fs/*`、`x.ai/git/*`、`x.ai/terminal/*`、`x.ai/search/*` 扩展 Paseo 不使用。 |
| **Hooks** | 同版 `10-hooks.md`：Pre/PostToolUse、Stop、StopCancelled、UserPromptSubmit 等；运行时通过 `_x.ai/session/update` 的 `hook_execution` 通知可见。 | G（执行）；A（通知）；P（丢弃） | documented capability + 同版日志 | **执行在 Grok 内发生，Paseo 不可见**。1.0.92 后日志 22,529 条 `hook_execution`，Paseo 的 `extNotification` 只解析 vendor commands，其余只 log；界面无 hook 状态。 |
| **Skills** | 同版 `08-skills.md`：项目/用户/bundled/plugin skills，作为 slash commands 出现。 | G；A（命令清单可选）；P（未观测到） | documented capability + 同版日志 | **未证实**。1.0.92 后 4,440 个会话日志中 `available_commands_update` 为 0；Paseo 有命令处理逻辑，但 Grok 没有在 ACP 上广告命令清单。skills 是否出现在 Paseo 取决于这条通知，当前无证据。 |
| **取消** | 同版 `10` 提到 client `session/cancel`；官方源码 1.0.45 `cancel()` 默认 `cancelSubagents: true`。 | A；P | documented capability + source-code behavior | **已映射**。Paseo 调 `connection.cancel({sessionId})`；Grok 缺省取消 subagents。`cancelTrigger` Paseo 未发，Grok 视为 user-initiated。 |
| **重试通知** | 同版 `15` 明确 `x.ai/session_notification` 覆盖 retry state、auto-compact；1.0.92 日志 422 条 `retry_state`（同时含 `attempt/max_retries/reason`）。 | G（发出）；A（x.ai 扩展）；P（丢弃） | documented capability + 同版日志 | **未映射**。Paseo `extNotification` 只处理可解析的 commands；`retry_state` 只 trace log，界面仍显示“运行中”。这是历史“卡很久无提示”的直接机制。 |
| **用量** | 同版 `14` headless 结果有 usage；`15` 未列 `usage_update`；二进制有 `UsageUpdate` 类型；1.0.92 后日志 `usage_update` 为 **0**；`turn_completed` 1,188 条，带完整 usage（input/output/cached/reasoning/modelCalls/modelUsage）。 | G（turn_completed）；A（无 usage_update）；P（不解析 turn_completed）；W（合成 usage） | documented capability + source-code behavior + 同版日志 | **靠 wrapper 兜底**。`grok-usage-proxy` 在 prompt 结束后读 `signals.json`，向 Paseo 发合成 `usage_update`；初次还会按模型上下文发 0 used。原生 ACP 没有给 Paseo 用量。 |
| **子代理/后台任务** | 同版 `16-subagents.md`、`20-background-tasks.md`；日志 `subagent_spawned/finished` 各 28、`background_tasks` 833、`task_backgrounded/completed` 各 258。 | G；A（x.ai 通知）；P（丢弃） | documented capability + 同版日志 | **可见性缺失**。Paseo 只看到工具调用，不看到子代理/后台任务状态。 |
| **模型与 thinking** | 同版 `15`：`session/new`/`load` 返回 `configOptions`；`model` + `reasoning_effort`。源码 1.0.45 `build_acp_config_options` 只生成这两个 select。 | A；P | documented capability + source-code behavior + installed state | **基础已映射**。Paseo 从 `configOptions` 推模型与 thought_level；但本机 `config.toml` 没有 `reasoning_efforts`，`provider-models.json` 的 thinking options 可能是旧快照；需要现场确认 `session/new` 是否真的返回 effort 选项。历史观察多轮 `reasoningTokens=0` 提示 effort 可能没到上游。 |
| **Auto-update** | 同版 `15` 建议 ACP/脚本加 `--no-auto-update`。 | G；W | documented capability | Paseo 的 wrapper 没有传 `--no-auto-update`；当前配置 `auto_update = true`。不是功能缺口，但会给 ACP 子进程带来后台更新检查。 |

### 3.3 Paseo 0.18.1 的实际处理面（源码行号）

`acp-agent.js` 已确认：

- `translateSessionUpdate` 处理：`agent_message_chunk`、`agent_thought_chunk`、`tool_call`、`tool_call_update`、`plan`、`current_mode_update`、`config_option_update`、`session_info_update`、`usage_update`、`available_commands_update`（约 2469–2512 行）。
- `extNotification(method, params)` 只把通知交给 `extensionCommandsParser`；没有 parser 时只 log（约 2152–2160 行）。因此 `_x.ai/session/update` 的 `retry_state`、`hook_execution`、`turn_completed`、`background_tasks`、`subagent_*`、`auto_compact_*` 全部不进入 UI。
- `setMode` 优先用 `availableModes` → `connection.setSessionMode`（约 1667 行）；否则找 category 为 mode 的 config option。Grok 的 ACP config options 没有 mode category，session 响应也未证实有 modes，所以此路径对 Grok 不成立。
- `initializeNewSession` 只发 `cwd` + `mcpServers`，没有 `_meta`（约 1340–1348 行）。
- `cancel` 调 `connection.cancel({ sessionId })`（约 2003 行）。
- `usage_update` 处理会填入上下文表（`handleUsageUpdate`）；`turn_completed` 不被使用。

Wrapper 已确认：

- 启动 `grok agent stdio`；双向逐行转发；识别 `session/new`、`session/load`、`session/resume`、`session/set_config_option`、`session/prompt`。
- 在回合结束后读取本地状态文件，把 `contextWindowTokens` / `contextTokens` 合成为 `usage_update`；这只能作为上下文占用。
- 不解析 `retry_state` / `hook_execution` / `turn_completed`；不修改这些消息，只是转发（Paseo 丢弃）。
- 没有 `--no-auto-update`；没有处理孤立 UTF-16 代理项（历史会话里“首条消息失败”的候选原因仍未修）。

## 3.4 同版日志统计（1.0.92 安装后，历史运行）

早期对照观察有 `retry_state`、`hook_execution`、`turn_completed`、`background_tasks`、`task_backgrounded`、`task_completed` 和子代理事件，也记录了标准 Plan 模式更新。日志可能混有多种入口，因此不公开会话细节或据此标注实测通过。

说明：这是按文件更新时间筛选的会话落盘记录，未锁定每条消息的二进制版本和客户端入口。没有搜到 `usage_update`/`available_commands_update` 只说明这批记录未观察到，不能据此断言 ACP 默认不发送；例如 [Zed #61496](https://github.com/zed-industries/zed/issues/61496) 有收到命令清单的历史报告。验收需看目标版本握手和线上轨迹。

## 3.5 Responses 依赖：Grok 客户端实际发什么

同版文档与官方源码 1.0.45 一致指向**无状态全量重放**：

- `conversation/responses.rs` 构造 `CreateResponse` 时：`previous_response_id: None`、`store: None`、`service_tier: None`、`include: None`；`reasoning` 发 `effort`（映射后的档位）+ `summary`（默认 `concise`）；`input` 是完整 items，包含 `reasoning` 项（可带 `encrypted_content`）。
- 同版 `11-custom-models.md`：Responses 下默认请求 concise reasoning summary；“plain-text reasoning”只有 `supports_reasoning_text_replay = true` 才会回放。
- xAI 最新 API 文档：`/v1/responses` 支持 `previous_response_id`/`store`（默认保存 30 天）、`service_tier: priority`、加密推理；但**公开源码快照 1.0.45 的 Grok Build 客户端不发送这些字段**，1.0.92 未抓包。API 能力 ≠ 客户端行为。

对 Paseo 的含义：按已核查的旧版客户端行为，优先验证完整输入重放与结构化结果，不预先要求 Sub2API 保存会话状态。以目标版本的实际请求确定是否需要上游续接 ID。

## 3.6 服务端工具与 Fast 的边界

- 同版 `11-custom-models.md`：`supports_backend_search = true` 才启用 Grok-hosted 服务端搜索；默认 `false`（源码 1.0.45 `tools/config.rs`）。客户端 `web_search` 工具另有 fallback 模型。
- xAI API 文档：`web_search`、`x_search`、`code_execution` 是 Responses 服务端工具；`x_search` 仅 Responses API。它们需要**上游端点真正实现**。
- 公开资料不能证明第三方 Responses 端点实现了这些工具。即使请求返回 200 也不能推断工具执行。Fast 型号与 xAI API 服务等级属于不同接口；目标版本未抓包。

## 4. 对当前方案的影响

1. **Paseo 现在能保留的核心原生行为**：文本流、thought、tool_call/tool_call_update、模型选择、reasoning_effort（若 Grok 广告）、session new/load/resume、cancel、权限请求（Paseo 自己的 auto-accept）。这些都在官方 ACP 面内，不依赖 Responses。
2. **Paseo 现在缺失的原生行为**：
   - Fast（无 ACP 字段，当前自定义模型目录也没有）
   - Plan 模式的显式入口/模式选择（Grok ACP 有 `session/set_mode` 能力，但 Paseo 没拿到 modes；1.0.92 现场未证实）
   - 重试提示（`retry_state` 被丢）
   - hooks 状态（`hook_execution` 被丢）
   - 子代理/后台任务状态（`subagent_*`/`background_tasks` 被丢）
   - 原生用量（`usage_update` 未出现；靠 wrapper 读 `signals.json`）
   - skills/slash command 清单（`available_commands_update` 未出现）
3. **这些缺口大多不是 Responses 能解决的**。切到 Responses 在端到端保真的前提下改善的是模型侧：加密推理、reasoning summary、以及上游若支持时的服务端工具；不会自动带来 Fast、plan、retry、hooks、usage 的 Paseo UI。
4. **若要补，需要 Paseo 的 Grok 专用适配层**（不是本轮决定，也不在本笔记设计代理方案）：至少解析 `_x.ai/session/update` 的 `retry_state`/`hook_execution`/`turn_completed`/`background_tasks`/`subagent_*`，并处理 modes/`_meta`。仅靠通用 ACP + wrapper 无法看到这些内容。
5. **上游链影响（只作依赖）**：已核查的 Grok 1.0.45 客户端按完整输入重放；Sub2API 当前 main 的 Grok 路径经字段清洗、工具过滤和 SSE 处理后向上游使用 Responses，不强制 Chat Completions。目标版本的请求、部署配置、事件保真和工具执行仍需验证（附录 B）。

## 5. 矛盾和仍不确定的内容

1. **Plan over ACP**：同版 `19-plan-mode.md` 说 `grok agent stdio`/`serve` 忽略 `--permission-mode plan`；但 1.0.92 二进制含 `SetSessionModeRequest`/`CurrentModeUpdate`，官方源码 1.0.45 有 `set_session_mode` 并在 plan enter/exit 发 `CurrentModeUpdate`，1.0.92 日志也有 1 条原生会话的 `current_mode_update: plan`。**未解决**：1.0.92 的 `session/new` 是否广告 `availableModes`、Paseo 能否通过 `session/set_mode` 切 plan，需要一次无推理的 ACP 握手探针（本轮未跑）。
2. **Fast**：同版文档提到 `fast=true`，但公开源码 1.0.45 未找到 model option 实现、chat modes 硬关、构造 Responses 时 `service_tier` 为 `None`；本机自定义模型目录也不带 fast。**判断**：Fast 是 xAI 托管 agent/模型目录的能力，不在当前自定义端点 + ACP 路径；但“官方托管 agent 在 1.0.92 是否真的支持”没有第一手现场。
3. **Usage**：ACP 协议有 `UsageUpdate` 类型，1.0.92 日志 0 条；wrapper 仍在用 `signals.json` 合成。**未知**：是否存在某个 client capability 会让 Grok 发 `usage_update`；本轮未做 ACP 探针。
4. **Thinking options**：宿主可声明思考选项，但要通过目标端点证明实际接受、应用并回报用量；推理用量为零的旧样本不能证明原因。
5. **最新文档 vs 同版**：`docs.x.ai/build` 最新页面仍只文档化 ACP 的 model/reasoning_effort；公开源码 1.0.45 旧于本机 1.0.92。任何“最新源码如此”的结论都要降级为方向性佐证。
6. **上游链**：公开源码不能代表某次部署。事件保真和工具执行需要单独验证。详见附录 B。
7. **历史证据时效**：限流和首条消息失败均为历史观察，不能当作目标版本验收结果。

## 6. 观察日期与版本

- 观察日期：2026-11-29（Asia/Shanghai）
- Grok Build：1.0.92（`b06756fd6256`）
- Paseo：0.18.1（CLI 包），daemon 0.18.1
- 同版文档：随 1.0.92 安装的官方指南
- 公开源码快照：xai-org/grok-build `2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8`（1.0.45，2026-09-29）
- 最新官方文档：docs.x.ai（页面 last updated 2026-06/07/10 不等）


## 附录 A：8 类证据分账

| 证据类 | 本笔记中支撑的内容 |
|---|---|
| `documented capability` | 同版随装指南及 docs.x.ai 的公开文档 |
| `source-code behavior` | Paseo `acp-agent.js`；wrapper `grok-usage-proxy`；xai-org/grok-build 1.0.45 的 `conversation/responses.rs`、`session_config.rs`、`session_mode.rs`、`mvp_agent/acp_agent.rs`、`notification_bridge.rs`、`chat_modes.rs`；1.0.92 二进制字符串（弱） |
| `installed or configured state` | `grok --version`、Paseo 0.18.1 包；对照配置使用通用 ACP |
| `currently running state` | 本轮未读取在线运行态；未连接 daemon/agent，未调用推理接口 |
| `remote state` | 仅公开网页/GitHub raw；未访问需要凭证的远端 |
| `test evidence` | 1.0.92 后的真实会话 `updates.jsonl` 统计（历史运行，非受控测试）；历史运维笔记中的验证记录（旧版本） |
| `business acceptance` | 无；本轮不做 |
| `release or deployment evidence` | 无公开部署验证；公开源码不能代替目标环境观察 |

## 附录 B：Responses 上游链（压缩，只作依赖）

### B.1 逐跳事实

| 跳 | 第一手 | 事实 | 边界 |
|---|---|---|---|
| Grok Build → Sub2API | 同版 `11`；源码 1.0.45 `conversation/responses.rs` | Grok 发无状态 Responses：完整 `input`、`reasoning.effort/summary`、无 `previous_response_id`/`store`/`service_tier` | 1.0.92 的线上报文未抓包；源码 1.0.45 略旧 |
| Sub2API 入口 | [公开源码](https://github.com/wei-shaw/sub2api) | 平台 `grok` 的 `POST /v1/responses` 可通过 `forwardGrokResponses` 转发 Responses，不转 Chat Completions | 部署版本或后续代码可能不同 |
| Sub2API 清洗 | 同上 `openai_gateway_grok.go` | 映射 model；删除 `prompt_cache_retention`/`safety_identifier`（grok-4.5 另删 penalty/stop）；递归删 `external_web_access`；`additional_tools` 提升为顶层 `tools`；过滤工具类型到 `code_execution/code_interpreter/collections_search/file_search/function/mcp/shell/web_search/x_search`；删 reasoning 的 `content:null`；encrypted-content 400 重试 | 当前 main 对 OpenAI 平台的 HTTP `previous_response_id` 仅允许 API-key 账号；Grok 平台不走该限制，但 Grok 不发此字段。旧缓存版直接拒绝 HTTP `previous_response_id` |
| Sub2API 流 | 同上 `openai_gateway_response_handling.go` | SSE 行级透传，但会改 model 名、纠正工具调用、归一化终止输出、恢复 client tool/namespace、清洗 `response.failed`；`usage_update` 非本层概念 | 透传 ≠ 原样字节；下游看到的事件类型通常保留，字段可能被改写 |


| 目标模型端点 | 需实测 | 查事件保真、加密推理重放、工具执行、取消和用量 | 不把兼容格式当原生 xAI 能力 |

### B.2 200 / 事件保真 / 能力执行三层区分

| 层 | 正面证据 | 反面/缺失 | 能下的结论 |
|---|---|---|---|
| HTTP 200 | Sub2API 公开入口存在 | 未验证目标端点 | 200 只能说明入口可达 |
| 事件保真 | Sub2API 逐行透传、有已知改写；Grok 解析 `response.*` 事件 | 无目标端点的完整流对照 | 未证明 |
| 能力真正执行 | 无 | 无 web_search/x_search/code_execution 的返回样本；无 reasoning encrypted_content 回放样本 | 不能标注“支持” |

### B.3 正反对照（用于后续逐跳验证，不在本轮执行）

- **正面应看到**：`response.created` → `response.output_item.added`/`delta`/`done` → `response.completed`；`function_call` 有 `call_id`，下一轮 `function_call_output` 能关联；reasoning item 带 `encrypted_content` 或被客户端按 `supports_reasoning_text_replay` 处理；`usage` 在终止事件；取消后以 `response.failed`/`cancelled` 或连接关闭收束。
- **反面信号**：HTTP 200 却缺创建或终止事件；工具没有结构化条目或丢了调用 ID；加密推理不可重放；终止事件缺输出或用量；上游内部重试让 Grok 只看到等待。
- **当前不能下结论**：目标端点是否执行服务端工具、是否保留续接和服务等级字段，以及 Grok 1.0.92 实际请求哪些字段。

### B.4 零凭证验证边界（供后续迭代）

- 在隔离环境把 Grok 的 `base_url` 指向本地 mock，记录请求体与 SSE 期望；无需连接生产上游。
- 逐跳探针：每跳只发一个最小 `POST /v1/responses`（`input` 一条 user message，`stream=true`），记录状态码、首事件、终止事件、usage；工具测试另发 `function` 工具并回传 `function_call_output`。
- 服务端工具：只有在拿到端点明确声明后才测试；不把 200 当能力证明。
- 以上均需用户另行授权；本轮未执行。
