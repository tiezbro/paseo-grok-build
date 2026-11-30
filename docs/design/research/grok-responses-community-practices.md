# Paseo 接回 Grok Build 原生能力的社区实践

> 状态：Stage 1 调研笔记，只读公开资料；不构成选型定稿，不替代方案磋商。
>

> - 观察日期：2026-11-29（本机日期；GitHub API 与公开页面观察）
> - 范围纠正：本笔记按“把 Paseo 接入原生 Grok 的功能最佳实践”重写。主案例是实际把 Grok Build CLI/ACP 接入第三方宿主或 Paseo 的开源实现、维护者 issue/PR 与可回读文件；Paseo 的 `runAcpProvider`/transformer 只作本项目对照，不算独立社区案例。LiteLLM/vLLM/通用 Responses 代理不再作为主案例，只在确实限制 Grok 原生能力时作短附注。
> - 范围仅限公开资料；未测运行态、未访问需凭证或可能计费的接口。
> - 证据来自开源代码、文档与维护者讨论。当前实测另见[隔离探针](grok-1.0.92-acp-probe.md)。

---

## 1. 原题和范围

### 1.1 本席要回答的问题

1. 社区里有哪些实现，真的把 `grok agent stdio` 当成原生 Grok Build 运行时接进第三方宿主或 Paseo？它们是否保留 CLI 原生执行，而不是重写 agent？
2. 它们分别怎样保留 Grok 原生能力：权限、模式/计划、会话、MCP/工具、Fast、用量、重试/取消？
3. 厂商扩展（`_x.ai/*` / `x.ai/*`）在哪一层转译？哪些扩展是通知、哪些是请求？宿主如何显示不支持的能力？
4. Paseo 的 `runAcpProvider`/`AcpTransformer` 能覆盖到哪一层，哪里必须改核心或等待上游？
5. 如果要做一个“接回原生能力”的迁移试点，最小可回读证据是什么？

### 1.2 本席不回答的问题

- 模型 API 与 Responses 兼容端点的逐跳行为；参见[上游协议笔记](grok-responses-upstream-contract.md)。
- Paseo 当前 daemon/宿主是否已安装某个版本、是否已开启某个插件；本席未采集安装态或运行态。
- 最终采用“通用 ACP + 薄插件”还是“Grok 专用适配器”；本笔记只给候选机制、取舍和试点证据要求。

### 1.3 搜索范围与缺口结论

- 搜索了 GitHub 仓库、issue/PR、公开文档中的 `grok build`、`grok agent stdio`、`grok acp`、`Paseo grok`、`Zed grok` 等组合。
- **不是没有 Grok 专属案例**：找到 3 个独立的 Grok/ACP 宿主实现，以及 Paseo 核心的 Grok 接入记录。
- **缺口是“完整性”而不是“存在性”**：没有找到任何一个公开实现同时完整保留权限、模式/计划、会话、MCP/工具、Fast、用量、重试/取消这七类能力。每个实现覆盖一个子集，并留下可回读的缺口。
- 没有找到公开的 Paseo Grok 专用 provider 插件完整实现全部 `_x.ai/*`；Paseo 当前主线的 Grok 仍走通用 ACP，缺口由 open issue/PR 记录。
- 社区实现固定的 Grok CLI 版本与本机 baseline（`1.0.92`）并不一致：Grok-UI 文档提到 `0.2.112+` 工作流，Grok App SPIKE 覆盖 `0.2.106`/`1.0.4`，Paseo 目录元数据写 `0.2.11`。因此下文的 wire 细节必须视为“当时版本的行为”，不能直接当成 baseline `1.0.92` 的运行证明。

---

## 2. 第一手来源

### 2.1 固定版本与角色

| 来源 | 角色 | 固定版本 | 许可证（GitHub API 观察） | 本席使用的一手文件 |
|---|---|---|---|---|
| `xai-org/grok-build` | Grok Build 官方源码；用于确认“原生能力面”，不是社区案例 | commit `2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8`（2026-09-29；仓库无 tag/release） | Apache-2.0；README 明确不接受外部贡献 | [README](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/README.md)、[Agent mode 文档](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md)、[session mode](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/session_mode.rs)、[cancel](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/cancel.rs)、[retry/usage 通知](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/notification.rs)、[MCP](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/mcp.rs)、[pager retry 渲染](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/src/app/acp_handler/session_notification.rs)、[模型静态目录](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-models/default_models.json) |
| `joeynyc/Grok-UI` | 独立社区 Grok ACP 控制台；强案例 | commit `31d4aea120338f4d5cb087eecbb0f54d07dd589b`（2026-11-22；release `v0.14.0` 2026-10-12） | MIT | [README](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/README.md)、[架构](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/docs/architecture.md)、[GrokController](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts)、[模型目录](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-catalog.ts)、[controller 测试](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.test.ts) |
| `RongleCat/grok-app` | 独立社区 Grok 桌面工作台；原生 ACP 覆盖最完整 | tag `v0.2.51`，commit `de91d29f6b026500ddf2f5632063dad8364132e4`（2026-11-14） | MIT | [README](https://github.com/RongleCat/grok-app/blob/v0.2.51/README.md)、[ACP SPIKE 与能力矩阵](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/SPIKE-ACP.md)、[P0 能力矩阵](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/P0-能力矩阵.md)、[ACP client](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs)、[模型目录](https://github.com/RongleCat/grok-app/blob/v0.2.51/src/lib/grokCatalog.ts)、[Rust 模型缓存](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/models_catalog.rs) |
| `zed-industries/zed` | 成熟第三方 ACP 宿主；Grok 是外部 agent 之一 | tag `v1.30.2`（2026-11-25） | `NOASSERTION` / Other（复用代码前需单独审许可证） | [config_options.rs](https://github.com/zed-industries/zed/blob/v1.30.2/crates/acp_thread/src/config_options.rs)、[session_updates.rs](https://github.com/zed-industries/zed/blob/v1.30.2/crates/agent_servers/src/acp/session_updates.rs)、[notices.rs](https://github.com/zed-industries/zed/blob/v1.30.2/crates/acp_thread/src/notices.rs)、[agent_server_store.rs](https://github.com/zed-industries/zed/blob/v1.30.2/crates/project/src/agent_server_store.rs) |
| `getpaseo/paseo` | 本项目对照，不是独立社区案例 | commit `8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16`（2026-11-29；release `v0.18.1` 2026-11-27） | `NOASSERTION` / Other | [Grok 目录项](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/app/src/data/acp-provider-catalog.ts)、[通用 ACP client](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts)、[runAcpProvider/AcpTransformer](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/plugin/src/server/acp.ts)、[插件 provider 文档](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/docs/plugins.md)、[Grok usage source](https://github.com/getpaseo/paseo/tree/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/plugins/grok-usage-source) |

### 2.2 维护者 issue / PR / 设计记录

**Zed**

- [#59197 Grok ACP agent does not expose a model selector](https://github.com/zed-industries/zed/issues/59197)：open，2026-06-12；正文贴出 `Rejecting message with error, no handler method="_x.ai/models/update"`，并对比 Claude 的 `configOptions` 标准模型选择。
- [#61496 First session prompt doesn't recognize skills for Grok Build](https://github.com/zed-industries/zed/issues/61496)：open，2026-07-23；`available_commands_update` 已由 Grok 发出，但首个 prompt 前 Zed 未保留命令列表；后续 prompt 正常；评论确认其他 ACP agent 也受影响。
- [#58486 ACP: Grok Build gets stuck at "Plan exit"](https://github.com/zed-industries/zed/issues/58486)：closed 2026-10-02，但关闭原因是 inactivity，不是确认修复。
- [#64429 Registry npx agents fail to launch when package postinstall replaces its bin entry with a native binary](https://github.com/zed-industries/zed/issues/64429)：closed 2026-09-18；Grok Build 的 npm 包 postinstall 把 `bin/grok` 换成原生二进制，Zed 仍用 `node <bin>` 启动，直接报 `SyntaxError`。
- [#58344 ACP: "Yes, and don't ask again" permission prompts are not remembered](https://github.com/zed-industries/zed/issues/58344)：open；评论中的结论是 Grok 按“精确命令（含参数）”记住批准，不是 Zed 的通用 remember；需要 `remember_tool_approvals` 或显式 permission rules。
- [#64545 Fix acp agents not working due to native executable link](https://github.com/zed-industries/zed/pull/64545)：closed，`merged=false`；不能当作已修复证据。

**Paseo**

- [#9350 bug: Grok agents report no token usage (turn usage in _x.ai/session/update is dropped)](https://github.com/getpaseo/paseo/issues/9350)：open；正文给出 `_x.ai/session/update` 中 `turn_completed` 的 usage 存在，但 Paseo 的 `lastUsage` 为空。
- [#7191 bug: Grok 4.7 stays on 4.6 because _x.ai/models/update is ignored](https://github.com/getpaseo/paseo/issues/7191)：closed 2026-10-17；正文说明 `session/new` 先给 baked 4.6/4.5，随后 `_x.ai/models/update` 才给 live catalog；Paseo 记录后丢弃。
- [#7192 fix(acp): apply Grok live catalog from _x.ai/models/update](https://github.com/getpaseo/paseo/pull/7192)：open；提议用该通知刷新 `availableModels` 并重试 `setModel`。
- [#7642 ACP catalog probe drops _x.ai/models/update ...](https://github.com/getpaseo/paseo/issues/7642)：closed 2026-11-21；记录 Grok 4.7 / 4.7 Fast `grok-4.7-build-fast` 在 OIDC token 过期时从选择器消失，只剩 baked 4.6/4.5。
- [#3624 _x.ai/exit_plan_mode returns Method not found, session stuck in plan mode](https://github.com/getpaseo/paseo/issues/3624)：closed 2026-11-20；正文明确 Paseo 不处理该请求，plan mode 保持，后续写入被拒。
- [#11203 fix(acp): support Grok plan review](https://github.com/getpaseo/paseo/pull/11203)：closed 2026-11-28，`merged=false`；提议把 `_x.ai/exit_plan_mode` 接入现有 permission 流。
- [#11213 Grok remains in plan mode when plan approval is requested](https://github.com/getpaseo/paseo/issues/11213)：open；与 #3624/#11203 同一缺口。
- [#3490 bug(grok/acp): ask_user_question RPC returns Method not found](https://github.com/getpaseo/paseo/issues/3490)：open；`_x.ai/ask_user_question` 返回 `-32601`。
- [#3491 fix(server): honor Grok _x.ai/ask_user_question](https://github.com/getpaseo/paseo/pull/3491)：closed，`merged=false`；提议增加 `extMethod`，把 payload 投影到现有 question UI。
- [#7015 fix(acp): bridge native Grok and Cursor question requests](https://github.com/getpaseo/paseo/pull/7015)：open；同一请求分发缺口。
- [#6218 fix(acp): Stop ends a Grok turn that continues after cancel](https://github.com/getpaseo/paseo/pull/6218)：open；#6217 open；Stop 后 Grok 在同一进程再起一轮，Paseo 的 turn 状态与下一轮冲突。
- [#9886 fix(acp): track Grok background wake turns](https://github.com/getpaseo/paseo/pull/9886)：open；后台任务唤醒后 agent 仍显示 idle。
- [#8294 bug: Grok agent reports idle while its timeline continues streaming](https://github.com/getpaseo/paseo/issues/8294)：open；与 #9886 同族。
- [#11201 fix(server): expose Grok ACP subagent activity](https://github.com/getpaseo/paseo/pull/11201)：open；提议处理 `_x.ai/session_notification` / `_x.ai/session/update` 的子 agent 生命周期。
- [#10584 fix(acp): authenticate when Grok requires it for session setup](https://github.com/getpaseo/paseo/pull/10584)：open；Grok 1.0.92 可能在本地已登录时仍拒绝首个 `session/new`，要求 `authenticate` 后重试。

---

## 3. 每条来源支撑的事实结论

> 标签对应八类证据。对“未找到处理器”的结论，只表示在固定版本的源码中未找到，不表示运行时绝不会显示。

### 3.0 Grok Build 官方 ACP 原生面（基线，不是社区案例）

**N1. Grok 把 ACP 定义为长期宿主接口，并明确覆盖会话、prompt、流式回复、工具调用、推理流、权限。** `[documented capability]`
- 官方 Agent mode 文档：`grok agent stdio` 是常见本地集成路径；ACP 覆盖 sessions（create/load/resume）、prompts and streamed replies、tool call updates、reasoning/thought streams、permission prompts when the session is not always-approve（[15-agent-mode.md](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md)）。
- `session/new` 的 `_meta` 可带 `yoloMode: true`；CLI flag `--always-approve`/`--yolo` 仍受 deny rules、hooks、admin locks 约束（同文档；[22-permissions-and-safety.md](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/22-permissions-and-safety.md)）。

**N2. 原生模式是 Plan / Ask / Default（Agent），不是“Fast 模式”。** `[source-code behavior]`
- `session_mode.rs` 把 ACP `SessionModeId` 映射到 `PromptMode::Plan / Ask / Agent`，反向映射为 `plan` / `ask` / `default`（[session_mode.rs L3-L18](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/session_mode.rs#L3-L18)）。
- `session/set_mode` 进入/退出 Plan 会持久化并向客户端发 `current_mode_update`（[L44-L125](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/session_mode.rs#L44-L125)）。
- 计划完成并等待用户批准时，Grok 发的是 **request** `_x.ai/exit_plan_mode`，不是普通通知；Paseo #3624 与 Grok-UI 的 handler 都以此命名。

**N3. 原生重试 wire 是 `_x.ai/session/update` 的 `sessionUpdate: "retry_state"`，携带 `Retrying / Exhausted / Failed` 三种状态。** `[source-code behavior]`
- `SessionUpdate` 的 tag 是 `sessionUpdate`；`RetryState(RetryState)` 是其中一个 variant（[notification.rs L515-L524](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/notification.rs#L515-L524)）。
- `RetryState::Retrying { attempt, max_retries, reason, error_type }`；`Exhausted { attempts, reason, is_rate_limited }`；`Failed { error_type, message }`（[L1291-L1325](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/notification.rs#L1291-L1325)）。
- 官方 TUI 把 `Retrying` 显示为进行中的 retry activity；`Exhausted` 区分 rate limit / credit limit / reauth / 其他失败；`Failed` 区分 `encrypted_content_mismatch`、`disk_full`、`context_length`、`auth/legacy_auth` 等（[pager session_notification.rs L1842-L1937](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/src/app/acp_handler/session_notification.rs#L1842-L1937)）。

**N4. 原生用量有两个不同口径：`_meta.totalTokens` 是上下文占用，`turn_completed.usage` 是本轮计费聚合；`TurnCompleted` 走持久化的 `_x.ai/session/update`。** `[source-code behavior]`
- `TurnCompleted` 注释明确“Rides the persisted `_x.ai/session/update` rail”，并带 `prompt_id` / `stop_reason` / 可选 `usage: PromptUsage`（[notification.rs L1125-L1145](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/notification.rs#L1125-L1145)）。
- `PromptUsage` 的 ACP 口径是 full prompt sum（含 cache reads），有 `usageIsIncomplete` / `costIsPartial`；成本只在完整时可信（[L104-L149](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/extensions/notification.rs#L104-L149)）。
- 社区实现对此有明确注释：`session/prompt` 的 `result.usage` 是 billing aggregate，**不能**当上下文占用；occupancy 在流式 `params._meta.totalTokens`（Grok App [acp_client.rs L1643-L1646](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L1643-L1646)、[L4369-L4374](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L4369-L4374)）。

**N5. MCP 有原生热更新扩展。** `[documented capability]` + `[source-code behavior]`
- `session/new` 接受 `mcpServers`；Grok 官方文档把 MCP 列为 ACP 集成内容之一（[15-agent-mode.md](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-pager/docs/user-guide/15-agent-mode.md)）。
- 源码存在 `x.ai/mcp_initialized`、`x.ai/mcp/server_status`、`x.ai/mcp/tools_changed`、`x.ai/mcp/auth_trigger` 等扩展；`update_mcp_configs` 支持热更新（[mcp.rs L20-L161、L1132、L1151](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/mcp.rs#L20-L161)）。第三方实现进一步使用 `_x.ai/session/update_mcp_servers` 做会话级 MCP 热更新（Grok App [acp_client.rs L2996-L3008](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L2996-L3008)）。

**N6. 取消有明确的 stop/rewind/teardown 语义，晚到事件需要抑制。** `[source-code behavior]`
- `cancel.rs` 区分用户 Stop、rewind、send-now、teardown；`stop` 会 arm post-cancel notification drain suppression，rewind 和非 stop cancel 会清除；cancelled turn 仍要发 turn-end terminal；tool 调用会被取消并产生 cancelled result（[cancel.rs L1-L16、L250-L500、L730-L790](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-shell/src/session/acp_session_impl/cancel.rs#L1-L16)）。
- ACP 合同要求取消返回 `cancelled` stop reason 或 `-32800`，内部取消也应表现一致（[Request Cancellation](https://agentclientprotocol.com/protocol/v1/cancellation)）。

**N7. “Fast” 在当前证据里是模型 ID，不是独立 ACP 模式；官方静态目录没有列出它。** `[source-code behavior]` + `[documented capability]`
- Grok Build 固定 commit 的 `default_models.json` 只列 `grok-4.6` 和 `grok-4.5`，`api_backend: responses`（[default_models.json](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/crates/codegen/xai-grok-models/default_models.json)）。
- Grok App 的官方 OAuth 探测与 fallback 目录列出 `grok-4.7`、`grok-4.7-build-fast`、`grok-4.6`、`grok-4.5`；Fast 以普通模型 ID 出现，注释称其 2× 价格、不在免费档（[grokCatalog.ts L115-L150](https://github.com/RongleCat/grok-app/blob/v0.2.51/src/lib/grokCatalog.ts#L115-L150)、[models_catalog.rs L138-L145](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/models_catalog.rs#L138-L145)）；README 也写“Grok 4.7 Fast is also selectable”（[README](https://github.com/RongleCat/grok-app/blob/v0.2.51/README.md)）。
- Paseo #7642 同样把 `grok-4.7-build-fast` 称为 Grok 4.7 (Fast)，说明它是 live catalog 的模型行，不是 `session_mode`。`[release or deployment evidence]`
- 结论：**Fast 不是一种“模式”，不能通过 `session/set_mode` 切换；它应按 `session/set_model` 或启动时的模型选择处理。** 官方 pinned 源没有列出该 ID，因此只能记为“第三方已落地、官方静态源未证实”的模型能力。

**N8. Grok Build 不接受外部贡献，适配必须发生在宿主侧。** `[documented capability]`
- README 明确“External contributions are not accepted.”（[README](https://github.com/xai-org/grok-build/blob/2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8/README.md)）。因此 Paseo/Zed/Grok-UI/Grok App 的做法只能是“宿主侧 ACP 适配”，不能指望 Grok 为宿主改协议。

---

### 3.1 Grok-UI：原生 CLI + ACP 控制台，权限/取消/计划较强，模型与重试较弱

**G1. 它保留原生 CLI，不重写 agent。** `[source-code behavior]`
- `GrokController` 监督一个 `grok agent --no-leader stdio` 子进程，使用官方 TypeScript ACP SDK（[architecture.md L15-L38](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/docs/architecture.md#L15-L38)）。
- README：Create, resume, prompt, approve, cancel Grok sessions through ACP；permission choices rendered exactly as Grok provides—never guessed or auto-approved（[README L48-L53](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/README.md#L48-L53)）。

**G2. 权限请求按 Grok 给出的 option 原样呈现，不合成选项。** `[source-code behavior]`
- `requestPermission` 把 `params.options` 映射为只读列表，保存 pending promise；浏览器只能从中选择（[grok-controller.ts L778-L807](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L778-L807)）。
- 取消时把所有该 session 的 pending permission 以 `{ outcome: "cancelled" }` 解决，避免挂死（[L438-L442](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L438-L442)）。

**G3. 会话与断线恢复有明确实现。** `[source-code behavior]`
- 支持 `session/new`、`session/load`、`session/prompt`、`session/cancel`、`session/update`、`session/request_permission`（[architecture.md L17-L30](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/docs/architecture.md#L17-L30)）。
- ACP 子进程退出后，以 `1s * 2^(n-1)` 退避，上限 30s，重连并 reload 被中断的 session（[grok-controller.ts L649-L659](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L649-L659)）；测试 `reconnects after the ACP child exits and reloads the interrupted session`（[grok-controller.test.ts L251+](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.test.ts#L251)）。`[test evidence]`
- managed sessions survive dashboard restarts（[README L59-L64](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/README.md#L59-L64)）。

**G4. 计划批准按 Grok 的 vendor request 处理。** `[source-code behavior]`
- 注册 `x.ai/exit_plan_mode` 与 `_x.ai/exit_plan_mode` 两个 spelling，投影为 plan review，并等待用户 approve/abandon/reject（[grok-controller.ts L542-L545、L745-L775](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L542-L545)）。
- Stop 后晚到的 plan notification 不会重开 stopping lane；晚到的 plan-exit request 被 abandoned（[architecture.md L31-L34](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/docs/architecture.md#L31-L34)）。

**G5. 模式通过 `session/set_mode` 保留。** `[source-code behavior]`
- `setSessionMode` 调 `acp.methods.agent.session.setMode`，并按 modeId 推断 `always-approve / auto / ask / plan`（[grok-controller.ts L389-L415](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L389-L415)）。
- `current_mode_update` 更新 `currentModeId` 与 `planMode`（[L825-L828](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L825-L828)）。

**G6. 用量与成本分两条：prompt response 的 token、`usage_update` 的 cost。** `[source-code behavior]`
- `completePrompt` 从 `response.usage` 取 input/output/total；缺失时保留已有值并标记 telemetry 可用性（[grok-controller.ts L735-L740](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L735-L740)）。
- `usage_update` 只取 cost amount/currency，不把它当 token 占用（[L837-L841](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L837-L841)）。
- 使用量账本给每个值标 `grok-reported / derived / incomplete / unavailable` 来源（[architecture.md Usage plane](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/docs/architecture.md)）。

**G7. 模型只在创建会话时通过 `_meta.modelId` 应用，未发现 ACP `session/set_model` 调用。** `[source-code behavior]`
- `launchMeta` 把 `modelId`、`reasoningEffort`、`yoloMode`、`autoMode`、`planMode` 放进 `_meta`（[control-options.ts L33-L43](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/control-options.ts#L33-L43)）。
- `createSession` 调 `session/new` 时带该 `_meta`；session 里只保存 `input.model`，没有后续 `setModel`（[grok-controller.ts L261-L283](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L261-L283)）。
- 模型列表来自独立 CLI 命令 `grok models`，不是 ACP 目录（[grok-catalog.ts L43-L52](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-catalog.ts#L43-L52)）。

**G8. 未覆盖的 Grok 原生扩展（在 pinned 源码中未找到处理器）。** `[source-code behavior]`
- 只注册了 `acp.methods.client.session.update` 与 `x.ai/session_notification`；没有 `_x.ai/session/update` 的 `retry_state`、`turn_completed` usage、compaction 处理器（[grok-controller.ts L539-L551](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L539-L551)）。
- 没有 `_x.ai/models/update` 处理器；模型目录不是通过 live ACP 更新。
- `session/new` / `session/load` 的 `mcpServers` 固定为空数组（[L267-L270、L292-L296](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L267-L270)）；它没有 host-managed MCP，但仍可使用 Grok 自己配置的 MCP。

**G9. 取消的可见状态与晚到事件处理较完整。** `[source-code behavior]`
- Stop 会清空队列、标记 `stopping`、取消 pending permission、发送 `session/cancel`、启动 12s 超时；超时后标记 `timed_out`，不假装成功（[grok-controller.ts L417-L463、L918-L931](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L417-L463)）。
- 取消确认后 state=`cancelled`，queue 不再执行；取消后的 failed tool 显示为 cancelled（[L720-L742、L850-L856](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.ts#L720-L742)）。
- 测试 `surfaces a retryable failure when Grok does not confirm Stop`（[grok-controller.test.ts L220+](https://github.com/joeynyc/Grok-UI/blob/31d4aea120338f4d5cb087eecbb0f54d07dd589b/server/grok-controller.test.ts#L220)）。`[test evidence]`

**对本项目的含义：** Grok-UI 证明“保留 CLI + ACP + 原样权限 + 明确取消”是可行的；它同时证明，如果不接 `_x.ai/session/update` 和 `_x.ai/models/update`，模型实时切换、retry 可见性和 turn usage 会缺失。它的 `_meta.modelId` 启动模型只适合“创建时选择”，不等于 live model switch。

---

### 3.2 Grok App：原生 ACP 覆盖最完整，且有诚实的能力矩阵

**A1. 它把 ACP 作为主路径，明确不嵌入 TUI、不用 `grok -p` 当主交互。** `[documented capability]`
- SPIKE 的 alternatives 表：Embed TUI 有终端转义/状态抓取/可访问性成本；`grok -p` per turn 丢失 warm process、反向权限流、语义化实时会话控制和高效 resume；ACP 复用整个 runtime，是主路径；hybrid 只用于已证实的 ACP 暴露缺口（[SPIKE-ACP.md “Alternatives”](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/SPIKE-ACP.md)）。
- README：all chat reasoning, tool execution, permissions run directly through installed `grok` CLI（[README](https://github.com/RongleCat/grok-app/blob/v0.2.51/README.md)）。

**A2. 权限选项与审批策略有明确映射。** `[source-code behavior]` + `[documented capability]`
- SPIKE 记录 `session/request_permission` 的 allow/deny 选项、optionId 映射（`allow_once` / `allow_always` / `reject_once`）以及 host 仍保留 `is_outside_project` 的 session-allow 门（[SPIKE-ACP.md “Tool write + permission note”](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/SPIKE-ACP.md)）。
- P0 矩阵要求默认 Ask、Allow Once、Allow for Session、Deny、不默认全局 YOLO（[P0-能力矩阵.md H03-H07](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/P0-能力矩阵.md)）。`[documented capability]`

**A3. 模式与计划走标准 ACP + vendor request。** `[source-code behavior]`
- `session/set_mode` 调用存在（[acp_client.rs L3110-L3157](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L3110-L3157)）。
- `_x.ai/exit_plan_mode` 请求与回复在 client 中显式处理，支持 approved/cancelled/abandoned 与 feedback（[L3435-L3454](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L3435-L3454)）。

**A4. 模型切换走 `session/set_model`；Fast 是模型 ID。** `[source-code behavior]`
- `session/set_model` 请求存在（[acp_client.rs L3032、L3080-L3082](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L3032)）。
- Fast 模型 `grok-4.7-build-fast` 作为普通 catalog 行，提供 reasoning efforts 和 context windows（[grokCatalog.ts L115-L150](https://github.com/RongleCat/grok-app/blob/v0.2.51/src/lib/grokCatalog.ts#L115-L150)；[models_catalog.rs L138-L207](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/models_catalog.rs#L138-L207)）。
- 没有证据表明 Fast 是独立 ACP mode；它和 `grok-4.7` / `4.6` / `4.5` 走同一模型选择面。

**A5. MCP 与会话级热更新有实现。** `[source-code behavior]` + `[documented capability]`
- `session/new` / `session/load` / `session/fork` 携带 `mcpServers`（SPIKE handshake；[SPIKE-ACP.md](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/SPIKE-ACP.md)）。
- `_x.ai/session/update_mcp_servers` 用于会话级 MCP 热更新（[acp_client.rs L2996-L3008](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L2996-L3008)）。
- SPIKE 能力矩阵：MCP 为“Full core surface plus Grok extension for hot update”（[SPIKE-ACP.md capability matrix](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/SPIKE-ACP.md)）。`[documented capability]`

**A6. 会话 new/load/fork/rewind/interject 都有原生路径，但 in-flight 连续性有边界。** `[source-code behavior]` + `[documented capability]`
- `_x.ai/session/fork`、`x.ai/rewind/points`、`x.ai/rewind/execute`、`x.ai/interject` 均在 client 中（[acp_client.rs L2681、L2918、L3243-L3278、L3327-L3369](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L2681)）。
- SPIKE 能力矩阵：Session new/load/resume/fork 为 Full，with honest fallback；Disconnect/process restart 为“Session recovery complete; in-flight continuity gap”——不声称在精确 token/tool 边界恢复（[SPIKE-ACP.md](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/SPIKE-ACP.md)）。`[documented capability]`

**A7. 用量区分 occupancy 与 billing，且不发明 0。** `[source-code behavior]`
- `usage` / `token_usage` / `turn_completed` 等走 `parse_usage_update`；`tokens_used` 优先作为 occupancy，`totalTokens` 只在没有 occupancy 时使用；无 usage 信号返回 None，不造 0（[acp_client.rs L2062-L2119](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L2062-L2119)）。
- 注释明确 `params._meta.totalTokens` 是上下文占用，`turn_completed.usage.totalTokens` 是本轮所有 modelCalls 的 billing sum，不能当占用（[L4369-L4374](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L4369-L4374)）。
- 测试覆盖 usage 解析与不发明 0（[acp_client.rs L4951+、L5028-L5029](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L4951)）。`[test evidence]`

**A8. retry_state 被完整解析，Host 有熔断上限。** `[source-code behavior]` + `[test evidence]`
- `AcpEvent::RetryState { attempt, max_retries, reason, status }`（[acp_client.rs L84-L90](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L84-L90)）。
- `parse_retry_state` 读取 `attempt` / `max_retries|maxRetries` / `reason` / `type|status`（[L4258-L4282](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L4258-L4282)）。
- Host 熔断上限 `HOST_PROVIDER_MAX_RETRIES = 15`，对齐 CLI 默认；terminal status、terminal quota、hard transport reasons 提前 abort；软 failed/error 等到接近上限（[L238-L248、L5830-L5870](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L238-L248)）。
- 测试覆盖 retry abort 边界（[L6164+](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L6164)）。`[test evidence]`

**A9. 取消与卡流有明确策略。** `[source-code behavior]` + `[documented capability]`
- `session/cancel`、取消 pending、unblock 等待中的 prompt RPC、host circuit-breaker cancel 都有实现（[acp_client.rs L3286-L3300、L3411](https://github.com/RongleCat/grok-app/blob/v0.2.51/src-tauri/src/acp_client.rs#L3286-L3300)）。
- P0 矩阵：`streamStallSeconds` 默认 600s；卡流只提示，**不自动结束**用户任务；工具事件算进度（[P0-能力矩阵.md I06](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/P0-能力矩阵.md)）。`[documented capability]`

**A10. 它公开标注“不支持/部分支持”，而不是声称全保真。** `[documented capability]`
- SPIKE 能力矩阵逐项标 Full / App adapter gap / Protocol complete / current live evidence gap；例如 attachments 当前序列化为 `@absolute/path` 文本，不暴露原生 ACP image block；subagent presentation 部分 best-effort；disconnect 的 in-flight continuity 有 gap（[SPIKE-ACP.md](https://github.com/RongleCat/grok-app/blob/v0.2.51/docs/SPIKE-ACP.md)）。
- 这类矩阵本身就是“不支持能力怎么显示”的最佳实践：先分类，再在 UI 里明确降级/缺口。

**对本项目的含义：** Grok App 证明“原生 ACP 能保留大部分 Grok 能力”，但它是一个 Grok 专用桌面应用，不能直接当作 Paseo 内核设计。最值得迁移的是它的**事件分层**：标准 ACP、vendor notification、vendor request、usage 口径、retry 熔断、取消补偿、能力矩阵。

---

### 3.3 Zed：成熟通用 ACP 宿主，标准能力可用，Grok 厂商扩展缺口直接暴露

**Z1. 它用 `grok agent stdio` 作为外部 agent，保留 CLI 进程。** `[source-code behavior]` / `[release or deployment evidence]`
- registry 和 Zed issue #64429 都以外部 Grok 命令配合 `agent stdio` 参数接入。
- Zed 的 `agent_server_store.rs` 负责 registry npx/native 启动；当前仍把 npx agent 作为 `node <bin> ...` 启动（[L1409-L1421](https://github.com/zed-industries/zed/blob/v1.30.2/crates/project/src/agent_server_store.rs#L1409-L1421)）。

**Z2. 标准 ACP 的 usage/plan/commands/notice/configOptions 都能消费。** `[source-code behavior]`
- session update 处理包含 `AvailableCommands`、`ConfigOptions`、`Usage`、`Notice`、`Compaction`、`Plan`（[session_updates.rs L335-L378](https://github.com/zed-industries/zed/blob/v1.30.2/crates/agent_servers/src/acp/session_updates.rs#L335-L378)）。
- ACP `notice` 被保留为 live notice，支持未知 severity（[notices.rs L1-L20](https://github.com/zed-industries/zed/blob/v1.30.2/crates/acp_thread/src/notices.rs#L1-L20)）。
- 模型选择只从 `configOptions` 的 `category: "model"` 构建（[config_options.rs L50-L83、L137-L177](https://github.com/zed-industries/zed/blob/v1.30.2/crates/acp_thread/src/config_options.rs#L50-L83)）。`[source-code behavior]`

**Z3. Grok 的模型目录格式与 Zed 期望不一致，模型选择器缺失。** `[release or deployment evidence]` + `[source-code behavior]`
- Issue #59197（open）：Grok Build 用自有 `models` 字段 + `_x.ai/models/update` 通知；Zed 只实现标准 `configOptions category:model`；日志出现 `Rejecting message with error, no handler method="_x.ai/models/update"`；Zed 1.6.3 / Grok CLI 0.2.45 下选择器消失。
- 当前 v1.30.2 源码仍只把 `configOptions` 的 model category 转成 v2 选择器；本席未在 Zed 源码中找到 `_x.ai/models/update` handler。`[source-code behavior]`
- 结论：Grok 侧要保留模型选择，不能只发自有 `models`；要么同时发标准 `configOptions`，要么宿主加 vendor handler。

**Z4. 首个 prompt 的 skills 列表存在保留问题，影响所有 ACP agent，不只 Grok。** `[release or deployment evidence]`
- Issue #61496（open）：`/review` 在首个 prompt 报“not a recognized command”，后续 prompt 正常；评论中的 workaround 是发一条普通消息 → 等回复 → reload workspace → 再输入 `/`；评论确认 Devin via ACP 同样受影响。
- 这说明 `available_commands_update` 在 session 注册前到达时可能丢失；Zed 的 PR #59281 曾提出“提前注册 session + 缓存 early notifications”，但 `merged=false`，不能当作已修复。`[release or deployment evidence]`

**Z5. Plan exit 历史上会卡住；关闭原因是 inactivity，不是确认修复。** `[release or deployment evidence]`
- Issue #58486：Grok 在 plan 完成后卡在 “Plan: Exit”；2026-10-02 由 bot 以 inactivity 关闭，最后一条是“如果仍复现请带版本 reopen”。`[release or deployment evidence]`
- 本席未在 Zed v1.30.2 中验证 `_x.ai/exit_plan_mode` 是否已有专用处理；不能把 closed 当作 fixed。

**Z6. npm 包的 native binary 被 `node` 启动，直接崩溃；当前源码仍保留该启动方式。** `[source-code behavior]` + `[release or deployment evidence]`
- Issue #64429：`@xai-official/grok` 的 postinstall 把 `bin/grok` 从 Node launcher 换成原生 Mach-O；Zed 用 `node .../bin/grok agent stdio`，Node 解析二进制报 `SyntaxError`；直接 execve 正常。
- 当前 `RegistryNpxAgent` 仍构造 `{ path: node_binary, args: [executable, ...] }`（[agent_server_store.rs L1409-L1421](https://github.com/zed-industries/zed/blob/v1.30.2/crates/project/src/agent_server_store.rs#L1409-L1421)）。
- 关联修复 PR #64545 closed、`merged=false`；不能当作已修复。`[release or deployment evidence]`

**Z7. “记住权限”不是 Zed 的通用能力；Grok 按精确命令记住。** `[release or deployment evidence]`
- Issue #58344（open）评论：设置 `remember_tool_approvals = true` 后，“Yes, and don't ask again” 生效；Grok 把批准记录为**精确命令（含参数）**，不是 `sed*` 这种前缀；因此下一条不同参数仍会再问。评论结论“不是 bug，也不由 Zed 控制”。`[release or deployment evidence]`
- 对宿主的教训：不要向用户承诺“本会话记住这类命令”，除非宿主自己做规则合并；Grok 的 remember 粒度是它自己的 permission store。

**Z8. 不支持的厂商扩展在 Zed 里表现为“无处理器/被忽略”，而不是显式能力提示。** `[release or deployment evidence]`
- #59197 的日志显示 `_x.ai/models/update` 被拒；#61496 的 `/review` 失败是命令列表未保留；#58486 是 plan exit 等待。用户看到的是“功能消失/卡住”，不是“此宿主不支持该 Grok 扩展”。
- 与之对照，Grok App 的能力矩阵会显式写“App adapter gap / current live evidence gap”；这是更好的“不支持能力怎么显示”。

**对本项目的含义：** Zed 是“通用 ACP 宿主”的上限示例：标准能力可用，但 Grok 自有模型目录、plan request、skills 早期通知、native binary 启动都需要专门处理。通用 ACP 不是“自动兼容 Grok 全部原生能力”。

---

### 3.4 Paseo 本项目对照：`runAcpProvider`/transformer 是薄缝，不是完整事件桥

> 本节是项目对照，不计入“独立社区案例”。

**P1. Paseo 内置 Grok 目录项就是 `grok agent stdio`，当前走通用 ACP client。** `[source-code behavior]`
- 目录项 `id: "grok"`，`command: ["grok","agent","stdio"]`，catalog metadata `version: "0.2.11"`（[acp-provider-catalog.ts L236-L244](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/app/src/data/acp-provider-catalog.ts#L236-L244)）。
- `GenericACPAgentClient extends ACPAgentClient`，使用 `DEFAULT_ACP_CAPABILITIES`，没有 Grok 专用子类（[generic-acp-agent.ts](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/generic-acp-agent.ts)）。

**P2. 标准 ACP 能力覆盖得比较全：session、prompt、permission、set_mode、set_model、usage_update、plan、commands。** `[source-code behavior]`
- `translateSessionUpdate` 处理 agent/thought chunk、tool_call、plan、current_mode_update、config_option_update、session_info_update、usage_update、available_commands_update（[acp-agent.ts L3690-L3756](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts#L3690-L3756)）。
- `setMode`、`setModel` 有 ACP RPC 路径；模型选择同时支持 `models.availableModels` 和 `configOptions` 的 model category（[L2479-L2500、L2619-L2725、L850-L895](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts#L2479-L2500)）。
- `handleUsageUpdate` 处理标准 `usage_update` 的 `size/used`；`handlePromptResponse` 取 `response.usage`，非 cancelled stop reason 一律按 `turn_completed` 结束（[L3942-L3988](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts#L3942-L3988)）。

**P3. 厂商扩展入口很薄：`extNotification` 只做 extension commands 解析。** `[source-code behavior]`
- `extNotification(method, params)` 只调用 `extensionCommandsParser`，没有通用的 vendor notification → session update 映射（[acp-agent.ts L3298-L3316](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts#L3298-L3316)）。
- 在 pinned 源码中搜索不到 `_x.ai/` 处理器；仅文档/目录提到 `x.ai/build/overview`。因此当前主线的通用 ACP client 不会解析 Grok 的 `_x.ai/session/update` / `_x.ai/models/update`。`[source-code behavior]`

**P4. `_x.ai/models/update` 被忽略，导致 live 模型目录/4.7/Fast 过期。** `[release or deployment evidence]`
- #7191：`session/new` 仍发 baked 4.6/4.5，live catalog 稍后通过 `_x.ai/models/update` 到达；Paseo 记录后丢弃，`applyConfiguredOverrides` 认为 4.7 无效，运行时停在 4.6。
- #7192（open）提议刷新 `availableModels` 并在配置模型与当前模型不同时重试 `setModel`；#7642 记录 OIDC token 过期时 4.7/Fast 从选择器消失。
- 结论：这不是“模型不存在”，而是“宿主没有消费 Grok 的 live catalog 通知”。

**P5. `_x.ai/session/update` 的 turn usage 被丢弃，`lastUsage` 为空。** `[release or deployment evidence]`
- #9350（open）：Grok CLI 的 session 文件每轮有 `_x.ai/session/update` 的 `turn_completed` usage，但 Paseo 的 agent snapshot 没有 `lastUsage`；正文明确把原因指向该通知未被处理。
- 标准 `usage_update` 只覆盖上下文窗口 `size/used`，不覆盖 turn billing aggregate；因此不能靠现有 `handleUsageUpdate` 补上。

**P6. `_x.ai/ask_user_question` 与 `_x.ai/exit_plan_mode` 是 vendor request，通用 client 没有 `extMethod`，需要核心改动。** `[release or deployment evidence]`
- #3490（open）：`_x.ai/ask_user_question` 返回 `-32601`；#3491（closed unmerged）提议实现 `extMethod` 并投影到 question UI；#7015（open）继续做 Grok/Cursor question bridge。
- #3624（closed）：`_x.ai/exit_plan_mode` 未处理，session 卡在 plan mode；#11203（closed unmerged）提议接到 permission 流；#11213（open）仍记录该缺口。
- 这说明：**vendor request 不是 `AcpTransformer.notification` 能覆盖的**；Paseo 的插件缝没有 request hook。

**P7. 后台唤醒、idle 状态、子 agent、认证、Stop 连续性仍有 open 缺口。** `[release or deployment evidence]`
- #9886（open）/#8294（open）：Grok 后台任务唤醒后 agent 仍显示 idle，或 timeline 继续流但 daemon 状态 idle。
- #11201（open）：子 agent 生命周期/历史未暴露，Paseo 丢弃不同 session id 的更新。
- #10584（open）：Grok 1.0.92 首个 `session/new` 可能要求 `authenticate` 后重试。
- #6218（open）/#6217（open）：Stop 后 Grok 继续起下一轮，Paseo 的 turn 锁/下一轮发送冲突。
- 这些是“原生能力接回”必须一并考虑的生命周期问题，不只是 UI 显示。

**P8. `runAcpProvider` / `AcpTransformer` 能做什么、不能做什么。** `[documented capability]` + `[source-code behavior]`
- `AcpTransformer` 提供 `sessionOpen`、`discover`、`configure`、`config`、`command`、`notification`、`toolCall`（[acp.ts L145-L175](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/plugin/src/server/acp.ts#L145-L175)）。
- `notification` 的返回值 `AcpVendorUpdate` 只支持 `commands | config | timeline | notice`（[L139-L143](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/plugin/src/server/acp.ts#L139-L143)）。
- `ProviderConfigState` 含 `models`、`modes`、`thinkingOptions`，所以通知 transformer 可以刷新模型/模式/思考选项（[provider.ts L496-L509](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/plugin/src/server/provider.ts#L496-L509)）。
- `runAcpProvider` 只是注册 ACP command/connector，并把进程、能力映射、session 生命周期、prompt、permission、timeline 转换交给 shim（[acp.ts L185-L215](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/plugin/src/server/acp.ts#L185-L215)）。
- 文档明确“transformers cover narrow vendor differences; do not translate the whole provider event stream”；示例只做 toolCall payload 重写（[plugins.md](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/docs/plugins.md)；[provider-acp-transformer](https://github.com/getpaseo/paseo/tree/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/plugin-examples/provider-acp-transformer)）。
- **结论：** 用插件可以把 `_x.ai/models/update` 映射为 `config.models`，把 retry/compaction/turn 事件映射为 `timeline` 或 `notice`；但 `_x.ai/ask_user_question`、`_x.ai/exit_plan_mode` 是 **request**，没有 `request` transformer，必须走核心 `extMethod` 或新插件 API。

**P9. 账号配额与 turn usage 是两套东西。** `[source-code behavior]`
- 公开 [grok-usage-source 实现](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/plugins/grok-usage-source/server/usage.ts) 使用独立配额 API 提供账户及周期用量；不走 ACP。
- ACP 侧的标准 `usage_update` 是上下文窗口；turn billing aggregate 在 `_x.ai/session/update` 的 `turn_completed.usage`。三者不能混成一个数。

**P10. Paseo 现有的 provider notice 只覆盖“模式/思考下一轮生效”，没有 retry。** `[source-code behavior]`
- `provider-notices.ts` 只有 `MODE_APPLIES_NEXT_TURN_NOTICE` 与 `THINKING_APPLIES_NEXT_TURN_NOTICE`（[provider-notices.ts](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/provider-notices.ts)）。
- 这与 baseline 的历史观察（Grok 重试通知没显示）一致；当前主线没有把 `retry_state` 映射成 notice/timeline。

**对本项目的含义：** Paseo 的 `runAcpProvider` 是“薄适配缝”，适合做：
- `_x.ai/models/update` → `config.models`；
- retry/compaction/background/turn usage → `timeline` / `notice`；
- 工具 payload → `toolCall`；
但 **vendor request（question/plan exit）和核心 turn 生命周期（background wake、stop-continuation、subagent session routing、auth retry）不在薄缝内**，需要核心改动或扩展插件 API。这个判断直接对应 Paseo 的 open PR/issue 分布。

---

### 3.5 横向矩阵

| 能力 | Grok-UI | Grok App | Zed | Paseo（本项目） |
|---|---|---|---|---|
| 保留 `grok agent stdio` 原生进程 | 是（`--no-leader stdio`） | 是 | 是（registry/custom） | 是（catalog command） |
| 权限选项原样呈现 | 是，禁止合成 option | 是，含 Ask/Once/Session/YOLO | 是，标准 permission | 是，标准 permission |
| 模式 `session/set_mode` | 是 | 是 | 是（标准 config/mode） | 是 |
| Plan exit vendor request | 是（`x.ai`/`_x.ai`） | 是（`_x.ai`） | 历史卡住；当前未验证 | 未见；#11203 closed unmerged，#11213 open |
| 会话 new/load/resume | 是 | 是 + fork/rewind/interject | 是（load/resume） | 是 |
| MCP | 未管理 client MCP（`mcpServers: []`） | 是 + `_x.ai/session/update_mcp_servers` | 标准 ACP（未逐项验证） | 标准 ACP，未见 vendor 热更新 |
| 模型选择 | 启动 `_meta.modelId`；无 live set_model | `session/set_model` | 仅标准 `configOptions` model；vendor update 未处理 | 标准 set_model + configOptions；`_x.ai/models/update` 未处理 |
| Fast | 可能由 `grok models` 列出；未验证切换 | 是，`grok-4.7-build-fast` 普通模型 | 未验证 | 仅在 issue/PR 中以 live catalog 模型出现 |
| turn usage | 仅 `response.usage`；vendor turn usage 未处理 | 是，区分 occupancy/billing | 标准 `usage_update`；vendor 未验证 | 标准 usage_update；`_x.ai/session/update` turn usage 丢弃（#9350） |
| provider retry | 未找到 `_x.ai/session/update` retry handler | 是，`retry_state` + host 熔断 | 未找到 vendor retry 映射 | 未找到；baseline 观察未显示 |
| cancel | 强：队列/权限/12s 超时/晚到计划 | 强：session/cancel + 熔断 + 卡流提示 | 标准 ACP | 标准 ACP；Stop 连续性有 open issue |
| 不支持能力显示 | 部分：无 retry/model-live 提示 | 强：能力矩阵 + 明确 gap | 弱：无 handler/忽略，用户看到功能消失 | 部分：有 notice/错误，但无 vendor 能力矩阵 |

> “未见”= 在固定源码中未找到处理器，不等于运行时绝不显示；需在 baseline 1.0.92 上实测。

---

## 4. 对当前方案的影响

> 以下为候选机制与试点检查项，供方案磋商评估；不是最终选型。

### 4.1 可迁移做法

1. **保留 CLI 原生执行，ACP 只做边界。** 四个实现都启动真实 `grok` 子进程；没有一个是重写 agent。Grok App 的 SPIKE alternatives 明确把 ACP 作为主路径，`grok -p` 只适合有界诊断/旁路。
2. **权限不做“猜测式自动批准”。** Grok-UI 只允许用户从 Grok 给出的 option 中选；Grok App 保留 Ask/Once/Session/YOLO 与 `is_outside_project` 门。宿主不应合成 optionId，也不应把“允许一次”扩大成“始终允许”。
3. **Plan 是 request，不是 notification。** `_x.ai/exit_plan_mode` 必须在 request 分发层接住，并返回 approved/abandoned/rejected 与反馈；只做 `session/update` 映射会卡住。
4. **模型目录要接 live update。** `session/new` 的 baked models 可能落后；`_x.ai/models/update` 才是 live catalog。Fast 是模型 ID（`grok-4.7-build-fast`），不是模式；应按 `session/set_model` 或启动模型处理。
5. **MCP 要区分“宿主管理”与“Grok 自己配置”。** 如果宿主管理 MCP，`session/new`/`session/load` 要传 `mcpServers`，并处理 `_x.ai/session/update_mcp_servers`；传空数组表示不使用宿主 MCP，不等于 Grok 原生 MCP 失效。
6. **用量分三本账。** 账户配额（billing API/usage source）、turn billing aggregate（`turn_completed.usage`）、上下文占用（`_meta.totalTokens`）不能合并；缺失时标 unknown，不要补 0。
7. **重试要映射 `RetryState` 并分层。** `Retrying` 显示 attempt/max/reason；`Exhausted` 区分 rate limit/quota；`Failed` 区分 auth、encrypted content、context length、disk full 等；terminal 原因不再重试；宿主需要自己的熔断上限，避免 relay 抖动无限重试。
8. **取消要清队列、清 pending permission、处理晚到事件、必要时重启/回收进程。** Grok 可能在 `session/cancel` 后再起一轮；用 promptId 关联，避免把下一轮当成上一轮。
9. **不支持的能力要显式显示。** Grok App 的能力矩阵是正面案例；Zed 的“无 handler/功能消失”是反面案例。至少应输出 notice/timeline 说明“此宿主未接该 Grok 扩展”，而不是静默丢弃。
10. **版本要固定并对照。** 社区实现固定在 0.2.x/1.0.x 的不同点；Paseo catalog 仍写 0.2.11，baseline 是 1.0.92。ACP 扩展 wire 可能漂移，必须用目标 CLI 版本做回归。

### 4.2 转译层放在哪里

| 内容 | 建议层 | 证据/理由 |
|---|---|---|
| 标准 ACP session/prompt/tool/permission/mode/model | 宿主通用 ACP client | 四家实现都这么做；Paseo `acp-agent.ts`、Zed `acp` crate |
| `_x.ai/models/update` | ACP notification → 模型目录/config 更新 | Paseo `AcpTransformer.notification` 可返回 `config.models`；#7192 即此思路 |
| `_x.ai/session/update` retry/compaction/background/turn usage | ACP notification → timeline/notice（或专用 usage 事件） | Paseo `AcpVendorUpdate` 支持 timeline/notice；Grok App 解析 retry_state/usage |
| `_x.ai/ask_user_question` | client request 分发（`extMethod`），投影到 question UI | 是 JSON-RPC request；`AcpTransformer` 无 request hook；Paseo #3491/#7015 |
| `_x.ai/exit_plan_mode` | client request 分发，投影到 plan review/permission | 是 request；Grok-UI/Grok App 均在 request 层处理；Paseo #11203/#11213 |
| `_x.ai/session_notification` 子 agent/后台 | notification → subagent/background 事件；需要 session id 路由 | Paseo #11201/#9886；Grok App 解析 subagent |
| vendor tool payload | `toolCall` transformer | Paseo 官方示例；Grok App 的 tool call 解析 |
| 账户配额 | 独立 usage source（billing API） | Paseo `grok-usage-source`；与 ACP turn usage 分离 |

**关键界限：** Paseo 的 `AcpTransformer.notification` 能覆盖“通知型扩展”，但不能覆盖“请求型扩展”；`AcpVendorUpdate` 也没有 usage 专用类型，turn usage 可能需要 timeline 自定义项或核心事件。这个界限与 Paseo 当前 open PR/issue 的分布完全吻合。

### 4.3 不适用或不能直接照搬

| 外部做法 | 为什么不能直接照搬 |
|---|---|
| Grok-UI 用 `_meta.modelId` 在 `session/new` 设模型 | 只适合创建时选择；没有 live `session/set_model`，不等于 Paseo 的模型切换 |
| Grok-UI 固定 `mcpServers: []` | 它放弃 host-managed MCP；如果 Paseo 要提供 MCP 列表/热更新，不能照搬 |
| Grok-UI 不处理 `_x.ai/session/update` retry | 这会导致 retry 不可见；它的取消强，但 retry 弱 |
| Grok App 的完整 ACP client | 是 Grok 专用桌面应用，代码量/UX/状态模型与 Paseo 不同；应迁移分层，不迁移整体 |
| Zed 的通用 `configOptions` 模型选择 | Grok 的 `models`/`_x.ai/models/update` 不符合该形状；需要宿主加 vendor handler 或 Grok 同时发标准 configOptions |
| Zed 的 `node <bin>` registry 启动 | 对 Grok 的 native binary postinstall 会失败；宿主需要 execve/直接可执行路径 |
| Paseo `runAcpProvider` notification transformer | 只能返回 commands/config/timeline/notice；没有 vendor request hook，不能单独接 question/plan exit |
| 把 closed issue/PR 当作已修复 | Paseo #3491/#11203、Zed #64545 都是 closed 但 `merged=false`；必须看 `merged_at` 和当前源码 |

### 4.4 迁移试点可采用的最小证据

> 均为隔离通道可采集的证据，不是本席已执行的测试。判据是“能回读、能对照”，不是“看起来正常”。

| 试点 | 最小证据 | 通过判据 | 对应案例 |
|---|---|---|---|
| P1 原生进程与权限 | 一次 `session/new` + `session/request_permission` 的请求/响应原文；记录 host 回传的 optionId | host 只回传 Grok 给出的 option；取消时 pending permission 收到 `cancelled`；没有合成选项 | Grok-UI/Grok App |
| P2 模式与计划 | `session/set_mode plan/agent`；`_x.ai/exit_plan_mode` request；approve/reject 响应 | approve 后离开 plan mode 并开始执行；reject 带反馈且不执行；无 stuck | Grok-UI/Grok App/Paseo #11213 |
| P3 模型与 Fast | `session/new` 初始 `models`；`_x.ai/models/update` live catalog；`session/set_model` 到 4.7/Fast；最终 `currentModelId` | live 模型出现在选择器；切换后 runtime 真的变；Fast 作为模型可选；不支持时显式错误 | Paseo #7191/#7192；Grok App |
| P4 MCP/工具 | `session/new` 的 `mcpServers`；`_x.ai/session/update_mcp_servers`；MCP tool_call 原文 | MCP 列表/状态可见；热更新后新工具可用；工具调用 id/status/结果保留 | Grok App/Grok Build 文档 |
| P5 用量三本账 | `_meta.totalTokens`、`turn_completed.usage`、标准 `usage_update` 三组原文 | 上下文占用、turn billing、账户配额分开显示；缺失标 unknown，不补 0 | Grok App/Paseo #9350 |
| P6 重试分层 | `retry_state` 的 Retrying/Exhausted/Failed 原文；attempt/max/reason/error_type | 可见 attempt/max/原因；terminal 后不再重试；quota/auth/encrypted-content 不被当普通 5xx | Grok App；Grok Build notification.rs |
| P7 取消与晚到事件 | `session/cancel` 后 prompt response、晚到 plan/tool/chunk、下一轮 prompt | 队列清空、permission 取消、晚到内容不渲染、下一轮可发送；必要时进程回收 | Grok-UI/Grok App/Paseo #6218 |
| P8 不支持能力显示 | 人为发未知 `_x.ai/*` 通知/请求 | 用户能看到“此宿主未接该扩展”的 notice/timeline，而不是静默消失 | Grok App 能力矩阵；Zed #59197 反例 |
| P9 版本回归 | 固定 `grok --version` 与每个 wire 样本 | 目标 CLI 版本下所有上述证据可重复；版本升高后差异有记录 | 所有案例的版本漂移 |

### 4.5 短附注：通用 Responses 代理（非主案例）

LiteLLM 的 Responses→Chat Completions 桥会“approximate or drop” Responses-only 字段；源码对不可翻译字段显式 400（[main.py L688-L718](https://github.com/BerriAI/litellm/blob/v1.111.1/litellm/responses/main.py#L688-L718)），文档也承认桥接会近似/丢弃（[native passthrough 文档](https://docs.litellm.ai/docs/response_api_native_passthrough)）。vLLM 默认静默忽略 `store`，与 OpenAI 默认相反（[serving.py L162-L167、L355-L362](https://github.com/vllm-project/vllm/blob/v0.34.0/vllm/entrypoints/openai/responses/serving.py#L162-L167)）。

这些例子只说明兼容层可能丢掉客户端真正使用的字段，例如结构化工具结果或加密推理内容。已读的 Grok 1.0.45 源码按完整输入重放，未发送 `store`、`previous_response_id`；要根据 1.0.92 实际请求确定哪些字段是必要的。代理层不会替代 Paseo 对权限、计划、会话、MCP、重试和取消的接入。

---

## 5. 矛盾和仍不确定的内容

### 5.1 已见矛盾/张力

1. **官方静态模型目录 vs live catalog。** Grok Build 固定 commit 的 `default_models.json` 只列 `grok-4.6`/`grok-4.5`；Grok App 的 OAuth 探测和 Paseo #7642 却列出 `grok-4.7`/`grok-4.7-build-fast`，并说明 live catalog 通过 `_x.ai/models/update` 后到。静态 JSON 不是完整目录，不能用来判断“Fast 不存在”。
2. **“Fast”是模型还是模式。** 第三方 README 写“Fast is also selectable”，容易被读成一种模式；源码显示它是模型 ID `grok-4.7-build-fast`，与 `grok-4.7`/`4.6`/`4.5` 同一模型选择面，不是 `session/set_mode` 的 mode。官方 pinned 源没有列出该 ID，所以只能记为“第三方已落地、官方静态源未证实”。
3. **Grok-UI README 的“native session control” vs 源代码覆盖。** README 说 create/resume/prompt/approve/cancel via ACP；源码确实如此，但没有 `session/set_model`、没有 `_x.ai/session/update` retry/usage、`mcpServers: []`。这是“文档宣称的能力”与“源码实际覆盖”的差异，不能把 README 概括成“全部原生能力已接回”。
4. **Zed #58486 closed vs fixed。** 关闭原因是 inactivity，不是确认修复；不能把 closed 当作 fixed。
5. **Paseo closed PR vs landed。** #3491、#11203 都是 closed 且 `merged=false`；当前 main 仍没有 `_x.ai` 处理器。closed 只表示讨论结束，不表示代码进入主线。
6. **版本漂移。** 官方源码 commit 是 2026-09-29；baseline 安装的是 `grok 1.0.92`（2026-11-29）；社区实现分别固定在 0.2.106/1.0.4/0.2.51/1.30.2。wire 细节可能已经变化；本笔记不能用旧版本的源码证明 baseline 的运行时行为。

### 5.2 仍不确定（本席未验证）

- **Grok Build 1.0.92 的实际 ACP wire。** 本席只读固定 commit 源码和社区文档，未运行 `grok agent stdio`；`_x.ai/session/update`、`_x.ai/models/update`、`_x.ai/ask_user_question`、`_x.ai/exit_plan_mode` 在 1.0.92 的字段是否与 pinned 源一致，未知。
- **Paseo 当前客户端是否已能显示 `notice` / `session_info_update._meta`。** 本席未检查运行态；Paseo 的插件类型支持 notice，但 UI 是否声明/渲染需实测。
- **Paseo 插件能否只靠 `notification` transformer 完成 retry/turn usage 显示。** `AcpVendorUpdate` 只有 commands/config/timeline/notice；turn usage 可能需要自定义 timeline item 或核心事件，具体可用性未验证。
- **Paseo 是否计划给 `AcpTransformer` 增加 request hook。** 当前 `AcpTransformer` 没有 `request`；#3491/#7015/#11203 都是核心改动或 open PR。未来 API 未定。
- **Grok-UI 的模型切换是否能在创建后改变 runtime。** 源码只把 `modelId` 放进 `session/new` meta；没有 `session/set_model`。是否通过重启/新 session 切换，未验证。
- **Zed v1.30.2 是否仍拒绝 `_x.ai/models/update`。** #59197 仍 open，源码只支持标准 `configOptions`；本席未运行 Zed 复核。
- **Zed native binary 启动是否已修复。** #64429 closed，PR #64545 `merged=false`；当前源码仍 `node <bin>`。是否另有修复，未验证。
- **Grok App 的 Fast 是否对所有账号可用、价格是否真为 2×、是否在免费档外。** 源码注释与 README 是第三方声明，本席未核对账单。
- **账户配额与 turn usage 的权威值。** Paseo usage source 走 billing API；Grok App 区分 occupancy/billing；两者对同一账号是否一致，未验证。
- **没有任何运行时证据。** 本席未运行测试、未启动宿主、未访问需要凭证的接口；所有 `[test evidence]` 都是阅读上游测试文件，不是本机执行结果。

---

## 6. 观察时间与变化风险

- **观察日期：** 2026-11-29（本机日期）。GitHub API 返回的固定点：
  - `xai-org/grok-build` HEAD `2bdd1d6a6369de0e8c68132ea4539e9abd9e14a8`（2026-09-29），无 tag/release；
  - `joeynyc/Grok-UI` HEAD `31d4aea120338f4d5cb087eecbb0f54d07dd589b`（2026-11-22），release `v0.14.0`（2026-10-12）；
  - `RongleCat/grok-app` `v0.2.51`（2026-11-14）；
  - `zed-industries/zed` `v1.30.2`（2026-11-25）；
  - `getpaseo/paseo` HEAD `8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16`（2026-11-29），release `v0.18.1`（2026-11-27）。
- **会变化的内容：**
  - Grok Build 无公开 tag，源码定期从 monorepo 同步；`SOURCE_REV` 可能更新，wire 可能随 CLI 版本变化。
  - 社区实现和 Paseo 的 open PR/issue 会前进；本笔记的“缺口”可能被后续 PR 关闭。
  - Zed/Paseo 的 provider 目录、模型选择、通知处理随版本变化；必须用目标 CLI 版本复测。
- **复读建议：** 先读本文固定 commit/tag 的源码；issue/PR 状态以 GitHub 当前状态为准；不要用 closed 代替 merged，不要用静态模型 JSON 代替 live catalog。

---

## 附录 A：八类证据分账

| 证据类别 | 本席是否采集 | 本笔记中的内容 | 不能证明 |
|---|---|---|---|
| `documented capability` | 是 | Grok Build ACP 覆盖范围、MCP、模式；Grok-UI/Grok App README 与能力矩阵；Paseo 插件文档；ACP 取消合同 | 不能证明本机 1.0.92 或 Paseo 运行时具备同样能力 |
| `source-code behavior` | 是 | Grok Build 的 RetryState/TurnCompleted/MCP/cancel；Grok-UI 权限/取消/plan/set_mode；Grok App 的 retry/usage/set_model/MCP/fork/rewind；Zed configOptions/native binary；Paseo generic ACP/transformer | 不能证明这些代码在目标版本运行；源码存在不等于 UI 已接 |
| `installed or configured state` | 否 | 未采集。baseline 的 `grok 1.0.92` 是上一席记录，本席未复验 | 不能当作本席观察或本机当前状态 |
| `currently running state` | 否 | 未启动/未检查任何 Grok/Paseo/Zed/Grok-UI/Grok App 进程 | 不能证明任何宿主当前如何运行 |
| `remote state` | 是 | GitHub API 的 HEAD/tag/release、issue/PR 状态与日期；公开源码可读性 | 不能证明 tag/HEAD 内容等于用户实际安装的二进制 |
| `test evidence` | 是（仅阅读） | Grok-UI controller 测试；Grok App acp_client retry/usage 测试；Zed 源码测试；Paseo 现有 ACP 测试 | 本席未执行这些测试；上游测试通过不等于本链通过 |
| `business acceptance` | 否 | 无用户验收、无产品验收 | 不能证明任何方案满足本迭代业务目标 |
| `release or deployment evidence` | 是 | Grok-UI v0.14.0、Grok App v0.2.51、Zed v1.30.2、Paseo v0.18.1；Zed/Paseo issue/PR 的 open/closed/merged 状态 | 不能证明本链的部署状态；closed 不等于 fixed/merged |

---

## 附录 B：本席未触碰的边界

- 未读取任何密钥、token、cookie、环境变量中的凭据；未访问需凭证或计费的 API。
- 未运行 Grok、Paseo、Zed、Grok-UI、Grok App 或宿主测试。
