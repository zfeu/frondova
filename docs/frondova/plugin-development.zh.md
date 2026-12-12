# 元多叶插件开发指南（Plugin Development）

[English](plugin-development.md) | 中文

本指南说明如何为元多叶（Frondova）开发一个**可分发的独立插件**：它由用户独立安装、卸载、启用、停用，并出现在插件面板中，而不是内置进产品的静态卡片。

元多叶的插件运行时、加载器与包格式与上游 DSH 引擎一致（原生、未分叉）；本指南只补充**元多叶这一层**的命名、打包与发布约定。引擎级的插件原理（`apply(ctx)`、生命周期、服务、事件、配置）见文末[引擎文档](#engine-docs)，那里是权威技术参考。

## 1. 两种插件，先分清

| | 内置插件 | 独立插件（本指南的对象） |
|---|---|---|
| 来源 | 随安装包提供 | 用户从 npm / Git 安装 |
| 插件面板 | 只读卡片，无开关 | 有启用/停用开关 |
| 安装/卸载 | 不可 | 可 |
| 热更新 | 否 | 是（支持的形态下即时生效） |

内置插件是产品组成部分（插件管理器、加载器、网关、Web 服务、工具注册表等），由产品维护，不对外开放开发。**你开发的是独立插件。**

## 2. 插件是什么

一个 Cordis 插件就是一个模块，具名导出 `apply` 函数，Cordis 加载时用**上下文** `ctx` 调用它，插件通过 `ctx` 注册它贡献的一切（工具、服务、事件、命令、界面等）。注册是副作用，卸载时自动撤销。

```ts
import type { Context } from '@deepseek-ai/cordis'

export const name = 'hello'
export function apply(ctx: Context) {
  console.log('hello from my first plugin')
}
```

`name` 是可选的展示元数据，用于诊断信息里标识该插件。

## 3. 注册一个工具（最小可用示例）

工具是智能体可调用的能力。下面注册一个 `greet` 工具：

```ts
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'

export const name = 'greet-tool'
export const inject = ['tools']

export function apply(ctx: Context) {
  ctx.tools.register(defineTool({
    name: 'greet',
    description: 'Greet the named person.',
    parameters: {
      name: { type: 'string', required: true, description: 'Who to greet' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      return `Hello, ${args.name}!`
    },
  }))
}
```

`inject = ['tools']` 声明依赖 `tools` 服务：Cordis 会等该服务就绪后再调用 `apply`。

## 4. 做成可分发的 bundle

独立插件必须是一个 **npm 包**，并在 `package.json` 里声明它是 bundle：

```json
{
  "name": "@your-scope/dsh-plugin-greet",
  "version": "0.1.0",
  "type": "module",
  "main": "index.js",
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" }
  }
}
```

`cordis.patch.yml` 声明这个 bundle 往 profile 里注入哪些插件行：

```yaml
- insert:
    - id: greet-tool
      name: '@your-scope/dsh-plugin-greet'
```

要点：

- **两种 manifest 不能混**：`dsh.bundle`（本包是 bundle，带 patch）与 `dsh.profile`（本包是 profile，列出要组合的 bundle）是不同角色，一个 `package.json` 只声明其一。
- **图标与本地化**：可提供 `icon`（`package.json` 的 `icon` 字段）与 `locale/*.json` 的`meta.title` / `meta.description`，供插件面板与市场展示。多语言标题与描述会让插件在更多用户那里可读。

## 5. 命名与归属约定

- 自有插件使用 `@frondova/*` 或你自己的 npm scope；不要占用上游 `@deepseek-ai/*` 命名空间。
- 插件**标识符**（包名、插件 ID、配置键、协议路由）是兼容契约，一经发布不改名；需要新名字就新增，不要重命名已有契约。
- 插件不得改写上游引擎或插件运行时；能力通过 `ctx` 的 seam（接口点）注册，而不是改核心。

## 6. 本地验证

开发期可在本地 profile 中安装并启用你的插件，观察插件面板与运行效果：

```sh
dsh plugin --profile <your-profile> add <plugin path or name>
```

`dsh plugin` 是包管理转发器：它初始化基于核心的 profile，并把已安装的 bundle 声明与`dsh.profile.bundles` 对齐。启用/停用写入 profile 的 `cordis.patch.yml` 的 `disabled`，有热更新时立即生效，否则重启后生效。

## 7. 发布与进入市场

1. **发布到 npm**（推荐）或放在 Git 仓库（用 release tag 固定版本）。
2. 把插件加入一个**市场索引**：市场索引是一个静态 `index.json`，列出可安装 bundle 的标题、图标、作者、版本与兼容性。可用本仓库的生成器从一份源列表生成：

   ```sh
   node apps/plugin-market-generator/src/bin.ts --input plugins.txt --output site/index.json --title "Your Market"
   ```

3. 把 `index.json` 与其图标文件托管到任意静态主机（https）。
4. 用户在元多叶**插件 → 发现**里添加该索引地址，即可浏览并安装。

索引格式（字段、版本、兼容性 `engines.dsh` 等）见引擎文档[插件索引与市场（上游）](../user/guide/plugin-market.zh.md)。

## 8. 兼容性

插件通过 `engines.dsh` 声明它兼容的引擎版本区间，例如 `">=0.2.0 <0.3.0"`。安装流程会据此评估兼容性，不兼容的版本不会安装。跟随引擎版本发布插件更新，避免长期滞后。

## <a id="engine-docs"></a>引擎文档（上游）

以下为上游引擎的插件开发权威文档，原样收录、随上游同步更新，元多叶不修改其内容；其中 `DSH` 指引擎本身。建议按顺序阅读：

- [开发者教程索引（上游）](../cordis-tutorial/index.zh.md)
- [第一个插件（上游）](../user/develop/basic/index.zh.md)
- [插件配置（上游）](../user/develop/basic/config.zh.md)
- [注册工具（上游）](../user/develop/basic/tool.zh.md)
- [打包与安装插件（上游）](../user/develop/basic/publish.zh.md)
- [框架：服务（上游）](../user/develop/framework/service.zh.md)
- [框架：事件（上游）](../user/develop/framework/events.zh.md)
- [实践：LLM 适配器（上游）](../user/develop/practice/llm-adapter.zh.md)
- [实践：动态 Cordis（上游）](../user/develop/practice/dynamic-cordis.zh.md)
- [Cordis 入门（上游）](../cordis-primer.zh.md)
- [插件兼容契约（元多叶）](../../product/docs/plugin-compatibility.md)
