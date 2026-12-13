# 变更日志

本文件由 `product/release/changelog.mjs` 在发布时自动维护：每个版本一节，
按提交类型分组。版本号规则见 `VERSIONING.md`。

## 0.1.96（2026-12-13）

对比基数：`v0.1.95` → `v0.1.96`

### 修复

- **release**：Windows 安装包内置的更新通道与首发 nightly 一致，应用内「检查更新」可正常连通；稳定版（stable）仍按 7 天观察期后单独提升。
- **gates**：公开发布自检跳过 .NET 构建中间目录（`.build/`），避免本机构建残留中的绝对路径被误判为泄露。

### 已知边界

- Windows 二进制仍为 unsigned developer preview，首次运行会有 SmartScreen 提示。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 与 Windows 11 已验证。

## 0.1.95（2026-12-13）

对比基数：`v0.1.94` → `v0.1.95`

### 修复

- **release**：修正 Windows 安装包内置的更新通道，使其与首发的 nightly 通道一致，应用内「检查更新」可正常连通；稳定版（stable）仍按 7 天观察期后单独提升。

### 已知边界

- Windows 二进制仍为 unsigned developer preview，首次运行会有 SmartScreen 提示。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 与 Windows 11 已验证。

## 0.1.94（2026-12-13）

对比基数：`v0.1.93` → `v0.1.94`

### 修复

- **desktop**：安装器不再注入上游 0.3 目录安装器针对其自身卸载脚本（`UnSession`/`UnDirectoryOnly`/`un.FinishCleanup`/`UninstallNote` 未验证报告）的卸载改写——产品自绘卸载器（window-frame.dll 的原生数据清理）不使用这条路径，注入会让 makensis 报未知变量/未定义函数而中止。卸载器保留长路径处理，数据清理仍由原生 helper 完成。

### 已知边界

- Windows 二进制仍为 unsigned developer preview，首次运行会有 SmartScreen 提示。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 与 Windows 11 已验证。

## 0.1.93（2026-12-13）

对比基数：`v0.1.92` → `v0.1.93`

### 修复

- **desktop**：安装器补齐上游 0.3 目录安装器注入片段引用的 `UnSession` 变量声明（与 `UnDirectoryOnly` 一并），修复 Windows 安装包在 NSIS 编译阶段因「未知变量」警告被当作错误而构建失败的问题。产品自绘卸载器不使用 directory-only 模式，注入的跳转与提示分支不生效。

### 已知边界

- Windows 二进制仍为 unsigned developer preview，首次运行会有 SmartScreen 提示。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 与 Windows 11 已验证。

## 0.1.92（2026-12-13）

对比基数：`v0.1.91` → `v0.1.92`

### 修复

- **desktop**：安装器补齐上游 0.3 目录安装器注入片段引用的 `UnDirectoryOnly` 变量声明，修复 Windows 安装包在 NSIS 编译阶段因「未知变量」警告被当作错误而构建失败的问题（产品自绘卸载器不使用 directory-only 模式，该分支恒不生效）。

### 已知边界

- Windows 二进制仍为 unsigned developer preview，首次运行会有 SmartScreen 提示。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 与 Windows 11 已验证。

## 0.1.90（2026-12-13）

对比基数：`v0.1.89` → `v0.1.90`

本版将引擎同步到上游 `deepseek-harness` 0.3.0-rc.1（跨 0.2→0.3 大版本）。引擎能力随同步整体升级，产品层品牌与去化保持不变。

### 新增

- **engine**：同步引擎 0.3.0-rc.1，引入代码审阅页面、MCP/CLI 连接器管理（Linear、Notion、腾讯文档、飞书、企业微信、腾讯会议、钉钉）、Web 远程连接设置与设备配对、会话状态面板、会话已读/未读、DeepSeek 会话导入、语音输入与朗读、插件市场 Git 仓库来源、会话续跑、时间线、侧栏对话、IM 即时通讯等上游新能力。
- **desktop**：桌面壳跟进上游 0.3.0 的发布链路重构（新增独立的桌面发布包、develop 渠道与 Linux 目标支持）。

### 修复

- **desktop**：更新通道与官网发布源继续走产品自己的 `DOWNLOAD_PROD_ORIGIN`（部署方提供唯一真源），不回落上游域名。
- **deps**：跟随上游升级 undici 到 8.12.4；保留 ws 8.23.1、tar 8.0.5、vite 8.2.4、electron 44.11.5 等既有安全钉。
- **gates**：提交规范门禁排除同步 merge 引入的上游历史（只看产品第一父链）；公开面自检补齐上游测试夹具示例名；钉死台账登记上游新增覆盖。

### 已知边界

- Windows 二进制仍为 unsigned developer preview，首次运行会有 SmartScreen 提示。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 与 Windows 11 已验证。
- 产品不提供账号 onboarding：首启不弹出上游的账号欢迎页，工作区直接进入。
- 上游新能力中依赖官方账号/官方服务的部分（如官方账号登录、官方搜索）不随产品提供；其余引擎能力可用。

## 0.1.89（2026-12-11）

对比基数：`v0.1.87` → `v0.1.89`

### 新增

- **brand**：桌面、Web 与命令行等所有基于上游引擎的形态统一呈现元多叶品牌；出厂组合层关闭官方账号、官方搜索与遥测行。

### 修复

- **desktop**：文件历史在 inode 不可用时保留两段记录，避免丢失较早的历史。
- **desktop**：签名探针的编译预算收敛到阶段预算以内，超时以「编译超时」稳定暴露。
- **gates**：打包产物扫描不再重复计入解包副本，注释豁免只跳过纯注释行。
- **gates**：工作区卫生检查扩展到仓库外，开发目录残留会被拦下。
- **gates**：去化门禁对只含最小样例的产物不再误报语言缺失，且发布正文校验按版本自身 tag 取区间，复核旧版本不再被后续提交误判。
- **deps**：升级 protobufjs 到 7.6.6，修复两条上游披露的解析漏洞（无界递归、畸形输入跨边界解码）。
- **release**：stable 通道不再纳入含缺陷的构建，避免把有问题的版本推给稳定通道用户。
- **release**：下载页与发布正文移除维护者台账，只保留面向用户的内容。

### 已知边界

- Windows 二进制仍为 unsigned developer preview，首次运行会有 SmartScreen 提示。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 与 Windows 11 已验证。
- 0.1.88 因发布流水线的供应链门禁拦截未产出任何产物（无安装包、无 Release、无更新源上传）；0.1.89 已修复该依赖问题，本版为 0.1.87 之后的首个实际发布版本。

## 0.1.87（2026-12-07）

对比基数：`v0.1.86` → `v0.1.87`

### 修复

- **desktop**：应用内更新现在把新版本安装到正在运行的目录。此前更新器未把安装目录交给安装器，自定义安装路径（或隔离目录）的用户会在注册表旧路径得到第二份安装。
- **desktop**：回退后数据快照恢复失败时弹出原生错误对话框，可选择退出；不再只写控制台日志。
- **desktop**：被回退掉的故障版本独立持久化，中间版本手装不会再清除“暂不自动更新”的标记。
- **release**：stable 提升前校验 nightly feed 的 Ed25519 签名；签名缺失或无效时拒绝提升，stable 签名修复只从已认证 feed 重建，不再重签任意回读字节。
- **release**：Electron 更新适配层的版本资格检查按当前平台校验，并接入 Windows CI；Windows 记录更新到实际发布的 Electron 44.11.5。
- **gates**：改动完整性门禁支持带注释的 JSONC 配置（`tsconfig*.json`、`.oxlintrc*.json`），同时仍拒绝前导逗号与未闭合注释/字符串。

### 测试与 CI

- 新增 stable 候选选择纯函数与用例；产品层测试纳入 Host 类型检查与严格 lint。
- 新增 `desktop-suite`：在 Windows 上运行完整桌面测试清单，并以测试计数断言防止空跑。
- 新增每周日完整 coverage 门槛；失败自动开 issue，恢复后自动关闭。

### 已知边界

- 0.1.86 及更早的安装包不含安装落点修复；只有 0.1.87 起的版本才会装回正在运行的目录。
- 安装落点已在真机复验：隔离目录与含空格路径都能装回正在运行的目录，旧路径不会出现第二份安装。
- Windows 二进制仍为 unsigned developer preview。
- 平台支持范围不变：仅 Windows x64，Windows 10 22H2 已验证，Windows 11 尚未验证。

## 0.1.86（2026-12-06）

对比基数：`v0.1.85` → `v0.1.86`

### 修复

- **desktop**：新数据快照清单记录每个文件的 `path/size/sha256`；恢复前逐文件校验，缺失或被篡改时 fail-closed，保留 marker 与快照，不再静默恢复不完整数据。
- **desktop**：更新状态增加 `heldVersion`；回退后自动更新跳过故障版本时，品牌客户端显示可关闭、自动消失的提示条，说明“已回退，暂不自动更新到该版本”，不再只写控制台日志。
- **test**：快照正向/篡改/旧清单兼容、held 状态与更新协调器测试补齐。

### 已知边界

- 已发布的 0.1.83/0.1.82 二进制无法追溯修改；anti-loop 只对包含该修复的回退目标生效。
- 0.1.83 的 stable 晋升由代码级 hold 跳过；0.1.84–0.1.86 同样不含应用内更新安装落点修复（该修复首次出现在 0.1.87），因此一并 hold，稳定通道在 0.1.87 满 7 天后才前进。
- Windows 二进制仍为 unsigned developer preview。

## 0.1.85（2026-12-06）

对比基数：`v0.1.84` → `v0.1.85`

### 修复

- **desktop**：更新 feed 验签改为精确解析 `version:` 字段，不再用子串包含判断；缓存回退安装包改为流式 SHA-256，不再把约 300MB 整文件读入内存。
- **release**：stable 指针已等于目标版本时回读 `stable.yml` + `.sig` 验签，缺失或不匹配时重签修复，避免签名半写永久卡死。
- **release**：`--recompute` 必须验签 `versions.json`，并校验安装包文件名、SHA-256、releasedAt 与签名条目一致；stable 首次 seed 只认 404，5xx/权限错误失败闭合。
- **release**：stable hold 清单集中到单一来源，自动与手动提升共用；0.1.83 继续跳过，0.1.84 满 7 天后可自动晋升。
- **release**：GitHub Release 保留 30 个版本并检查删除失败；发布前提前校验 CHANGELOG 小节；发布正文使用人工确认的 CHANGELOG 小节。
- **ops**：上游检测工具错误不再被当成“无更新”，避免误关同步/来源告警；stable 提升的标签/查询错误失败闭合。

### 已知边界

- 已发布的 0.1.83/0.1.82 二进制无法追溯修改；anti-loop 只对包含该修复的回退目标生效。
- 0.1.83 的 stable 晋升由代码级 hold 跳过；0.1.84 满足 7 天门槛后进入 stable，0.1.85 再按同一门槛排队。
- Windows 二进制仍为 unsigned developer preview。
## 0.1.84（2026-12-06）

对比基数：`v0.1.83` → `v0.1.84`

### 修复

- **desktop**：回退安装器改带 `--updated --force-run`，修复“日志成功但版本未落地”的静默空转，并在安装成功后自动重开应用。
- **desktop**：等待安装器子进程的 spawn/error；异步启动失败返回 `launch-failed`，不再退出到无安装器状态。
- **desktop**：数据快照改为 Host 停止后创建，避免活跃 SQLite/WAL 的撕裂副本；损坏的恢复状态自动备份并重写。
- **release**：stable 提升改为失败闭合：blocker 标签或查询缺失即失败；只有 404 视为 stable 未初始化；先签名再写 stable 元数据；首次 seed 同时写 `.sig`；postflight 校验 stable 签名。
- **release**：stable 手动触发默认 dry-run；同步完成通知与阻塞标签分离；手动 stable 回滚必须设置 `STABLE_PROMOTION_HOLD`。
- **ops**：上游检测工具错误不再被当成“无更新”，避免误关同步/来源告警。
- **docs**：重录 README 翻译配对。

### 已知边界

- 已发布的 0.1.83/0.1.82 二进制无法追溯修改；anti-loop 只对包含该修复的回退目标生效。
- 0.1.83 的 stable 晋升由代码级 hold 跳过；0.1.84 已通过真机 0.1.84→0.1.83/0.1.82 回退与自动重开验收，仍需满 7 天门槛后自动晋升 stable。

## 0.1.83（2026-12-05）

对比基数：`0.1.82（0668860）` → `v0.1.83`

### 修复

- **release**：verify all published metadata signatures
- **release**：reject invalid SBOM license input
- **release**：unify release body and carry SBOM licenses
- **desktop**：classify asar and rimraf patches as build-host only (#4)
- **deps**：remove glob 7 from the dependency tree (#3)

## 0.1.82（2026-12-03）

对比基数：`v0.1.81` → `v0.1.82`

### 修复

- **security**：公开源码当前树清除真实个人目录路径（冻结笔记、postmortem、持久化测试夹具）
- **gates**：audit-deep 个人路径检测覆盖 Markdown 反引号路径并加入检测器自检；冻结档案采用精确封印例外
- **quality**：全仓 lint 清零（修复既有 18 项；无行为变化）
- **docs**：重录 README/CONTRIBUTING/desktop README 双语 sidecar，修正中文 README 的 CONTRIBUTING 链接

### 发布后运维

- **release**：在无外部用户阶段使用 `--allow-immature` 将 stable 更新指针提升到 0.1.82（记录 7 天门槛例外）；提升的是同一份已构建字节，未重建。
- **release**：CNB 历史资产清理为仅 0.1.82（安装包+blockmap、nightly/stable 及签名、SHA256SUMS、SBOM、BUILD-INFO、versions.json、rollout 及签名）；旧版本下载已移除。

## 0.1.81（2026-12-03）

对比基数：`v0.1.80` → `v0.1.81`

### 修复

- **public**：公开门面与产物卫生闭环

## 0.1.80（2026-12-02）

对比基数：`v0.1.71` → `v0.1.80`

### 新增

- **brand**：露出面台账扩到 14 通道（自动 11 / 人工 3），acceptedHits 绑定可达性守卫，新增运行时日志、发布对外文案与仓库元数据品牌扫描

### 修复

- **installer**：安装时注册 URL 协议、卸载时清理；smoke 断言 PE 元数据/注册表/协议，并轮询异步卸载清理
- **deps**：tar 8.0.5 修复 16 条供应链公告，生产依赖树 0 公告
- **market**：适配 tar 8 pull 解析 API（显式 gunzip + 输出上限）
- **experimental**：命名空间 z.ZodType 规避 Typert 别名解析失败
- **typert**：外部类型无 declaration 时回退为 bare module 目标
- **release**：Typert 瞬态失败串行重试并在重试前重链依赖

## 0.1.71（2026-12-01）

对比基数：`v0.1.70` → `v0.1.71`

### 修复

- **desktop**：无策略配置时返回非阻塞 mandatory 状态，消除启动日志错误

## 0.1.70（2026-12-01）

对比基数：`v0.1.68` → `v0.1.70`

### 修复

- **deps**：修复 ws/minimatch 新供应链公告（ws 8.23.1、minimatch 11.0.10）
- **brand**：DSH_WEB_URL 描述去掉上游名并补 Web profile 种子单测

## 0.1.68（2026-12-01）

对比基数：`v0.1.66` → `v0.1.68`

### 新增

- **cli**：随附 CLI 的 Web 入口产品化

### 修复

- **gates**：登记 cli-web 自动化扫描通道（门禁台账闭环）

## 0.1.66（2026-12-01）

对比基数：`v0.1.65` → `v0.1.66`

### 修复

- **brand**：健康确认不再依赖更新检查，离线不再误报回退

## 0.1.65（2026-12-01）

对比基数：`v0.1.64` → `v0.1.65`

### 新增

- **desktop**：支持 --user-data-dir 覆盖用户数据目录

## 0.1.64（2026-12-01）

对比基数：`v0.1.62` → `v0.1.64`

### 修复

- **brand**：浏览器半边改为构建期常量+typeof 守卫，禁止 process.*；门禁三新增进程引用检查（修复 0.1.62/0.1.63 品牌插件崩溃回潮）
- **update**：回退数据恢复加版本守卫——仅当程序确实回退到目标旧版时才恢复快照，避免安装器启动失败后仅回数据

## 0.1.63（2026-12-01）

对比基数：`v0.1.62` → `v0.1.63`

### 修复

- **update**：回退数据恢复加版本守卫——仅当程序确实回退到目标旧版时才恢复快照，避免安装器启动失败后仅回数据

## 0.1.62（2026-12-01）

对比基数：`v0.1.61` → `v0.1.62`

### 新增

- **update**：本机恢复日志（脱敏/轮转）与回退演练清单；接入启动/快照/灰度/回退事件
- **update**：签名静态灰度/开关——rollout 配置验签+本地匿名分桶+kill switch；配置异常 fail-safe
- **update**：启动失败恢复（连续启动计数+崩溃环原生对话框：恢复快照并回退上一版）；8 语言
- **update**：安装前数据快照与回退原子恢复（程序+数据一起回到上一版）；失败中止安装

## 0.1.61（2026-12-01）

对比基数：`v0.1.60` → `v0.1.61`

### 修复

- **release**：versions.json 纳入 CNB 恒定资产白名单（此前仅 GitHub 收到）

## 0.1.60（2026-12-01）

对比基数：`v0.1.59` → `v0.1.60`

### 修复

- **release**：versions.json 纳入交付与 SHA256SUMS（回退清单此前未随批发布）

## 0.1.59（2026-12-01）

对比基数：`v0.1.58` → `v0.1.59`

### 新增

- **update**：更新后健康确认与一键回退——插件横幅+壳层受控执行器+签名历史清单；渲染进程不传版本/URL/授权

### 修复

- **deps**：cross-spawn 7.0.6→7.1.2（GHSA-ghv9-86vm-4v8m Windows 批处理命令注入）；版本线覆盖+钉死

## 0.1.58（2026-12-01）

对比基数：`v0.1.57` → `v0.1.58`

### 新增

- **ci**：心跳看守扩展至周期任务（巡检/周检/提升）；复用 sync-heartbeat 决策器，失联开 issue、恢复自动关闭、工具故障才红
- **ci**：周期体检/豁免复核迁移云端（frondova-checkup）；run-all 无产物显式跳过；退役本地计划任务
- **sync**：同步成功通知 + 合并后补跑 main 门禁（GITHUB_TOKEN 合并不触发工作流）
- **ci**：同步监控重构为流水线心跳看守——去重复预演/提醒；sync-heartbeat 决策器+6 态单测
- **sync**：干净同步全自动——构建级验证全绿后自动合并（基线推进+smoke+21 门禁），异常红+issue
- **sync**：每日预演改为最新 rc/stable tag（master 仅手动 dry-run）；记录真机更新验收通过
- **gates**：交付包路径门禁覆盖 pnpm store 与 CI runner 路径形态
- **release**：本地交付镜像同步——CI 版本回落到 frondova-release 并按 SHA256SUMS/BUILD-INFO 校验
- **audit**：audit-deep 深度审计矩阵——历次审计角度固化为一条命令（重大操作后/公开前/每季度）
- **gates**：verify-secrets 增加产品层盘符绝对路径扫描（防硬编码路径回潮）
- **hooks**：pre-push 快进守卫——包装层+job 双保险（含自愈），main 非快进与发布 tag 移动/删除默认拒绝
- **gates**：verify-overrides 覆盖纪律门禁（登记+范围化，0.1.55 教训结构化）

### 修复

- **gates**：产物路径门禁的 pnpm store 线索改为路径形态（裸 .pnpm-store 是上游合法文案，会误报发布产物）；正负向均已验证
- **ci**：build-product 补建产品层包（brand 浏览器半边）；周检全新检出不再缺 lib/client.js
- **tooling**：corepack 定位单一真源（托管 runner 无本机 node_modules 布局）；修复云端周检根构建
- **ci**：周检先跑根构建（构建组合/闭包门禁需要 lib 产物，全新检出必构建）
- **comments**：清理已废弃的每日预演/提醒语义残留（watch 已为心跳看守）
- **ci**：告警状态机边界——检测未完成时不得误关/误开（always+空输出漏洞）
- **ci**：上游同步告警 issue 在状态恢复后自动关闭（冲突/校验失败）
- **paths**：产品层移除硬编码本机路径——git 解析收敛到单一真源（环境变量拼装候选）
- **gates**：提交消息禁止携带本机绝对路径（收口最后一个隐性泄露通道）
- **ci**：审计门禁 corepack 可移植性（托管 runner 路径）+ 预演告警 issue 清零自动关闭
- **hooks**：pre-push 完全由包装层接管（lefthook 空文件集跳过与同步覆盖的实测修复）

## 0.1.57（2026-11-29）

对比基数：`v0.1.56` → `v0.1.57`

（本版无提交级变更记录：仅版本号推进。）

## 0.1.56（2026-11-29）

对比基数：`v0.1.55` → `v0.1.56`

### 修复

- **deps**：供应链第二轮按版本线修复（vite 6/8 分线、minimatch 9/10 线）

## 0.1.55（2026-11-29）

对比基数：`v0.1.54` → `v0.1.55`

### 修复

- **gates**：verify-audit 绕过本机代理并加公告源活性探针（防本地假绿）
- **deps**：供应链第二轮——批量公告 23 条升级到修复版并钉死

## 0.1.54（2026-11-29）

对比基数：`v0.1.53` → `v0.1.54`

### 修复

- **gates**：历史重写后 commit-policy 的 enforceAfter 指向等价新提交
- **gate**：verify-secrets 去通用用户名/home 检查（修 CI 误报 358 处）
- **ci**：上游来源校验失败必须告警（不再静默跳过）

## 0.1.53（2026-11-29）

对比基数：`v0.1.52` → `v0.1.53`

### 修复

- **inspector**：devtools 构建不泄露构建机路径

## 0.1.52（2026-11-29）

对比基数：`v0.1.51` → `v0.1.52`

### 新增

- **ui-plugin-inventory**：插件清单分组标题更名「已停用的插件」(8 语言)
- **desktop**：本地脱敏更新日志（默认写 logs/update.log）

### 修复

- **desktop**：update-failure-log 规格在 noUncheckedIndexedAccess 下的类型错误

## 0.1.49（2026-11-27）

对比基数：`v0.1.48` → `v0.1.49`

### 修复

- **gate**：安装器 smoke 必须早于 CNB 上传
- **release**：缓存刷新诊断包含生产 origin
- **release**：生产发布链路传递更新源 origin

### 测试

- **desktop**：补齐启动测试的 app.getName mock
- **release**：发布前非交互验证安装器与构建时间戳

## 0.1.48（2026-11-27）

对比基数：`v0.1.47` → `v0.1.48`

### 修复

- **package**：清理 ASAR 非运行时源码与开发文档

### 杂项

- **release**：0.1.48
- **ci**：固定发布 runner 与压缩参数并记录 ASAR 上游策略

## 0.1.47（2026-11-26）

对比基数：`v0.1.46` → `v0.1.47`

### 修复

- **build**：unsigned Windows 预览跳过强制更新策略
- **build**：裁剪跨架构 ConPTY 源码
- **desktop**：启动清理过期更新缓存
- **installer**：安装目录 ACL 仅收紧根目录并验证可读
- **build**：unsigned 构建省略强制更新策略与占位 origin
- **ci**：main 非快进/强推让远端门禁变红（Free 计划检测层）

### 文档

- **product**：记录 0.1.47 构建期策略校验缺口
- **release**：0.1.47 变更日志
- **product**：同步更新源台账、ACL 与打包卫生说明
- **release**：补齐 0.1.46 变更日志的发布前检查条目

### 杂项

- **release**：0.1.47

## 0.1.46（2026-11-26）

对比基数：`v0.1.45` → `v0.1.46`

### 修复

- **release**：preflight 提示区分交付渠道与更新 feed
- **gates**：CI 缺少仓库外 START-HERE 时快速门禁清单跳过检查
- **gates**：文档/完整性/依赖与发布分支一致性加固
- **release**：stable seed、7 天提升与更新源 fail-closed
- **product**：预设 persona 遮蔽会话身份与品牌台账门禁
- **ci**：CNB make_latest 字段修正、本地预演阻止 blobless、CLI 帮助检查重试
- **sync**：预演工具错误不再抛栈、上游镜像直连官方仓库、跟踪 issue 滚动更新

### 文档

- **runbook**：记录 v0.1.42 历史缺口、本地保留策略与预演位置
- **allowlist**：安装器目录与打包脚本的理由写明实际改动面

### 杂项

- **release**：0.1.46

## 0.1.45（2026-11-25）

对比基数：`v0.1.44` → `v0.1.45`

### 修复

- **gates**：文档生成物与台账准确性——新增文档一致性门禁（十六）

### 文档

- **product**：门禁十六、安全补丁通道与上游门禁取舍写进交接文档

### 杂项

- **release**：0.1.45

## 0.1.44（2026-11-25）

对比基数：`v0.1.43` → `v0.1.44`

### 新增

- **gates**：偏离台账加类别与可删条件——把"少碰上游"变成门禁事实
- **update**：更新通道改为提升制——stable 渠道不再 404
- **release**：发布检查可执行化——preflight 与 postflight
- **release**：一版一构建硬约束与提交规范门禁
- **release**：发布说明与变更日志——补齐大厂级发布纪律
- **release**：版本保留改为大厂级——GitHub 10 版 + CNB 20 版自动清理

### 修复

- **docs**：清除活文档与代码里写死的门禁计数，并把扫描扩到全部活文档

### 重构

- **composition**：会话身份开场白改由组合层接管——回退 system-prompt 核心包改动

### 文档

- **release**：澄清交付渠道与更新渠道，补提升门槛的无外部用户例外
- **status**：状态速览给出完整发版顺序

### 杂项

- **release**：0.1.44

## 0.1.43（2026-11-24）

对比基数：`v0.1.41` → `v0.1.43`

### 新增

- **release**：版本保留改为大厂级——CNB 保留 300 版（更新源与完整历史）、GitHub 保留 10 版（下载镜像），旧附件自动清理
- **update**：接通 CNB 更新源，应用内自动更新正式启用
- **update**：更新源去化并与签名解耦，新增 verify-update-feed 门禁

### 文档

- **runbook**：更新源选型定案——保持 CNB 免费方案
- **handoff**：铁律一补'除去化不动上游'与构建期例外纪律

### 测试

- **ci**：CNB 可达性探针转为常驻手动诊断
- **ci**：临时探针——验证境外 runner 能否访问 CNB API 与下载域名

### 杂项

- **release**：0.1.43
- **release**：0.1.42

## 0.1.41（2026-11-24）

早期版本：本文件自记录起点之后完整维护；此版之前没有可计算的对比 tag，
变更线索见内部维护笔记与 `git log`。

## 0.1.40（2026-11-24）

早期版本：本文件自记录起点之后完整维护；此版之前没有可计算的对比 tag，
变更线索见内部维护笔记与 `git log`。
