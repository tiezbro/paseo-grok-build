# Grok Build 1.0.92：隔离 ACP 握手记录

观察日：2026-11-29。目标是区分 Grok 本身的功能、会话声明的能力和 Paseo 当前能显示的能力。本次观察补充[官方资料与历史运行记录](./grok-responses-upstream-contract.md)。

直接运行已安装的 Grok Build `1.0.92 (b06756fd6256)`，二进制 SHA-256 为 `add4d201dbf2c0bd6077a36feb55a76939de30bae48dbb06f16b2307d38ceacb`。以临时 HOME、XDG 目录和空工作目录启动 `grok agent --no-leader --model acp-probe stdio`。临时配置有一个指向回环地址的 Responses 模型和无效的占位值；未继承凭证、未发送 prompt。子进程过滤 `socket`、`connect`、`io_uring_setup`，同过滤条件下 IPv4、IPv6、Unix socket 均以 `EPERM` 拒绝。没有模型服务、没有外网访问、没有启动 Paseo 守护进程，临时文件随探针退出清理。

| 请求 | 原始回执摘要 |
| --- | --- |
| `initialize`，ACP 版本 1，client capabilities：文本文件读写和终端 | 返回版本 1；声明会话 load/list/resume/close 与 MCP HTTP/SSE |
| `session/new`，空工作目录与 `mcpServers: []` | 返回 `sessionId`、`models`、`configOptions`、`_meta`，没有 `modes`。该会话的配置项只有 `model`；初始目录为 `grok-4.6`、`grok-4.5`、`acp-probe` |
| `session/set_mode`，`modeId: "invalid-probe-mode"` | `-32602`，`unknown mode id: invalid-probe-mode`（负对照） |
| `session/set_mode`，`modeId: "plan"` | 成功 `{}`；收到标准 `session/update.current_mode_update`，`currentModeId: "plan"` |
| `session/set_mode`，`modeId: "default"` | 成功 `{}`；收到标准 `current_mode_update`，`currentModeId: "default"` |
| `session/set_config_option`，`configId: "fast"`，`value: "true"` | `-32602`，`unknown config option: fast` |

另收到标准 `available_commands_update` 两次，以及厂商 MCP 初始化通知。历史落盘记录没有搜到标准命令清单，不能用来否定当前会话的实际协议输出。此次未收到 `_x.ai/models/update`；离线初始目录没有 Fast 型号，但[历史动态目录](https://github.com/getpaseo/paseo/issues/7642)提供过 `grok-4.7-build-fast`。

**对 Paseo 的影响：** [模式发现](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts)可取会话的模式清单、mode 配置项或 provider 默认值；[发送模式请求前的检查](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts)依赖这些选择。Grok 原生支持切换，但通用发现路径无从仅根据这次 `session/new` 推导 Plan。Paseo 已有[标准模式更新与命令清单处理](https://github.com/getpaseo/paseo/blob/8b7cb47ef20f8dfd8985efe29f671ba6f5ab0a16/packages/server/src/server/agent/providers/acp-agent.ts)，可先查这些现有入口，不应重写原生执行器。

**仍待验收：** 该探针只证明 Grok 接受切换并报告结果。还要验证在 Plan 中生成计划、等待人审、批准才执行、退回仍留在 Plan、取消不会留下悬挂请求。Fast 要用获得授权的实际模型目录和通道验证，再决定如何显示。未验证模型推理、动态目录、服务端工具和 Paseo 界面。
