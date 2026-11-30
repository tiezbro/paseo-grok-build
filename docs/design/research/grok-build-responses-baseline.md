# Paseo 接入 Grok Build 原生能力：Stage 1 调研起点

## 目标与范围

主问题：用户在 Paseo 里开 Grok 会话时，怎样尽可能保留 Grok Build 本身的功能和操作体验？用同版本原版 Grok Build 作对照，逐项比较交互界面、官方接入接口和 Paseo 实际呈现。两路调研分别查官方原生能力与接入入口、社区如何把类似原生 CLI 接到第三方宿主。具体适配方式留待 Stage 1 核实后决定。

Responses API 是已确定的模型侧格式。只有能力依赖模型或服务端工具时，才沿 Grok Build CLI 到测试端点核对转发。要逐项分清 CLI 原生能力、ACP 暴露范围、宿主映射和模型通道限制。

## 当前证据（2026-11-29）

- **宿主与配置：** 对照使用 Grok Build 1.0.92 和 Paseo 0.18.1。Paseo 通过通用 ACP 启动 `grok agent stdio`；此前出问题的测试配置使用 Chat Completions，目标格式为 Responses。
- **历史运行观察：** 曾观察到网关 502/503、断流后重试，而宿主未显示 Grok 的扩展重试通知；另有一个首轮兼容失败。历史记录未公开，尚未在目标版本复测。
- **文档与上游源码：** [Sub2API 路由](https://github.com/wei-shaw/sub2api/blob/main/backend/internal/server/routes/gateway.go)有 `/v1/responses` 入口；这不能证明已部署版本、实际分组策略和 其他中转的转发行为。[Responses 的事件和结果项](https://developers.openai.com/api/docs/guides/migrate-to-responses)与 Chat Completions 不同；[xAI 工具用法](https://docs.x.ai/developers/tools/advanced-usage)和[引用协议](https://docs.x.ai/developers/tools/citations)用于对照官方能力。

## 下一步验证

1. 核对同版本 Grok Build 的原生能力：Fast、计划与权限、会话恢复、工具/MCP、取消、重试提示和用量。逐项确认官方 ACP 或其他受支持入口有没有相应接口、当前 Paseo 能呈现到哪一步。只给有依据的能力定级。
2. 社区线优先找 Grok Build 被第三方宿主接入的真实案例；证据不足时，用相近的原生 CLI/ACP 接入案例比较：具体怎样调用原有执行器、在哪一层转换扩展事件、无法接出的功能如何提示用户。
3. 对实际依赖模型通道的能力，按需隔离验证 Responses 上的工具调用、流式输出、推理、用量、多轮续接及 Web Search、X Search、引用；区分官方 xAI 能力和 目标端点的实测能力。
4. 用历史失败样本和正常对照分别验证断流、重试可见性、取消及首轮兼容性。整个能力矩阵尚未实测，没有修改线上配置。
