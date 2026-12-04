# paseo-grok-build

[![License](https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square)](./LICENSE)
[![Version](https://img.shields.io/github/v/release/tiezbro/paseo-grok-build?label=version&style=flat-square)](https://github.com/tiezbro/paseo-grok-build/releases/latest)
[![npm](https://img.shields.io/npm/v/paseo-grok-build?style=flat-square)](https://www.npmjs.com/package/paseo-grok-build)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen?style=flat-square)](./package.json)
[![Paseo](https://img.shields.io/badge/Paseo-%3E%3D0.18.1-2ea44f?style=flat-square)](./paseo-plugin.json)
[![ACP](https://img.shields.io/badge/ACP-grok%20agent%20stdio-8A2BE2?style=flat-square)](https://docs.x.ai/build/overview)

[English](./README.md) | [中文](./README.zh-CN.md) | [Changelog](./CHANGELOG.md)

`paseo-grok-build` 是面向官方 [Grok Build CLI](https://docs.x.ai/build/overview) 的独立 Paseo Provider 插件，在不改动 Paseo 本体的前提下，把 Grok Build 原生的 `_x.ai/*` ACP 扩展能力完整接入 Paseo。Paseo 内置的 **Grok** 预设只通过通用 ACP 连接 `grok agent stdio`，而 `paseo-grok-build` 专门补齐了计划审阅、原生交互提问、MCP elicitation、原生回退与 `/grok-fork`、按模型思考深度、`/context` 与累计美元费用、重试进度、Shell 工具详情、CLI 更新管理及可选的按会话 **Fast** 加速开关。[最新稳定版（`0.2.1`）](https://github.com/tiezbro/paseo-grok-build/releases/tag/v0.2.1)声明最低支持 Paseo **≥ 0.18.1**，`0.2.0` 的运行时集成验收基线为 Paseo **0.18.1** 与官方 Grok Build **1.0.100**。

<!-- readme:positioning -->
<a name="产品定位"></a>

## 定位与职责

在 Paseo 中选择 **Grok Build**（`grok-build`）即可通过 `paseo-grok-build` 启动 `grok agent stdio`。它与 Paseo 内置的 **Grok** 目录预设（`grok`）互不冲突，仅对新建会话生效。

官方 Grok Build CLI 仍然是执行器，负责账号认证、模型配置、API 端点、工具执行、重试和原生会话历史。`paseo-grok-build` 位于 Paseo 与 `grok agent stdio` 之间，把 Grok 官方的 `_x.ai/*` 扩展协议与 CLI 专属数据结构桥接到 Paseo 原生界面。本项目由社区维护，不内置也不分发 Grok 二进制文件。

![Paseo 中 Grok Build 输入栏界面：展示模型、思考深度、Agent 模式、已开启的 Fast 闪电开关与上下文窗口浮窗](./docs/images/paseo-grok-build-composer.png)

<!-- readme:value -->
## 为什么用 paseo-grok-build

Paseo `0.18.1` 的 ACP 目录里虽然自带了 **Grok** 预设（`id: "grok"`，`command: ["grok", "agent", "stdio"]`），但它只是走 Paseo 的通用 ACP 客户端，并没有针对 Grok Build 的专属适配层。由于官方 Grok Build 的大量核心编程 Agent 能力是通过 Grok 专属的 `_x.ai/*` ACP 扩展、定制化的工具/错误格式以及按模型思考选项暴露出来的，直接走通用 ACP 会缺失或降级这些官方能力。

`paseo-grok-build` 正是为补齐这些官方能力而单独开发的插件，同时完全保留本机官方 `grok` 二进制和你已有的 CLI 配置。

日常使用中的核心亮点：

- 原生桥接 Grok 官方 `_x.ai/*` 交互流：**计划审阅**（批准 / 带反馈拒绝 / 放弃）、**原生提问卡片**、**MCP 表单与 URL elicitation**，以及带冲突预检的**原生回退**（会话 / 文件 / 全部）和 **`/grok-fork`** 分叉。
- 开启**按模型思考深度探测**（`perModelThinkingOptions`），保持已确认的 **Agent / Plan / Ask** 模式，并透出 Grok 返回的真实参数拒绝原因，而不再只显示笼统的 `Invalid params`。
- 读取原生 `_x.ai/session/info` 与 `_x.ai/session/update`，展示**真实上下文窗口**、**累计美元费用**、独立轮次的 **`/context`** 明细、实时**重试/限流**时间线以及结构化的 **Shell 退出码与截断详情**。
- 在 Paseo **Provider settings** 中集成 `grok --version` 与 `grok update`，在 ACP 初始化失败前透出脱敏后的真实 `stderr`，并提供可选的按会话 **Fast** 闪电加速开关（见[会话加速](#session-speed)）。

### 能力对比

#### 能力表基线

- **Paseo 内置 Grok：** [Paseo `0.18.1`](https://github.com/getpaseo/paseo/releases/tag/v0.18.1) 内置 ACP 目录预设 `grok`（通过 Paseo 通用 ACP 客户端运行 `grok agent stdio`）。
- **Grok Build（`paseo-grok-build`）：** 同版本 Paseo `0.18.1` + [`paseo-grok-build` `0.2.1`](https://github.com/tiezbro/paseo-grok-build/releases/tag/v0.2.1) + 官方 Grok Build CLI `1.0.100`。

下表基于双方已发布代码、插件契约与关联测试整理，直接对比两者在 Paseo 中对**同一套官方 Grok Build CLI（`grok agent stdio`）能力**的适配差异。

| Grok 官方能力 | Paseo 内置 Grok（通用 ACP） | Grok Build（`paseo-grok-build`） |
| --- | --- | --- |
| Provider 架构与共存 | 内置 ACP 目录预设（`grok`），走通用 ACP 客户端；`packages/server/src/server/agent/providers/` 中无 Grok 专属适配器或 `_x.ai/*` 桥接。 | 独立可选插件（`grok-build`），内置 ACP 启动桥接与 9 个 Grok 专属转换器；与内置 `grok` 并存，无需改动 Paseo 本体。 |
| 按模型思考深度（`reasoning_effort`） | 通用 ACP 未开启 `perModelThinkingOptions`；Grok 只汇报当前选中模型的思考等级，不会按模型分别发现思考菜单。 | 开启 `acpOptions.perModelThinkingOptions: true`，每个模型展示自身原生思考等级（Grok 4.6/4.7 保留原生思考菜单；Composer 2.5 无思考菜单）。 |
| 计划模式与计划审阅（`_x.ai/exit_plan_mode`） | 通用 ACP 不处理 Grok 的 `_x.ai/exit_plan_mode` 扩展请求，仅依赖通用 ACP 模式通知。 | 将 `_x.ai/exit_plan_mode` 桥接为 Paseo 原生计划审阅流（批准 / 带反馈拒绝 / 放弃），提供 **Agent / Plan / Ask** 模式，并在 CLI 未二次广播通知时仍保持已确认模式。 |
| 原生交互式提问（`_x.ai/ask_user_question`） | 通用 ACP 不处理 `_x.ai/ask_user_question` 厂商请求。 | 将 `_x.ai/ask_user_question` 桥接为 Paseo 原生提问卡片（单选、多选、自由文本输入与取消/跳过），按会话隔离。 |
| MCP Elicitation（`_x.ai/mcp/elicit`） | 通用 ACP 未桥接 Grok 的 `_x.ai/mcp/elicit` 与 `_x.ai/mcp/elicit_complete`。 | 完整桥接 **表单**（string / number / integer / boolean / enum / multi-enum 校验）与 **URL** 两种 MCP elicitation 流程到 Paseo 弹窗。 |
| 原生回退与分叉（`_x.ai/rewind/*`、`_x.ai/session/fork`） | 通用 ACP 未接入 Grok 的 `_x.ai/rewind/points`、`_x.ai/rewind/execute` 与 `_x.ai/session/fork`。 | 完整接入原生回退（仅会话、仅文件、全部）及文件冲突预检与显式覆盖确认，并提供 `/grok-fork` 斜杠命令继承原生历史与回退点分叉。 |
| 上下文窗口、美元费用与 `/context`（`_x.ai/session/info`） | 通用 ACP 不查询 `_x.ai/session/info`，也未解码 Grok 原生 USD ticks 费用。 | 查询 `_x.ai/session/info` 并跟踪 `_x.ai/session/update`，展示原生上下文窗口、累计美元费用（Web 界面保留两位小数）、每轮 token/缓存统计、有效 agent 提示及独立轮次的 `/context` 输出。 |
| 重试与限流可见性（`_x.ai/session_notification`） | 通用 ACP 忽略 Grok 厂商重试状态通知。 | 将重试过程映射为实时时间线条目，展示重试次数、原因、限流耗尽或恢复状态，不中断上下文。 |
| Shell 工具输出详情（`Bash` 输出结构） | 通用 ACP 仅展示通用工具卡片，不解析 Grok 的 `Bash` 输出字段。 | 解析 Grok `Bash` 输出为结构化 Shell 详情：命令、输出内容、退出码（含无输出的非零退出）、超时/信号原因及截断后的完整输出文件路径。 |
| 模型与思考参数报错透出 | 模型或思考选项被拒绝时，通用 ACP 会丢弃 `error.data` 字段，仅显示 `"Invalid params"`。 | 保留并完整透出 `error.data` 中 Grok 返回的真实拒绝原因。 |
| 工作区系统规则（`metadata.rules`） | 通用 ACP 不会将 Paseo 的按 Agent `systemPrompt` 映射到 Grok 会话打开时的 `metadata.rules`。 | 新建会话时将 Paseo 的 `systemPrompt` 作为原生 `metadata.rules` 传入（恢复会话不重复发送）。 |
| 按会话加速开关（`Fast` 闪电按钮） | Paseo 通用 ACP 预设不支持。 | 提供可选的按会话 **Fast** 闪电开关（配合 Linux 本地回环 Responses 适配器）；默认关闭，切换模型与恢复会话均保留设置，支持安全回滚。 |
| CLI 版本检查、更新与启动诊断 | 目录预设仅有静态安装链接和启动命令；Provider 设置中无 `grok update` 流程。 | 实现 Paseo `ProviderInstallation` 契约，在 **Provider settings** 中支持 `grok --version`、`grok update --check` 与 `grok update`，并在 ACP 初始化前失败时透出脱敏后的真实 `stderr`。 |
| 共同 CLI / ACP 边界 | 官方 TUI 专属快捷命令（`/btw`、`/copy`、`/import-claude`、`/share`）不是 ACP 输入栏命令；Grok `1.0.97` 不支持 `additionalDirectories`。 | 受同一套官方 CLI / ACP 边界约束——需要使用 TUI 专属命令时，在 Paseo 终端内启动官方 `grok` TUI 即可。 |

依据来源：[Paseo ACP Provider 目录（`grok` 预设）](https://github.com/getpaseo/paseo/blob/v0.18.1/packages/app/src/data/acp-provider-catalog.ts#L236-L244)、[Paseo 通用 ACP 客户端](https://github.com/getpaseo/paseo/blob/v0.18.1/packages/server/src/server/agent/providers/generic-acp-agent.ts)、[Paseo ACP 插件 SDK（`perModelThinkingOptions`）](https://github.com/getpaseo/paseo/blob/v0.18.1/packages/plugin/src/server/acp-internal/connection.ts#L877)、[Paseo Provider 插件文档](https://github.com/getpaseo/paseo/blob/v0.18.1/public-docs/plugins/providers.md)，以及 `paseo-grok-build` `0.2.1` 各模块源码（[`provider.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/provider.ts)、[`acp-launch-bridge.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/acp-launch-bridge.ts)、[`plan-bridge.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/plan-bridge.ts)、[`questions.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/questions.ts)、[`mcp.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/mcp.ts)、[`rewind.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/rewind.ts)、[`usage.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/usage.ts)、[`retry.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/retry.ts)、[`tool-detail.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/tool-detail.ts)、[`config-errors.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/config-errors.ts)、[`session-speed.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/session-speed.ts) 与 [`installation.ts`](https://github.com/tiezbro/paseo-grok-build/blob/v0.2.1/server/installation.ts)）。

<!-- readme:architecture -->
## 架构

```text
Paseo → ACP / NDJSON → paseo-grok-build (launch bridge) → grok agent stdio → xAI / configured upstream
```

当启用可选的 Linux 本地回环 **Fast** 适配器时，Grok CLI 的 Responses 请求会先经本地回环适配器按会话选择优先级，再转发至原上游：

```text
grok agent stdio → local loopback Responses adapter (per-session tier) → configured upstream
```

每次 Paseo 连接通过轻量级启动桥接（`server/acp-launch-bridge.ts`）拉起 `grok agent stdio`，拦截 Grok 的 `_x.ai/*` 厂商请求，并挂载重试、规则、用量/费用、回退、计划审阅、原生提问、MCP elicitation、工具详情、会话加速与配置错误等 ACP 转换器。插件本体和可选回环适配器均不持久化任何凭据。

<!-- readme:requirements -->
## 运行要求

- Node.js **22** 或更高版本，以及启用了插件功能的 Paseo **≥ 0.18.1**。
- 在 Paseo daemon 主机的 `PATH` 中单独安装官方 **Grok Build CLI**（`grok`）。
- 在 daemon 主机上已完成 Grok CLI 的认证与模型端点配置。
- **可选（仅 Fast 适配器与 E2E 回归需要）：** Linux + Python **3.11** 或更高版本（运行浏览器 E2E 还需 Playwright Chromium 或 `GROK_TEST_CHROMIUM`）。

<!-- readme:quickstart -->
## 快速上手

先在 Paseo daemon 上启用插件功能，再使用 Paseo 插件安装器（`paseo plugin install --help`）安装 `paseo-grok-build`。

**从 npm 安装（推荐）：**

```bash
paseo plugin install npm:paseo-grok-build@0.2.1
```

> **旧包名说明：** 之前的 npm 包名 `paseo-grok-build-cli` 仍保留给既有安装使用。从 `0.2.1` 起，新安装请使用 `paseo-grok-build`。Paseo 插件清单 ID（`paseo-grok-build-cli`）与 Provider ID（`grok-build`）均保持不变。

**从 GitHub 安装（daemon 主机可访问 Git 时）：**

```bash
paseo plugin install git:tiezbro/paseo-grok-build
```

**从本地源码目录或解压包安装：**

```bash
paseo plugin install /absolute/path/to/paseo-grok-build
```

按需启用插件后，新建会话并选择 Provider **`Grok Build`**（`grok-build`）即可使用。

开发调试或升级后如需重载插件，先通过 `paseo plugin ls` 查看安装 ID，再在空闲窗口执行重载：

```bash
paseo plugin ls
paseo plugin reload paseo-grok-build-cli
```

注意：在 Grok 轮次运行期间重载插件会中断当前轮次。

<!-- readme:configuration -->
## 配置

### 会话命令、发送策略与模型控制

- **模型与思考深度：** 插件启用了 `perModelThinkingOptions`，各模型按自身支持展示原生思考等级（Grok 4.6 与 4.7 保留原生思考菜单；Composer 2.5 无思考菜单）。
- **会话命令：** Paseo 输入栏会展示 Grok ACP 提供的会话命令（`compact`、`context`、`deep-research`、`workflow`、`goal`、`loop` 等），以及插件提供的 `/grok-fork` 命令。
- **Interrupt / Steer / Queue：** 在 Paseo 0.18.1 上，可通过 **Settings → Chat & panes → Default send** 控制轮次进行中发送消息的行为。
- **Provider 设置：** 可在 Paseo **Provider settings** 中检查当前 `grok` 版本、检测更新并运行官方 CLI 更新器；已运行的会话在重启前继续使用启动时的 CLI 版本。

<a name="session-speed"></a>

### 可选：会话加速（Fast 模式）

配合可选的 Linux 本地回环 Responses 适配器，点击输入栏中的 **Fast** 闪电按钮即可为单个 Grok Build 会话请求高优先级处理。Fast 默认关闭；浏览器可为新草稿记住上次选择，切换模型与恢复会话均会保留该会话的加速状态。本机 Grok CLI 将 Responses 请求发往本地适配器，适配器依据原生 conversation ID 选择对应优先级。

#### 并排 Web 预览

在源码目录中，传入构建好的 Web 目录和私有收据文件路径即可启动预览。三个已配置模型必须共享同一个 Responses base URL。每次完成的请求都会记录入站与转发优先级、conversation ID、reasoning effort、可用的 HTTP request ID，以及 SSE response ID 或流摘要。按 `Ctrl-C` 停止预览。

```bash
python3 scripts/start-speed-preview.py --web-dist WEB_DIST --receipt RECEIPT
```

#### Linux 持久化部署（`systemd --user`）

1. 查看 unit 生成脚本参数，并生成指向原始上游 API base URL、监听未占用非特权回环端口的用户级 unit：

   ```bash
   python3 scripts/speed-service.py --help
   ```

2. 在将三个配置模型路由到该回环端口**之前**，先启用并启动该 `systemd` 用户服务。
3. 路由完成后，在私有目录 `$XDG_STATE_HOME/grok-build-speed/daily`（默认状态根目录为 `$HOME/.local/state`）下创建 `enabled` 标记文件，并在空闲窗口重载插件：

   ```bash
   mkdir -p "${XDG_STATE_HOME:-$HOME/.local/state}/grok-build-speed/daily"
   touch "${XDG_STATE_HOME:-$HOME/.local/state}/grok-build-speed/daily/enabled"
   paseo plugin reload paseo-grok-build-cli
   ```

其他会话在未开启自身 **Fast** 开关时保持普通速度。适配器仅从每次 CLI 请求中接收并转发凭据，不保存凭据；只要模型路由仍指向本地监听端口，请确保该本地监听受到保护。

#### 安全回滚 Fast 模式

在停用适配器或回退到旧版本插件之前，请按顺序执行：

1. 在候选插件仍处于激活状态、且目标会话处于空闲或关闭（且无待处理权限）时，清除每个已保存的 Fast 覆盖项：

   ```bash
   node scripts/reset-session-speed.mjs DAEMON_HOME AGENT_UUID PASEO_EXECUTABLE
   ```

2. 将 Grok 模型配置恢复为原始上游端点。
3. 删除 `$XDG_STATE_HOME/grok-build-speed/daily` 下的 `enabled` 标记文件。
4. 如需回退插件版本，恢复旧插件并在空闲窗口重载。
5. 待流量切回原上游端点后，再停止本地回环适配器。

<!-- readme:operations -->
## 运维与验收

### 已知限制（如实说明）

- **按需启用 Provider：** 仅作用于新建的 `grok-build` 会话，不改动 Paseo 内置 `grok` 预设或其他 Provider。
- **不内置 CLI 与凭据：** 所有推理请求均使用主机 Grok CLI 自身配置（账号、API Key 与端点，包含 Grok 本身支持的自定义或第三方 API 路由）。
- **不是完整 Grok TUI：** 官方 TUI 专属命令（`/btw`、`/copy`、`/import-claude`、`/share` 等）不是 Paseo 输入栏命令；例如 `/btw` 只会作为普通聊天文本发送，不会弹出侧栏。需要使用这些命令时，请在 Paseo 终端中启动官方 `grok` TUI。
- **附加会话目录：** Grok `1.0.97` 不支持 `additionalDirectories`，在该版本上创建会话时附加第二目录会失败。
- **`PATH` 中缺少 `grok`：** Paseo 会报告 Provider 不可用（`Provider not available`），更详细的 `grok not found` 信息位于 Provider 诊断输出中。
- **在线与分享特性：** 依赖账号、网络和 Grok 版本的在线特性未在 Paseo UI 中逐一验证。
- **上下文与费用精度：** 当 Grok 返回正数费用时，上下文面板展示原生窗口和累计费用（Web 界面按主机货币格式四舍五入到两位小数）。

### 相关文档

- [插件概览](./OVERVIEW.md)
- [版本变更记录](./CHANGELOG.md)

<!-- readme:development -->
## 开发验证

在仓库根目录安装开发依赖、运行公开文档检查、执行类型检查与单元测试，并验证 npm 打包产物：

```bash
npm ci
python3 scripts/check-public-docs.py
npm run validate
bash scripts/pack-plugin.sh
```

如需针对本地合成 Responses 服务运行浏览器 session-speed 回归测试（需安装 Playwright Chromium 或设置 `GROK_TEST_CHROMIUM`，并具备 `grok`、`paseo` CLI 与 Python 3.11+）：

```bash
MAACS_WEB_DIST=WEB_DIST npm run e2e:spec -- e2e/browser/session-speed.spec.mjs
```

<!-- readme:license -->
## License

[Apache-2.0](./LICENSE)。本项目与 xAI 或 Paseo 无隶属关系。
