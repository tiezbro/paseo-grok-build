# paseo-grok-build

[![License](https://img.shields.io/badge/license-Apache%202.0-blue?style=flat-square)](./LICENSE)
[![Version](https://img.shields.io/github/v/release/tiezbro/paseo-grok-build?label=version&style=flat-square)](https://github.com/tiezbro/paseo-grok-build/releases/latest)
[![npm](https://img.shields.io/npm/v/paseo-grok-build?style=flat-square)](https://www.npmjs.com/package/paseo-grok-build)
[![Node](https://img.shields.io/badge/node-%3E%3D22-brightgreen?style=flat-square)](./package.json)
[![Paseo](https://img.shields.io/badge/Paseo-%3E%3D0.18.1-2ea44f?style=flat-square)](./paseo-plugin.json)
[![ACP](https://img.shields.io/badge/ACP-grok%20agent%20stdio-8A2BE2?style=flat-square)](https://docs.x.ai/build/overview)

[English](./README.md) | [中文](./README.zh-CN.md) | [Changelog](./CHANGELOG.md)

`paseo-grok-build` 是面向官方 [Grok Build CLI](https://docs.x.ai/build/overview) 的独立 Paseo Provider 插件。执行器仍然是官方 Grok Build；本插件在 daemon 主机上通过原生 ACP（`grok agent stdio`）把 Grok Build 接入 Paseo，无需改动 Paseo 本体。[最新稳定版（`0.2.1`）](https://github.com/tiezbro/paseo-grok-build/releases/tag/v0.2.1)声明最低支持 Paseo **≥ 0.18.1**，`0.2.0` 的运行时集成验收基线为 Paseo **0.18.1** 与官方 Grok Build **1.0.100**。

<!-- readme:positioning -->
<a name="产品定位"></a>

## 定位与职责

在 Paseo 中选择 **Grok Build**（`grok-build`）即可直接拉起 daemon 主机上已安装的 `grok` 可执行文件。该 Provider 仅对新建会话生效，不会影响其他内置或第三方 Provider。

账号认证、模型配置、API 端点、工具执行、重试和原生会话历史均由官方 Grok Build CLI 负责。`paseo-grok-build` 负责把 Paseo 的会话控制、权限确认、计划审阅、原生提问、MCP elicitation、回退/分叉、上下文与费用统计，以及可选的按会话 **Fast** 加速开关桥接到 `grok agent stdio`。本项目由社区维护，不内置也不自动分发 Grok 二进制文件。

![Paseo 中 Grok Build 输入栏界面：展示模型、思考深度、Agent 模式、已开启的 Fast 闪电开关与上下文窗口浮窗](./docs/images/paseo-grok-build-composer.png)

<!-- readme:value -->
## 为什么用 paseo-grok-build

在保留官方 Grok Build 原生 ACP 引擎和本机现有 CLI 配置的前提下，直接通过 Paseo 的多工作区界面、权限弹窗、计划审阅和上下文面板使用 Grok Build。

日常使用中的主要特性：

- 直接驱动官方 `grok agent stdio`，复用本机 Grok CLI 已配置好的账号、API Key 和上游端点（包含 Grok 本身支持的自定义或第三方 API 路由）。
- 完整桥接原生 ACP 能力：权限确认、计划审阅、原生提问、MCP elicitation、Shell 工具输出详情、项目规则、重试提示，以及 ACP 初始化失败前的真实 `stderr` 报错。
- 支持原生回退（Rewind）与 `/grok-fork` 命令，基于现有会话继承原生历史和回退点创建新分叉会话。
- 在聊天中按独立轮次展示原生 `/context` 统计，在 Paseo 上下文面板中展示原生窗口占用与累计 USD 费用，并支持可选的按会话 **Fast** 闪电开关（见[会话加速](#session-speed)）。

### 能力总览与边界

| 能力项 | 官方 Grok Build TUI（`grok`） | Paseo + `paseo-grok-build` |
| --- | --- | --- |
| 执行器与凭据 | 使用本机 `grok` 二进制、账号、API Key 与已配置端点。 | 调用同一主机上的 `grok agent stdio`；插件不打包 `grok`，也不保存凭据。 |
| 模型、思考深度与模式 | 原生模型目录、按模型思考深度与 Agent/Plan 模式。 | 支持按模型思考选项（`perModelThinkingOptions`）、官方 Grok 图标，并保持已确认的 **Agent** / **Plan** 模式。 |
| 权限、计划与提问 | 在终端 TUI 中交互确认。 | 桥接到 Paseo 原生权限弹窗、计划审阅卡片、原生提问弹窗与 MCP elicitation。 |
| 回退与分叉 | CLI 会话内的原生回退点。 | 原生回退，并提供 `/grok-fork` 斜杠命令以继承历史与回退点创建新会话。 |
| 上下文与费用显示 | TUI 上下文指示与 `/context` 命令。 | 上下文面板展示原生窗口占用与累计美元费用（Web 界面保留两位小数）；`/context` 在独立轮次展示原生计数。 |
| 会话加速（`Fast`） | 通过 CLI / API 端点配置。 | 通过可选 Linux 本地回环 Responses 适配器提供按会话 **Fast** 闪电开关；默认关闭，切换模型与恢复会话均保留设置。 |
| 会话命令与排队 | 原生斜杠命令及 TUI 专属快捷命令（`/btw`、`/copy`、`/import-claude`、`/share`）。 | 输入栏暴露 Grok ACP 会话命令（`compact`、`context`、`deep-research`、`workflow`、`goal`、`loop` 等），并遵循 Paseo 的 **Default send**（Interrupt / Steer / Queue）。TUI 专属命令需在 Paseo 终端内使用官方 TUI。 |
| CLI 版本与更新 | 手动执行 `grok --version` 与 `grok update`。 | 接入 Paseo **Provider settings**，支持查看版本、检查更新并调用 CLI 自带更新器。 |

<!-- readme:architecture -->
## 架构

```text
Paseo → ACP / NDJSON → paseo-grok-build (launch bridge) → grok agent stdio → xAI / configured upstream
```

当启用可选的 Linux 本地回环 **Fast** 适配器时，Grok CLI 的 Responses 请求会先经本地回环适配器按会话选择优先级，再转发至原上游：

```text
grok agent stdio → local loopback Responses adapter (per-session tier) → configured upstream
```

每次 Paseo 连接通过轻量级启动桥接（`server/acp-launch-bridge.ts`）拉起 `grok agent stdio`，并挂载重试、规则、用量/费用、回退、计划审阅、原生提问、MCP elicitation、工具详情、会话加速与配置错误等 ACP 转换器。插件本体和可选回环适配器均不持久化任何凭据。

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

- **按需启用 Provider：** 仅作用于新建的 `grok-build` 会话，不改动其他 Provider。
- **不内置 CLI 与凭据：** 所有推理请求均使用主机 Grok CLI 自身配置（账号、API Key 与端点）。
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
