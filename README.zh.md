# 元多叶 / Frondova

[English](README.md) | 中文

元多叶（Frondova）是面向 Windows 的桌面 AI 智能体工作台。它在一个原生、沙箱化的应用里运行完整的智能体引擎——模型、工具、插件与可持久会话——同时也可通过浏览器（Web）和命令行使用。

它基于 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 构建，是独立的下游发行版，与 DeepSeek 不存在隶属、合作、授权或背书关系，也不提供 DeepSeek 官方支持。

> **状态：开发者预览。** 构建产物未做代码签名，按原样提供。运行前请阅读 [SECURITY.md](SECURITY.md) 与 [SAFETY.zh.md](SAFETY.zh.md)。

## 这是什么

元多叶以上游 DSH 引擎为事实源，并增加一层薄产品层，用于桌面体验、品牌、打包、更新与发布验证。引擎保持上游原生，因此元多叶能持续跟随 DSH 发布；产品层则把用户能看到、读到、默认连得上的一切去化并统一为元多叶 / Frondova。

## 功能

- **一个引擎，桌面、Web 与命令行三种形态。** 原生 Windows 应用、浏览器界面（`dsh web`）以及无头/自动化 profile（`headless`、`sdk`、`acp`）运行同一套智能体引擎。
- **自带模型。** 支持 DeepSeek（账号或 API Key），以及面向 OpenAI 兼容网关和自托管服务的多提供方适配器，无需改代码即可配置。
- **真实工具，不止对话。** 命令行与命令执行、文件系统访问、网页搜索与抓取、浏览器与计算机操作、外部 MCP 工具、子智能体与团队共享任务。
- **一切皆插件。** 能力由插件组合而成，行为可配置、可扩展，无需分叉引擎。
- **可持久、可恢复的会话。** 会话会被记录，可浏览、恢复与导出。
- **沙箱化桌面壳。** 桌面应用启用 Electron 沙箱、上下文隔离、asar 完整性校验与 cookie 加密。
- **签名自动更新。** 更新器读取 Ed25519 签名的更新源，并在使用前验签。

## 下载

开发者预览安装包发布在 [Releases 页面](https://github.com/zfeu/frondova/releases)。Windows x64 安装包命名为 `Frondova-<版本>-win-x64.exe`。

当前构建是未签名的开发者预览，不具备 Authenticode 发布者身份，Windows SmartScreen 会在首次运行时告警。更新机制见[发布与更新](#releases-and-updates)，当前安全边界见 [SECURITY.md](SECURITY.md)。

## 快速开始（从源码） <a id="run"></a><a id="run-from-source"></a>

需要 Node.js 24 与 pnpm（通过 Corepack）。

```sh
corepack enable
pnpm install
pnpm run build
pnpm dsh web
```

桌面打包请在干净检出中先运行 `node product/release/build-product.mjs`，再运行 `node product/release/build-windows.mjs`。

推送前请运行公开检查：

```sh
node product/release/ci-local.mjs gates --public
pnpm run typecheck
```

## 平台支持 <a id="platform-support"></a>

官方桌面安装包仅提供 Windows x64。下表只记录实际验证过的环境，不代表其他平台可用。

| 平台 | 状态 |
|---|---|
| Windows 10 22H2 x64（build 19045） | 已验证 |
| Windows 11 x64（build 26300，26H2） | 已验证（运行时 + 交互式安装器：界面、安装、启动、卸载） |
| Windows Server、Windows arm64、macOS、Linux 桌面 | 不在支持范围 |

`windows-2022` CI 是打包与构建验证环境，不是 Windows 11 客户端支持声明。

## 发布与更新 <a id="releases-and-updates"></a>

官方发布物由 `.github/workflows/release.yml` 在 GitHub 托管的 Windows runner 上构建。与 `product/version.json` 一致的 `v*` tag 会触发构建、安装器 smoke、公开与产物门禁、更新元数据签名、上传 CNB 更新源、创建 GitHub Release 以及 postflight 核验。已发布的 tag 不会被移动或重建；失败时请提升 PATCH 版本后重新发布。

应用内更新源由公开的 CNB 仓库 `frondova/desktop-releases` 提供。GitHub Release 是同一批产物面向人工下载的镜像；更新器不读取 GitHub Release。更新元数据使用 Ed25519 签名并在使用前验签。nightly 发布满 7 天后具备进入 stable 的资格，`.github/workflows/promote.yml` 把同一份字节提升到 stable，不重新构建。

本地检查、发布手册、Secret/变量名称、上游同步边界与已知限制见 [product/docs/maintenance.md](product/docs/maintenance.md)。

## 与上游的关系 <a id="relationship-to-upstream"></a>

- 上游引擎：[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)，MIT。
- 元多叶产品层：本仓库，除文件另行注明外为 MIT。
- 第三方组件与许可证：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

公开历史包含经审查的产品提交，并以附加父提交接入官方上游 tag；私有历史永不导入。同步流程见 `.github/workflows/frondova-upstream-sync.yml`。元多叶的问题请提交到本仓库；上游引擎问题只有在未修改的 DSH 中可复现时，才提交给上游项目。

## 文档

元多叶文档覆盖产品层；引擎文档属上游，原样链接。

**元多叶**

- [用户指南](docs/frondova/user-guide.zh.md)：安装、首次启动、模型、插件、卸载。
- [插件开发](docs/frondova/plugin-development.zh.md)：开发可分发的独立插件并发布到市场。
- [安全](SECURITY.md)与[安全须知](SAFETY.zh.md)。

**引擎（上游）**

上游引擎的用户与开发者文档原样收录、随上游同步更新，元多叶不修改其内容；其中的 `DSH` 指引擎本身。

- [Web 界面指南](docs/user/guide/index.zh.md) · [模型配置](docs/user/guide/providers.zh.md) · [插件市场](docs/user/guide/plugin-market.zh.md) · [网络代理](docs/user/guide/network-proxy.zh.md)
- [开发者教程](docs/cordis-tutorial/index.zh.md) · [第一个插件](docs/user/develop/basic/index.zh.md) · [Cordis 入门](docs/cordis-primer.zh.md)

## 仓库结构

| 路径 | 作用 |
|---|---|
| `packages/`、`vendor/` | 上游 DSH 引擎与 vendored 基础包 |
| `product/` | 元多叶产品层：品牌、组合、桌面打包、门禁、发布工具 |
| `apps/desktop/` | 桌面壳、安装器、更新与恢复代码 |
| `.github/workflows/` | 公开检查、发布流水线与 stable 提升 |
| `docs/` | 上游引擎文档；产品文档位于 `product/docs/` |

产品层刻意保持薄，以便继续跟随上游 DSH。

## 安全

请通过 GitHub 私密漏洞报告提交安全问题，不要开公开 issue。支持范围与当前安全边界见 [SECURITY.md](SECURITY.md)。

## 参与贡献

见 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)。元多叶是下游发行版，上游引擎改动应提交给上游。当前阶段不接受外部 pull request。

## 许可证

[MIT](LICENSE)。保留上游版权与第三方 notices。本仓库不会改变任何第三方组件自身的许可证。
