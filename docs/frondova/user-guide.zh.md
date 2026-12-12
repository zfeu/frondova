# 元多叶用户指南（User Guide）

[English](user-guide.md) | 中文

本指南面向元多叶（Frondova）的**使用者**，说明安装、首次启动、配置模型、运行任务与安装插件。元多叶基于上游 DSH 引擎构建；引擎级技术细节见文末[引擎文档（上游）](#upstream-engine-docs)，本指南只讲元多叶这一层的用法。

## 1. 安装

官方桌面安装包面向 Windows x64，发布在 [Releases 页面](https://github.com/zfeu/frondova/releases)。安装包命名为 `Frondova-<版本>-win-x64.exe`。当前为未签名的开发者预览，首次运行会触发Windows SmartScreen 提示，属预期行为（见 [SECURITY.md](../../SECURITY.md)）。

也可从源码运行：

```sh
corepack enable
pnpm install
pnpm run build
pnpm dsh web
```

## 2. 首次启动

桌面版：从开始菜单或安装目录启动「元多叶」，首次打开会进入主界面。

Web 版：`pnpm dsh web` 启动后会在终端打印访问地址（含一次性令牌），用浏览器打开即可。`dsh` 进程以启动目录作为默认文件系统位置；全新的 Web 界面在添加工作区之前不会选中任何工作区。

## 3. 选择工作区

点击**选择工作区**，添加你希望智能体操作的目录并选中它。选中之前，会话输入框不可用。智能体只能读写你授权的工作区，以及你显式授予的路径。

## 4. 配置模型

打开**设置 → 模型**。

- **DeepSeek**：在 DeepSeek 卡片填入 API Key 并保存，模型路由立即生效，无需重启。
- **第三方模型提供方**：点击**添加模型提供方**，选择内置的提供方（如 `anthropic`、`openai`、`moonshotai`、`zai` 等），填入密钥保存即可；也可配置 OpenAI 兼容的自托管网关。

密钥是只写的：保存后页面只显示脱敏预览，不回显明文。凭据保存在元多叶的数据目录中，设置项只保留对凭据的引用。

> DeepSeek 作为**外部模型服务名**出现在提供方列表里，是对服务的客观描述，不代表与 DeepSeek 存在隶属或背书关系。

## 5. 运行任务

新建会话并发送任务，例如：

> 总结这个仓库，并指出主要包。

智能体可以读取和编辑工作区文件、执行命令、委派子任务并维护计划；在需要审批的操作前，界面会按当前权限策略先征求你的确认。

## 6. 安装插件

元多叶的核心理念是「一切皆插件」：工具、技能、界面、MCP 接入都是插件提供的。第三方插件可独立安装、卸载、启用、停用，并在支持热更新的形态下即时生效。

在 Web 侧栏打开**插件**：

1. 在**实验性插件**下开启**自定义插件索引**（Custom plugin indexes）；
2. 页面出现**已安装**与**发现（Discover）**两个标签；
3. 在**发现**里添加索引源地址（一个 `index.json` 的 https 链接），浏览并安装其中的插件。

每个安装都会先显示来源与信任提示，确认后才进入常规安装流程（含兼容性与依赖检查）。内置插件（如插件管理器、加载器、网关等）是产品的组成部分，以只读卡片展示，不提供开关。

自己开发插件见 [插件开发指南](plugin-development.zh.md)。

## 7. 卸载

桌面版卸载会移除程序文件；默认同时清理元多叶的用户数据与更新缓存，并在完成页明示是否保留个人数据。选择保留时，程序移除但用户数据留存。

## 8. 数据与配置位置

- 用户数据根：`%APPDATA%\frondova`（桌面版）
- 引擎数据根：环境变量 `DSH_HOME` 指向的目录（默认在用户主目录下的引擎目录）
- 插件安装在对应 profile 目录下，由包管理器维护

## <a id="upstream-engine-docs"></a>引擎文档（上游）

以下文档描述**上游引擎**的行为与开发接口，归属上游项目，原样收录、随上游同步更新；元多叶不修改其内容。链接仅为技术参考，其中出现的 `DSH` 指引擎本身。

- [使用 Web 界面（上游）](../user/guide/index.zh.md)
- [配置模型（上游）](../user/guide/providers.zh.md)
- [插件索引与市场（上游）](../user/guide/plugin-market.zh.md)
- [网络代理（上游）](../user/guide/network-proxy.zh.md)
- [MCP 与记忆（上游）](../user/guide/mcp-memory.zh.md)
- [Python SDK（上游）](../user/guide/python-sdk.zh.md)
- [定时任务（上游）](../user/guide/schedule.zh.md)
- [公开部署（上游）](../user/guide/public-deployments.zh.md)
- [桌面卸载清理（上游）](../user/guide/desktop-uninstall-cleanup.zh.md)
- [开发者教程：第一个插件（上游）](../cordis-tutorial/index.zh.md)

## 9. 问题反馈

元多叶产品层的问题（安装、桌面行为、打包、文档）请提交到本仓库的 issue。引擎在**未修改的上游**中即可复现的问题，请提交给上游项目。安全漏洞请通过[SECURITY.md](../../SECURITY.md) 所述的私密渠道报告，不要开公开 issue。
