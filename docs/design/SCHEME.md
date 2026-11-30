# MAACS-0009 迭代方案

> MAACS-0009 修订 7 的公开快照。单项决定已确认，整份方案仍待审阅。

## 已确认决定

### 🎯1 模型侧使用 Responses API

**问题**：🧩 Q1 - Grok Build 的模型请求采用什么格式？

**推荐**：把 Responses API 作为 Grok Build 模型侧的目标格式。

**决定**：Grok Build 模型侧使用 Responses API，在目标 Responses 兼容端点上核对实际支持。Paseo 接入 Grok Build 原生功能是本迭代的主目标；只在具体能力依赖模型或服务端工具时核对该链路。

**理由**：用户已明确选定 Responses API，并随后明确要求调研聚焦原生功能接入。协议是否可用与 Paseo 是否映射原生能力分别验证。

**依据**：
- [grok-build-responses-baseline.md](research/grok-build-responses-baseline.md)
- [grok-1.0.92-acp-probe.md](research/grok-1.0.92-acp-probe.md)

**状态**：有效

### 🎯2 验证后接入 Grok 未声明的原生功能

**问题**：🧩 Q2 - Grok 没有主动列出、但实测可用的原生功能，Paseo 要不要接？

**推荐**：验证后接入：按实际 Grok 版本验证完整用户操作，通过后再显示入口。

**决定**：Paseo 可以接入 Grok 未主动列出、但在目标版本实测可用的原生功能。以 Plan 为例，只有切换、批准、退回和取消组成的完整流程通过后才显示入口。已有控制由 Grok 自身执行；升级 Grok 后复测相关能力。

**理由**：用户明确选 A。实测 1.0.92 创建会话时未声明 Plan，但切换成功并返回模式更新；模式切换成功尚不能证明审批闭环。按完整用户动作验收能保留原生能力，并防止显示不可用入口。

**依据**：
- [grok-1.0.92-acp-probe.md](research/grok-1.0.92-acp-probe.md)
- [grok-responses-community-practices.md](research/grok-responses-community-practices.md)

**状态**：有效

### 🎯3 Grok 专属能力放入独立插件

**问题**：🧩 Q3 - Grok 专属能力主要放在独立插件，还是直接接进 Paseo 核心？

**推荐**：用独立 Grok 插件复用 Paseo 现有能力，遇到确实缺失的接入点时再补小范围通用接口。

**决定**：采用独立 Grok 插件，保留官方 Grok Build CLI 作为执行器；Grok 专属协议转换集中在插件。继续使用 Paseo 现有会话、权限与取消机制。对现有插件接口无法表达的已验证能力，只在必要时补 Paseo 的最小通用接口。Grok 未声明的能力继续按 🎯2 完整验收后提供入口。

**理由**：用户明确选 A。现有 ACP 插件接口能适配通知；计划审批需要双向请求和用户回应。把 Grok 的专属规则留在插件，减少升级 Paseo 时要合并的厂商差异，也不另造一套权限或会话逻辑。

**依据**：
- [Paseo ACP 插件 API](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/plugin/src/server/acp.ts)
- [grok-responses-community-practices.md](research/grok-responses-community-practices.md)
- [grok-1.0.92-acp-probe.md](research/grok-1.0.92-acp-probe.md)

**状态**：有效

### 🎯4 先验收会话运行状态与用量

**问题**：🧩 Q4 - 第一批先验收会话运行状态与用量，还是先验收 Plan 和原生追问？

**推荐**：先把重试、最终失败、取消和回合用量接通，再验收 Plan 和原生追问。

**决定**：第一批先验收 Grok 的重试次数与原因、最终失败、取消和回合用量，让用户能分清还在等、正在重试、已经失败和已取消。回合用量与上下文占用、账户配额分开；缺失数据不得显示为零。随后按 🎯2 验收 Plan 与原生追问的完整交互。这是验收顺序，两组能力都在本迭代范围内。

**理由**：用户明确选 A。先处理此前长时间只显示运行中的问题，也为随后定位计划审批与追问故障建立可观察的证据。显示上游重试不意味着修复上游故障。

**依据**：
- [grok-build-responses-baseline.md](research/grok-build-responses-baseline.md)
- [grok-responses-community-practices.md](research/grok-responses-community-practices.md)

**状态**：有效

### 🎯5 新插件并行试用，保留现有 Grok 入口

**问题**：🧩 Q5 - 新 Grok 插件通过验收后，以并行方式试用，还是直接成为新会话的默认接入？

**推荐**：并行试用，手动为新会话选择插件；保留现有入口和自动委派。

**决定**：新插件验收通过后，以独立试用入口供用户手动创建新的 Grok 会话。现有会话、默认选择、自动委派都继续走原来的接入，不自动迁移或切换。验收时并排核对两条入口，确认试用会话可对话、恢复和取消，且可以停用试用入口而不影响原有接入。试用期间保留两条入口，何时切默认另行决定。

**理由**：用户明确选 A。隔离试用可验证新接入的真实体验和回退路径，并保护原会话恢复和日常委派。

**依据**：
- [grok-build-responses-baseline.md](research/grok-build-responses-baseline.md)
- [grok-1.0.92-acp-probe.md](research/grok-1.0.92-acp-probe.md)

**状态**：有效

### 🎯6 独立开源仓库 paseo-grok-build-cli，以一个 npm 包分发

**问题**：🧩 Q6 - Grok 原生接入如何对外开源、安装和更新？

**推荐**：参考 paseo-agy-acp 独立维护和发布，Grok 首版只分发一个由 Paseo 管理的 npm 插件包。

**决定**：Grok 插件在独立开源仓库 paseo-grok-build-cli 开发和维护。首版只发布一个 npm 插件包，通过官方 Paseo 的 npm 插件来源安装和更新，不要求额外全局安装一套适配器。官方 Grok Build CLI 由使用者在目标主机单独安装；包里只交付插件及必要的自有适配代码，不包含 Grok 官方二进制、账号凭证、私有网关配置或本机路径依赖。发布前在干净的官方 Paseo 环境用实际打包产物验证安装、升级及回退；最低兼容版本以实测及必要公共接口可用为准。保留 🎯5 的并行试用规则。

**理由**：用户明确认可单包方式，并指定独立开发仓库名称。Paseo 已支持直接以 npm 来源装插件，并从同一来源取得升级；减少全局适配器与插件分别更新导致的版本不一致。新增的通用接口若为某项能力所需，不能把仅在 MAACS 实现的结果冒充官方 Paseo 支持。

**依据**：
- https://paseo.sh/docs/plugins/publishing.md
- https://paseo.sh/docs/plugins/reference.md#plugin-sources
- https://github.com/tiezbro/paseo-agy-acp/blob/main/docs/operations/plugin-releases.md
- [Paseo 插件命令测试](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/cli/src/commands/plugin/index.test.ts)

**状态**：有效
