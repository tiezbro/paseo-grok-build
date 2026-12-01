# 设计与验收资料

这些是 MAACS-0009 的公开副本。原型可下载后在浏览器打开；其中的交互是模拟，不能代替真实 Grok Build 与 Paseo 的验证。

| 材料 | 用途 |
| --- | --- |
| [方案修订 7](SCHEME.md) | 六项已定方向与依据；整份方案待审 |
| [49 项验收清单](research/grok-1.0.92-capability-acceptance.md) | 比对同版 CLI 与 Paseo 中的实际操作 |
| [四个交互场景](MAACS-0009-prototype-grok-flows-v01.html) | 重试与用量、Plan 审批、原生追问、试用回退 |
| [调研基线](research/grok-build-responses-baseline.md) | 划分宿主 ACP 与模型 Responses 的边界 |
| [Grok 1.0.92 隔离握手](research/grok-1.0.92-acp-probe.md) | 查看标准 ACP 模式发现、切换及负对照 |
| [原生功能与上游协议](research/grok-responses-upstream-contract.md) | 对照版本、宿主映射与上游能力 |
| [社区接入实践](research/grok-responses-community-practices.md) | 比较 Grok-UI、Grok App 和 Zed |
| [Grok 1.0.97 自动化与传输](research/grok-1.0.97-automation-and-transports.md) | Headless 输入/输出、schema、会话、工具限制，以及 stdio、WebSocket、代理、中继和 leader 的隔离实测 |

公开版本保留方案和技术发现；不带本地绝对路径、实例标识、私有配置或会话原件。实时能力须以新版实测更新这些记录。
