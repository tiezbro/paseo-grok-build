Grok Build 通过官方 [Grok Build CLI](https://docs.x.ai/build/overview) 的原生 ACP stdio 服务（`grok agent stdio`）将其接入 Paseo，注册独立的 **Grok Build**（`grok-build`）Provider，让 Paseo 用户能够直接使用官方 Grok CLI 的完整能力，而不受限于通用 ACP 的基础适配。

本插件不替代 Grok 运行时，而是直接拉起 Paseo daemon 主机上已安装的 `grok` 二进制程序，并将 Grok 原生 ACP 扩展协议（`_x.ai/*`）翻译为 Paseo 原生的输入框控制项、时间线事件、用量统计与会话管理能力。会话、模型、工具与推理过程均保持由官方 Grok CLI 负责。

## 前置准备

请在 Paseo daemon 主机上预先安装并登录官方 `grok` CLI，确保 `grok` 位于 `PATH` 中（如安装在自定义路径，可在 daemon 环境变量中设置 `GROK_BIN`）。启用插件后，在 Paseo 新建会话时选择 **Grok Build**（`grok-build`）即可使用。

## 相比通用 Grok ACP 的核心能力

- **输入框原生控制**：在 Paseo 输入框中直接展示实时 Grok 模型目录、分模型推理强度（effort）以及原生权限模式切换。
- **真实用量与费用上报**：解析 `_x.ai/session/update` 数据包，准确展示上下文窗口占用率、输入/输出/缓存 Token 数和累计美元费用，并支持 `/context` 详情查看。
- **交互式提问与计划审批**：将 `_x.ai/ask_user_question`、`_x.ai/exit_plan_mode` 与 MCP Elicitation 请求桥接到 Paseo 原生交互弹窗和计划审批流，避免会话卡在计划模式或丢失提问。
- **会话导入、回溯与分叉**：支持导入本地 Grok CLI 历史会话、原生检查点回溯（Rewind），以及保留回溯点的 `/grok-fork` 会话分叉。
- **可选的按会话 Fast 加速开关**：附带可选的本地回环 Responses 适配器（`scripts/speed-service.py`），仅将开启 **Fast** 开关的会话路由至优先档位，其余会话保持普通速度。默认关闭，仅在主机显式启用时生效。

## 数据访问、权限与限制

- 插件在 Paseo daemon 主机上执行本地 `grok` 二进制文件，并读取本地 Grok CLI 会话与配置信息，用于模型发现、历史导入、回溯和用量展示。
- 插件不打包 `grok` 二进制文件，不保存 API Key，也不向任何第三方服务器发送凭据。推理完全复用主机上 Grok CLI 既有的账号、密钥或自定义端点配置。
- 启用可选本地 Fast 适配器时，服务仅监听本地回环地址（`127.0.0.1`），按次透传 CLI 请求自带的鉴权头且不落盘，仅对开启 Fast 模式的会话调整服务档位。
- 在 Grok 轮次运行期间重载插件会中断当前轮次。
