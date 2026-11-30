# GitHub 构建与发布

项目直接使用 [GitHub](https://github.com/tiezbro/paseo-grok-build-cli) 维护，`origin/main` 是主线。流程参考 [paseo-agy-acp](https://github.com/tiezbro/paseo-agy-acp) 的主线 CI 与标签发布。开发从远端主线分支，经 PR 回到 `main`，保留可追溯的提交。

- [CI](../../.github/workflows/ci.yml)：对 PR 和 `main` 检查公开文档与本地引用。实际插件加入根目录 `package.json` 后，CI 要求锁文件、`npm ci`、`npm run validate` 和构建出的 npm 包，缺一项即失败。
- [发布工作流](../../.github/workflows/publish-npm.yml)：要求三段标签 `vX.Y.Z` 匹配 `main` 上的包版本。验证后构建一份含根目录 `paseo-plugin.json` 的 tarball，通过 npm Trusted Publishing 发布；同一份 tarball 和文件清单附到 GitHub Release。
- 目前是设计阶段。没有 `package.json` 和插件清单，标签工作流会拒绝发版。

正式发版前，在未修改的官方 Paseo 中验证同一份 tarball 的安装、更新、回退，并记录最低通过的宿主版本。包只包含插件与自有代码，官方 Grok 二进制由用户另装；凭证、会话资料和私有端点配置留在本机。

从已同步且准确提交的 CI 已通过的 `origin/main` 打标签。在 npm 配置 [Trusted Publisher](https://docs.npmjs.com/trusted-publishers/)，所有者 `tiezbro`，仓库 `paseo-grok-build-cli`，工作流 `publish-npm.yml`，环境 `npm`。如果是首次发布且 npm 要求先创建包，按 npm 当时提供的首发流程单独完成；不要添加长期 npm token 到工作流。

发布后分别核对标签指向、Actions 作业、npm 版本和 GitHub Release 资产。主线 CI 通过不代表已经发布或能在官方 Paseo 安装。
