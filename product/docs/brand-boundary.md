# 品牌边界规范（Brand Boundary）

本文件是「元多叶 / Frondova」自有品牌产品的去化与原生边界唯一判据。它回答三个问题：
**什么必须去化、什么必须保持上游原生、什么必须原样保留。** 任何人（包括后续接手的
AI）在改动产品露出面、插件或上游文件之前，先按本文件分类，再动手。

- 责任人：`frondova-product`
- 复核日期：2027-05-24
- 配套台账：`product/gates/brand-surfaces.json`（露出面通道）、`product/gates/identifiers.json`（标识符锚点）
- 配套门禁：`verify-product`（去化扫描）、`verify-identifiers`（冻结 canary）、`verify-allowlist`（偏离台账）

## 1. 三层模型

| 层 | 内容 | 处理 | 归属 |
|---|---|---|---|
| 归因层 | LICENSE、源码版权头、THIRD_PARTY_NOTICES、vendor 许可、上游来源链接 | **原样保留** | 法律义务，不可去化 |
| 露出层 | 用户能看到、读到、默认连得上的一切：界面、安装器、日志、通知、技能、预设、网络默认值 | **必须去化** | 自有品牌产品 |
| 标识符层 | 包名、CLI 命令、协议路由、配置键、存储格式、插件 ID、环境变量 | **必须原生** | 上游兼容契约 |

三层各管各的：去化只动露出层的字符串与资源；标识符层改名会同时打穿上游同步、
插件生态、用户数据与升级路径，代价不是线性而是乘法。

## 2. 必须去化（露出面）

判定标准：**用户看得见、读得到、默认连得上**。处理方式只允许改字符串与资源，
不允许改逻辑、协议或标识符。

| 通道 | 内容 | 扫描方式 | 状态 |
|---|---|---|---|
| 打包文本 | 散装 resources、asar 内 node_modules 之外的文本 | `verify-product:tier1` | 自动 |
| 打包 UI | `client-ui-*/lib`、`web-app`、插件 `locale/` 资源 | `verify-product:uiSurface` | 自动 |
| 原生二进制 | 随包交付的 CUA helper、animator 与 `asar.unpacked`/`resources` 下的可执行文件 | `verify-product:nativeBinaries` | 自动 |
| 网络与命名默认值 | 更新地址、占位标题、产物前缀 | `verify-product:forbid` | 自动 |
| 网络 User-Agent | `web_fetch` 请求头不得携带上游品牌/仓库地址 | `verify-build:network` | 自动 |
| 出厂组合 | 官方账号/模型/搜索/遥测/开发者上下文行必须关闭 | `verify-runtime:composition` | 自动 |
| 技能与预设 | 随 agent-preset 进入会话上下文的技能、预设描述 | `runtime-file-policy` 排除 + 发布前抽样复核 | 人工 |
| 安装器/卸载器 | 界面、完成页、注册表身份、文件关联、快捷方式 | 安装冒烟 + 截图 | 人工 |
| 运行状态 | 状态指示器、LOGO 动画、会话自述、思考态 | CDP 同帧 A/B | 人工 |
| 日志/错误/通知 | 主进程与渲染进程日志、错误对话框、桌面通知 | 日志抽样扫描 | 人工 |
| 文档与法务 | 归因必须保留；产品介绍不得出现上游产品名 | 发布前文档复核 | 人工 |
| 自动更新 feed | 更新地址、通道元数据与生产更新源 | `verify-update-feed`（origin/通道/占位域名） | 已接入 CNB（unsigned 预览不携带强制更新策略） |

规则：

1. 新增任何露出面（新窗口、新通知、新技能、新网络默认值），必须先在
   `brand-surfaces.json` 登记通道、扫描方式、责任人、复核日期，否则视为治理缺口。
2. 自动通道必须映射到已登记扫描器；人工通道在发布检查单中复核；待接入通道
   （如更新源）在接入前不得对外宣称已完成。
3. 去化命中分两类：可达面必须修；确证不可达的惰性文案才可进 `acceptedHits`，
   并带理由、责任人、复核日期。到期未复核即失败。
4. 形态总账：上游提供 5 个 profile（`web`/`headless`/`sdk`/`acp`/`sdk-minimal`）加 1 个
   桌面壳，共 6 种可启动形态。产品化其中 5 种：桌面、web、headless、sdk、acp——它们注入
   `@frondova/dsh-composition`（UI 形态再加 `@frondova/dsh-brand`），会话身份与会话可见的
   官方行随之去化。`sdk-minimal` 是刻意保留的中性极简 SDK 示例：不挂载 `dsh-base`，身份由
   SDK 调用方经 `DSH_SYSTEM_PROMPT` 定制，产品层不注入它；它必须保持中性（不出现上游完整
   品牌名、也不出现产品身份），由 `verify-runtime` 断言锁定。把它纳入产品化或让它回潮上游
   品牌都会让该门禁失败。

## 3. 必须原生（标识符冻结）

判定标准：**代码用来跑、协议用来通、数据用来存、许可证要求留**。以下标识符
禁止改名、禁止自有化；只能新增自有命名空间。

| 类别 | 例子 | 锚点 |
|---|---|---|
| 上游包名 | `@deepseek-ai/dsh`、`@deepseek-ai/dsh-desktop`、`@deepseek-ai/cordis` | `identifiers.json` |
| CLI 命令 | `dsh`（bin 指向 `lib/bin.js`） | `cli-bin-dsh` |
| 协议路由 | `/api/plugin-manager/detail-file` | `plugin-detail-route` |
| 配置文件名 | `cordis.yml` | `engine-config-filename` |
| 引擎环境变量 | `DSH_HOME` | `engine-home-env` |
| 插件/包作用域 | `@deepseek-ai/*` | `official-bundles-import` |

`identifiers.json` 共 9 个锚点，覆盖上表每类契约；新增合约类标识符时同步加锚点。

允许的加法（不产生上游偏离）：

- 自有包作用域：`@frondova/*`
- 应用身份：`com.frondova.desktop`
- 数据根：`%APPDATA%\frondova\home`
- 自有环境变量：`FRONDOVA_*`
- 自有插件/预设 ID：`frondova-*` 命名空间

禁止的做法：

- 把 `@deepseek-ai/*` 批量替换成 `@frondova/*`
- 把 `dsh` 命令改名（最多新增别名，原名保留）
- 改协议路由、配置键、存储格式来“看起来更像自己的产品”
- 改写或 fork 上游插件运行时、加载器、插件管理逻辑
- 复制上游插件代码再改一份（这是分叉，不是插件化）

**唯一插件侧改动（去化防回潮）**：`packages/boot/plugin-manager/src/index.ts` 的
`PRODUCT_PROTECTED_BUNDLES`（2 行）把 `@frondova/dsh-composition` 与
`@frondova/dsh-brand` 并入上游已有的 `management-required` 闸口，防止用户在插件面板
禁用组合层后官方账号/模型/遥测行回潮。它复用上游既有机制、不改变插件语义、不构成
fork；移除会重新打开品牌泄漏洞，因此保留并在 allowlist 登记。除此之外，插件运行时、
加载器、插件管理逻辑保持上游原生。插件面板的文案与已停用的插件分组属于露出层展示，
不是插件运行时；相关偏离同样在 allowlist 逐条登记。插件兼容边界见
`docs/plugin-compatibility.md`。

## 4. 必须保留（归因）

去化不能去归因。以下内容原样保留，不参与禁用词扫描：

- `LICENSE`（MIT）与源码版权头
- `THIRD_PARTY_NOTICES.md` 及 vendor 目录内的许可文件
- 第三方依赖清单、补丁记录、LibreOffice/Chromium 等组件的许可与 NOTICE
- 文档中说明“基于上游基线”的来源链接

产品可以在露出层自称 Frondova / 元多叶，但法律文件必须继续承认上游版权。

## 5. 一句话判定

> **用户看得见、读得到、默认连得上的 → 去化；代码用来跑、协议用来通、
> 许可证要求留的 → 原生。**

边界案例：

- DeepSeek 作为**外部模型服务名**出现在用户自行配置的 provider 列表里，是事实描述，
  不是品牌泄漏；但出厂默认不启用、不作为官方账号、标签要中性化。
- 上游包内部的注释、JSDoc、node_modules 依赖清单不是露出面，不做去化。
- 用户自己安装的第三方插件显示其自身名称，属于用户内容，不是产品露出面。

## 6. 豁免治理

所有豁免都必须有责任人与复核日期，到期未复核即门禁失败：

| 台账 | 字段 | 周期 |
|---|---|---|
| `allowlist.json` | `path / reason / upstreamStatus / owner / reviewBy / category / removalCondition`（安全补丁另带 `securityPatch`） | `pending` 3 个月；`inappropriate` 6 个月 |
| `product-policy.json` 的 `acceptedHits` | `prefix / rule / reason / owner / reviewBy`（prefix 必须是具体文件路径，不接受目录） | 6 个月 |
| `brand-surfaces.json` | `id / description / scan / owner / status / reviewBy` | 6 个月；`pending` 3 个月 |

到期处理：重新复核后更新 `reviewBy`；不再需要则删除条目并还原上游实现。
云端 `frondova-checkup` 的周检与月度 `waivers` 任务提前暴露到期项。

`acceptedHits` 的 prefix 按文件全路径精确匹配：上游改名后旧条目不再命中，
新路径的命中直接算未登记违规（fail-closed）；文件仍在扫描面内却已无命中时，
门禁打印「陈旧豁免」，供维护者按 removalCondition 删除。

### 6.1 安全补丁通道

`securityPatch: true` 是独立通道（不计入去化统计），只收「保护本产品用户」的最小补丁：

- 必须带测试，且测试随补丁一起删除；
- `removalCondition` 必须指向上游的具体版本或能力（例如「上游 undici >= 8.12.2」），
  **不得自指**（「随某补丁一并删除」会被门禁拒绝）；
- 每次同步由 `sync-rehearse` 单独核对冲突面；上游满足条件即删除并移除标记。

当前三条：CSP（上游无 CSP）、Electron 非媒体权限白名单（上游默认放行）、依赖钉死
（undici / @modelcontextprotocol/client）。

## 7. 变更流程

1. **分类**：这次改动属于露出层、标识符层还是归因层？
2. **露出层**：只改字符串/资源；新增通道先登记 `brand-surfaces.json`；可达面必须修。
3. **标识符层**：不改；需要新名字就新增 `@frondova/*` 或 `FRONDOVA_*` 命名空间。
4. **偏离上游**：在 `allowlist.json` 增加条目，写清 reason、upstreamStatus、owner、reviewBy。
5. **插件**：只允许去化相关改动；运行时/加载器/管理逻辑保持上游原生。
6. **验证**：`node product/gates/run-all.mjs --artifact <产物>` 全绿；发布流水线同样
   强制执行，失败即停。
7. **发布**：Release 附带品牌验收摘要（扫描覆盖、命中、豁免、复核日期）。

## 8. 验收标准

一次发布只有同时满足以下六条，才算“去化闭环”：

1. 产物无未登记的上游品牌命中（`verify-product` 通过）
2. 标识符锚点全部在位（`verify-identifiers` 通过）
3. 露出面通道全部登记，自动通道有扫描器、人工通道有复核记录
4. 没有过期豁免（allowlist / acceptedHits / brand-surfaces 均未到期）
5. 归因文件完整（LICENSE、THIRD_PARTY_NOTICES、vendor 许可）
6. Release 附带品牌验收摘要、SBOM 与 SHA256SUMS

## 9. 上游同步时重看什么

- 新增或改名的 UI 包、locale 资源、插件 meta
- 新增技能/预设是否随 agent-preset 进入会话上下文
- 新增网络默认值、更新地址、遥测端点
- 新增运行状态文案、动画资源、加载提示
- 安装器/卸载器新增页面或保留提示
- 新增包名、协议路由、配置键、环境变量（更新 `identifiers.json` 锚点）
- 预设 persona 是否新增/改文案（`verify-build` 检查上游品牌与 `{{model}}` 占位）
- 上游是否修复了我们 `pending` 的偏离（修复后撤条目）
- 生成物是否 stale：`verify-docsync`（门禁十六）跑配置/Cordis/事件图/客户端/依赖/CLI 帮助的 `--check` 与文档约定

## 10. 术语

- **分叉（fork）**：从上游复制后独立演化、不再以上游为真源、无法持续合并同步的变体。判定依据是同步关系（基线是否跟随上游、偏离是否受控、合并是否持续可行），不是 git 提交图是否同源，也不是平台上的 fork 标记。
- **下游发行版（downstream distribution）**：共享上游提交历史、以上游 tag 为唯一基线、偏离只存在于 allowlist 登记路径、以合并方式持续同步的产品形态。本项目属于此类，不是分叉。
- **同步基线**：`product/version.json` 的 `upstream.tag` 与 `upstream.commit`；同步预演、合并与门禁均以它为准，不追 `master`。
- **去化**：移除产品露出层的上游品牌名、官方入口与默认网络地址，不删功能、不去归因。
- **原生**：上游代码、插件运行时、协议与标识符保持原样，可被上游同步覆盖。
- **归因**：法律要求的版权与许可说明，必须保留。
- **偏离**：对上游文件的任何修改或新增自有文件；必须进 allowlist 并带理由。
- **豁免**：已接受但暂不修复的品牌命中；必须有责任人、理由、复核日期。
- **露出面**：用户能看到、读到、默认连得上的产品表面。
- **标识符**：代码、协议、数据与兼容性依赖的名字，不是用户可见文案。
- **通道**：一类露出面的扫描/复核入口，登记在 `brand-surfaces.json`。

**术语纪律（规范性）**：项目性质按上述定义判定，不看 git 提交图或平台标记；活文档与发布材料统一使用「下游发行版（非分叉）」，不得使用省略定义的「不是 fork」「非 fork」等绝对句。git 历史与上游同源是合并同步的必要载体，不构成分叉。
