# 安全策略（SECURITY）

本文件说明如何报告安全问题、支持范围、当前安全边界与已实施措施。

## 1. 报告方式

**不要在公开 issue 中披露漏洞细节。**

- 首选：通过 GitHub 的 **Security → Report a vulnerability** 提交（本仓库已启用私密漏洞报告）。
- 若该入口暂不可用，请通过仓库维护者 GitHub 账号的公开资料联系，并说明受影响版本、复现步骤与影响面。

我们的目标是在 7 天内确认收到（这是目标，不是保证）；若超过 7 天未收到确认，可在不披露漏洞细节的前提下通过维护者 GitHub 账号的公开资料提醒。修复可用后我们会与你确认披露时间。

## 2. 支持范围

| 版本 | 是否接受安全修复 |
|---|---|
| 最新 preview 版 | 是 |
| 上一个 preview 版 | 是（仅高危） |
| 更早版本 | 否，请先升级 |

产品处于 `0.x` 阶段，不承诺长期支持窗口。

桌面平台范围：官方桌面安装包仅面向 Windows x64——Windows 10 22H2 x64（build 19045）已验证；Windows 11 x64（build 26300，26H2）已验证（运行时 + 交互式安装器：界面、安装、启动、卸载）；Windows Server、Windows arm64、macOS 与 Linux 桌面不在支持范围。`windows-2022` CI 是打包/构建验证环境，不是 Windows 11 客户端支持声明。平台矩阵只在 README 的 [English](README.md#platform-support) / [中文](README.zh.md#platform-support) 章节维护，本节不重复。

## 3. 当前安全边界（如实说明）

| 项 | 现状 | 影响 |
|---|---|---|
| **安装包未做代码签名** | 当前 Windows 构建为 unsigned developer preview，无 Authenticode 签名 | 首次从浏览器下载安装会触发 SmartScreen「未知发布者」；操作系统无法校验发布者身份 |
| **更新完整性** | `electron-updater` 校验下载文件的 SHA-512；发布流水线使用受保护 secret 中的 Ed25519 私钥对 feed、`SHA256SUMS.txt`、`BUILD-INFO.json` 与 `versions.json` 元数据签名（私钥不进仓库/产物/日志）。官方发布构建在构建期注入发布公钥（公钥不是秘密），应用据此在更新前验证 feed 签名；未注入公钥的本地/源码自建不启用该验签 | 能防传输损坏与未授权篡改；不能替代安装包的代码签名，也不能防签名私钥泄露 |
| **更新源为公开静态托管** | 版本元数据与安装包公开可下载；上传需要最小权限的发布令牌 | 任何人都能读取版本信息；令牌泄露可用于发布伪造更新，应在更新源后台立即吊销 |
| **发布凭据** | CI 使用仓库 secret；本机凭据存放在仓库外，仅当前用户可读 | 凭据值不进入仓库、日志或文档 |

**当前不提供已签名的正式分发。** 在接入代码签名证书并按发布说明标注之前，任何构建都只是 unsigned developer preview；我们不会把它描述为签名正式版。若未来提供签名分发，会另行公告。

## 4. 已实施的安全措施

- Electron 安全基线：`sandbox`、`contextIsolation`、禁用 `nodeIntegration`、fuses 关闭 `NODE_OPTIONS`/`--inspect`、仅从 asar 加载、asar 完整性校验、cookie 加密
- 主文档 CSP：响应头 + 每响应 nonce，禁止 `unsafe-inline`（`unsafe-eval` 为引擎所需）
- 权限白名单与 `nosniff`
- 供应链：锁文件 + 依赖钉死 + 审计门禁；公开源码不包含私有发布基础设施
- 发布可追溯：`BUILD-INFO.json`（commit / dirty / 工具链）+ `SBOM.cdx.json` + `SHA256SUMS.txt`；官方发布构建在构建期注入发布公钥并验证 feed 签名，未注入公钥的源码自建默认不启用该验签

## 5. 不在范围内的

- 上游引擎与插件的安全模型（`PROTECTED_PLUGINS`、沙箱策略）——跟随上游；发现问题请同时上报上游
- 用户自行安装的第三方插件
- 未签名构建被安全软件拦截的误报
