# 元多叶 / Frondova

[English](README.md) | 中文

元多叶（Frondova）是 [DeepSeek Harness（DSH）](https://github.com/deepseek-ai/deepseek-harness) 的独立下游发行版，与 DeepSeek 不存在隶属、合作、授权或背书关系。

上游 DSH 引擎仍是事实源。本仓库保留上游包，并增加一层薄产品层，用于桌面体验、品牌、打包、更新与发布验证。

## 状态

元多叶处于开发者预览阶段。除非发布说明另行注明，构建产物未做代码签名。运行前请阅读 [SECURITY.md](SECURITY.md)。项目不提供 DeepSeek 官方支持。

## 平台支持 <a id="platform-support"></a>

官方桌面安装包仅提供 Windows x64。下表只记录实际验证过的环境，不代表其他平台可用。

| 平台 | 状态 |
|---|---|
| Windows 10 22H2 x64（build 19045） | 已验证 |
| Windows 11 x64（build 26300，26H2） | 已验证（运行时 + 交互式安装器：界面、安装、启动、卸载） |
| Windows Server、Windows arm64、macOS、Linux 桌面 | 不在支持范围 |

`windows-2022` CI 是打包与构建验证环境，不是 Windows 11 客户端支持声明。当前二进制是 unsigned developer preview。

## 构建与运行 <a id="run"></a><a id="run-from-source"></a>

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

## 发布与更新

官方发布物由 `.github/workflows/release.yml` 在 GitHub 托管的 Windows runner 上构建。与 `product/version.json` 一致的 `v*` tag 会触发构建、安装器 smoke、公开与产物门禁、更新元数据签名、上传 CNB 更新源、创建 GitHub Release 以及 postflight 核验。已发布的 tag 不会被移动或重建；失败时请提升 PATCH 版本后重新发布。clean-room 导入后的首个版本因没有更早的产品 tag，发布说明使用记录的 0.1.82 对比基数；后续版本使用上一个产品 tag。

应用内更新源由公开的 CNB 仓库 `frondova/desktop-releases` 提供。GitHub Release 是同一批产物面向人工下载的镜像；更新器不读取 GitHub Release。更新元数据使用 Ed25519 签名并在使用前验签。首次发布会用同一份字节初始化 `stable.yml`，让正式版渠道可用；之后 nightly 发布满 7 天才具备进入 stable 的资格，`.github/workflows/promote.yml` 每日运行，复制同一份字节的元数据到 `stable.yml`，不重新构建。存在带 `upstream-sync` 标签的开放运维阻塞 issue 时会暂停提升，直至该 issue 关闭；“上游同步完成（待发版决策）”通知使用 `release-decision` 标签，不会暂停提升。当前 Windows 二进制是未签名的开发者预览，不具备 Authenticode 发布者身份。

本地检查、发布手册、Secret/变量名称、上游同步边界与已知限制见 [product/docs/maintenance.md](product/docs/maintenance.md)。

## 仓库结构

| 路径 | 作用 |
|---|---|
| `packages/`、`vendor/` | 上游 DSH 引擎与 vendored 基础包 |
| `product/` | 元多叶产品层：品牌、组合、桌面打包、门禁、发布工具 |
| `apps/desktop/` | 桌面壳、安装器、更新与恢复代码 |
| `.github/workflows/` | 公开检查、发布流水线与 stable 提升 |
| `docs/` | 上游引擎文档；产品文档位于 `product/docs/` |

产品层刻意保持薄，以便继续跟随上游 DSH。

## 与上游的关系

- 上游引擎：[deepseek-ai/deepseek-harness](https://github.com/deepseek-ai/deepseek-harness)，MIT。
- 元多叶产品层：本仓库，除文件另行注明外为 MIT。
- 第三方组件与许可证：[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

公开历史包含经审查的产品提交，并以附加父提交接入官方上游 tag；私有历史永不导入。同步流程见 `.github/workflows/frondova-upstream-sync.yml`。元多叶的问题请提交到本仓库；上游引擎问题只有在未修改的 DSH 中可复现时，才提交给上游项目。

## 安全

请通过 GitHub 私密漏洞报告提交安全问题，不要开公开 issue。支持范围与当前安全边界见 [SECURITY.md](SECURITY.md)。

## 参与贡献

见 [CONTRIBUTING.zh.md](CONTRIBUTING.zh.md)。元多叶是下游发行版，上游引擎改动应提交给上游。当前阶段不接受外部 pull request。

## 许可证

[MIT](LICENSE)。保留上游版权与第三方 notices。本仓库不会改变任何第三方组件自身的许可证。
