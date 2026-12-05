# 参与贡献

[English](CONTRIBUTING.md) | 中文

元多叶（Frondova）是 DeepSeek Harness（DSH）的独立下游发行版。上游引擎仍是事实源；本仓库增加元多叶产品层。

## 在哪里报告

- 元多叶产品层缺陷、打包问题、桌面行为、文档与发布验证：在本仓库开 issue。
- 上游 DSH 引擎缺陷：只有在未修改的 DSH 中可复现时，才提交给[上游项目](https://github.com/deepseek-ai/deepseek-harness)。
- 安全漏洞：使用 GitHub 私密漏洞报告，不要开公开 issue。见 [SECURITY.md](SECURITY.md)。

不要在 issue、日志或截图中粘贴凭据、令牌、私有 feed、本机绝对路径或个人账号信息。

## Pull request

本项目围绕上游发布维护，是下游发行版。当前阶段不接受外部 pull request。你可以按 MIT 许可证 fork 并维护自己的下游。若想提出产品层改动，请先开 issue 讨论。

## 开发

先读 [README](README.zh.md) 与 `docs/` 下的上游引擎文档。产品层改动放在 `product/` 或 `apps/desktop/`；提交改动前运行仓库中可用的检查。

## 范围

- 保持上游包与契约不变；产品改动放在 `product/`、`apps/desktop/` 或文档化的产品层。
- 不要向 tracked 文件加入本机路径、个人标识、凭据或私有发布基础设施。
- 第三方组件保留各自许可证；见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。

## 许可证

提交产品层代码即表示同意其按本仓库的 MIT 许可证提供。上游与第三方组件仍按各自原始许可证授权。
