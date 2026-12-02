# 票 04 证据：无人值守执行时遵循 Grok 的权限和项目信任

## 结论

- 在隔离的官方 Paseo `0.18.1` daemon 上，用官方 `grok 1.0.97 (945b2101f8a1)` 和受控 Responses 端点完成 **40/40** 项真实入口核对；本票实现时 `npm run validate` 29 项，合入最新集成基点后 71 项。
- 插件新增 `Full access` 无人值守模式：已放行的写入直接执行，Grok 发出的 `session/request_permission` 由插件按原生 `allow-once` 回送，不再弹卡。受限会话继续把 Grok 的原生选项原样交给 Paseo，用户选择的 action id 原样回送。原生 `plan/ask/default` 模式列表仍由 Plan 桥提供，权限桥只在事件层追加 `full-access` 并维护每会话状态。
- 验证了允许一次、会话内记住编辑、项目内记住命令、拒绝、等待中停止、重连与重复点击；规则记忆范围与副作用符合 Grok 原生行为。
- 项目信任同时控制项目 deny/ask 规则、项目 MCP、项目 hook 和项目 LSP：未信任时都不加载，信任后生效。Linux 沙盒仍受本机 `bwrap` 条件限制，未安装、未提权、未绕过。
- 未使用线上模型，未改生产 daemon、`main`、认证、发布或公开研究；受控模型只替代模型服务，Grok 二进制、ACP 会话、权限回包、MCP/hook/LSP 子进程和项目写入都是真实的。

## 环境与隔离

| 项 | 值 |
| --- | --- |
| 实现分支 | `pgb-0001-t04-permissions` |
| 实现提交 | `946141398ee50d268477ee2e19d48d27050737b3`（feat）、`e5950dd9b66f5a1fa3ed8d877d60e929dee4612f`（test） |
| 集成分支基点 | `1604a8d556ff408fab2b60a7e9de4d2834126196` |
| 交回前集成 | `d354879a543e00c4ef2c4ebe81d09861b153b94a`（`feat/pgb-0001-grok-native`）；合入后同一 40 项真实检查再次 40/40 PASS |
| Grok CLI | `grok 1.0.97 (945b2101f8a1)` |
| Paseo | `0.18.1`；插件 SDK `@getpaseo/plugin 0.18.1` |
| Node | `v26.8.1` |
| 宿主 | 本机隔离 daemon；随机回环端口；临时 `PASEO_HOME`、临时 `HOME`；未触碰日常 daemon |
| 临时目录 | `/mnt/build/tiezbro/tmp/t04-real/` 下每轮 `mktemp` 目录 |
| 模型 | 临时 Grok 配置指向本机受控 Responses 服务，模型名 `acp-probe`；工具调用、拒绝和后续回复由测试端点决定 |

## 实现

| 文件 | 作用 |
| --- | --- |
| `server/permissions.ts` | 在 Plan 桥的模式目录上追加 `Full access`；只拦截 `full-access` 的模式切换，原生模式仍交给 Plan 桥。`Full access` 下只对 `kind=tool` 的原生权限请求自动选择 `allow-once`，plan 与追问不自动批准。状态按会话保存，多个会话共用一条插件连接时互不串。 |
| `server/provider.ts` | 每次连接组合权限桥和用量桥；目录缓存键带实现版本，避免升级后复用旧模式列表。 |
| `tests/permissions.test.mjs`、`tests/fixtures/fake-grok-permission-agent.mjs` | 通过 provider 公开连接验证模式目录、自动允许、原生选项、记住/拒绝、等待中停止、重载恢复和双会话隔离；合入集成基点后同样通过。 |

插件只使用 `@getpaseo/plugin/server`、`@getpaseo/plugin/server/acp` 和 `@getpaseo/plugin/server/provider` 的公开类型与入口；未改 Paseo、官方 Grok 或任何生产链路。

## 核验命令

```bash
cd <本票工作树>
TMPDIR=/mnt/build/tiezbro/tmp/t04-cwFllf npm run validate
python3 Documents/ITER/PGB-0001/30-evidence/04-permissions/scripts/harness.py
bash scripts/pack-plugin.sh
python3 scripts/check-public-docs.py
```

`harness.py` 启动隔离 daemon、安装本树插件，使用 `paseo run/send/stop/permit` 和与 Web UI 相同的 daemon client 完成权限、信任和策略核对。合入集成基点前后各运行一次，均为 40/40 PASS，当前 `evidence/checks.json` 为合入后的运行。`npm run validate` 合入后 71 PASS；`bash scripts/pack-plugin.sh` 产出 16 个文件，tarball SHA-256 见 `validation/tarball.sha256`；`python3 scripts/check-public-docs.py` PASS。

## 验收条件对应

### 1. 最大权限、受限策略和显式拒绝；实际写入、拒绝原因、规则记忆范围及恢复

| 检查 | 实际结果 |
| --- | --- |
| 最大权限直接执行 | 以 `full-access` 创建的会话写完 `proof.txt`，没有待审权限；会话模式回读为 `full-access`。 |
| 模式目录 | `paseo agent mode <id> --list` 返回 `plan` / `ask` / `default` / `full-access`。 |
| 受限策略 | 以 `default` 创建的会话写文件前出现权限卡，项目文件尚未生成。 |
| 显式拒绝 | 受信任项目 `.grok/config.toml` 的 `deny = ["Bash(sh -c 'echo *')"]` 使命令直接失败，文件未生成，模型收到 `Denied by permission policy: deny rule on bash matching ...`。 |
| 规则恢复 | 删除 deny 规则后，新会话同一命令成功写入。 |
| 允许一次不记忆 | `allow-once` 后同一会话下一次写入、以及另一会话的写入都会再次询问。 |
| 记住编辑 | `allow-edits-session` 只覆盖当前会话；同会话下一次写入不再询问，新会话再次询问。 |
| 记住命令 | shell 的 `always-allow` 覆盖同一项目的后续会话；另一新会话不再询问，文件写入成功。 |
| 已放行无额外等待 | 最大权限会话中没有待审卡；受限会话只在 Grok 实际发起请求时等待用户。 |

### 2. 允许一次、记住、拒绝或停止；同一请求终止及工具副作用；等待中停止或重连

| 检查 | 实际结果 |
| --- | --- |
| 原生选项形状 | 写入请求原样提供 `allow-edits-session`（allow_always）/ `allow-once`（allow_once）/ `reject-once`（reject_once）；shell 请求另带 `always-allow` / `reject-always`。 |
| 允许一次 | 回送 `allow-once` 后文件生成；同一请求随后不再存在。 |
| 拒绝一次 | 回送 `reject-once` 后文件未生成，回合结束，模型看到 `User rejected the execution for tool 'write'`。 |
| 等待中停止 | `paseo stop` 后待审列表清空、文件未生成、回合取消；没有把等待中的请求当作允许。 |
| 重连不越过授权 | 另起 daemon client 读到同一权限 id 和动作；响应前文件始终不存在。 |
| 重复点击 | 第一次响应成功后，第二次同 id 返回 `No pending permissions`；工作区只写一次。 |

### 3. 信任前后 MCP、hook、LSP 和子进程；区分用户配置、组织策略和操作系统条件

| 检查 | 实际结果 |
| --- | --- |
| 未信任项目 | 项目 deny 规则被忽略；项目 MCP 未启动；项目 `SessionStart` hook 未运行；项目 LSP 未启动。 |
| 信任后项目 | 同一项目加入 `trusted_folders.toml` 后，新会话启动 MCP 并留下标记，运行 hook 并留下标记，加载并启动 LSP 并留下标记；deny 规则同时生效。 |
| LSP 观察条件 | 需要在用户配置开启 `[features] lsp_tools = true` 才观察到服务器启动；`grok inspect` 在信任后列出项目 `.grok/lsp.json` 的服务器，未信任时不加载。见 `evidence/lsp-inspect-trusted.json`。 |
| 用户配置 | 用户级 `config.toml` 的 always-approve 在无组织策略时可用，headless 写入成功。 |
| 组织策略 | 用户级 `requirements.toml` 的 `[ui] disable_bypass_permissions_mode = true` 使 `--always-approve` 被拒绝：`always-approve disabled by managed policy ...`；headless 无法询问，写入未执行。 |
| Paseo 自动允许与组织锁 | 同一组织锁下，Paseo 的 `full-access` 仍自动回送原生 `allow-once` 并写入。Paseo 的自动允许是宿主行为，不等同于 Grok 的 always-approve；Grok 的 deny 规则和 hook 仍然生效。 |
| 操作系统条件 | 默认 `PATH` 下 `grok --sandbox workspace -p ...` 拒绝启动：`bwrap exec failed: No such file or directory`。本机 `bubblewrap 0.11.2` 的最小启动仍报 `setting up uid map: Permission denied`（见票 29 证据），未安装、未提权、未绕过，沙盒写根未测。 |
| 子进程 | shell 工具在项目 cwd 以当前用户执行；权限允许后 `sh -c` 命令产生真实文件。沙盒受限条件同上。 |

## 证据文件

| 文件 | 内容 |
| --- | --- |
| `evidence/checks.json` | 40 项检查、待审权限对象、MCP/hook/LSP 标记与组织策略结果 |
| `evidence/model.ndjson` | 受控 Responses 端点收到的请求与工具结果 |
| `evidence/lsp-inspect-trusted.json` | 信任后 `grok inspect` 的项目 MCP/LSP 来源 |
| `validation/npm-validate.txt` | 合入集成基点后的类型检查与 71 项测试 |
| `validation/npm-pack-contents.txt` / `validation/tarball.sha256` | 合入后包内 16 个文件与 tarball 哈希 |
| `scripts/harness.py` / `model.py` / `daemon-client.mjs` / `mcp_fixture.py` / `lsp_fixture.py` | 可重建的隔离核对脚本与无害本地夹具 |

## 未覆盖与缺口

- **浏览器/手机权限卡**：本票通过 `paseo permit` 和 daemon client 使用与 Web UI 相同的数据形状；未实际点击浏览器卡片。
- **Paseo 自动允许与组织策略**：Grok 的 `disable_bypass_permissions_mode` 只锁 Grok 自己的 always-approve，Paseo `full-access` 的宿主侧自动回送仍会放行 allow-once。若要求组织级禁止无人值守自动允许，需要宿主或产品决策。
- **与 always-approve 的差异**：`full-access` 自动回送原生 `allow-once`，不是 `_meta.yoloMode: true`；每次受限调用多一次协议往返，但不需要用户等待。
- **原生模式目录**：合入 `d354879` 后由 Plan 桥提供 `plan/ask/default`，权限桥在事件层追加 `full-access`；两个 transformer 的顺序为权限桥在前只处理 `full-access`，Plan 桥处理原生模式。合入后真实检查 40/40 通过。
- **沙盒**：本机无法启动 bwrap 用户命名空间；未测写根与网络范围。
- 未验证跨版本 Grok、未改 Paseo 宿主、未验证候选包安装升级（归票 27）。
