/**
 * 产品品牌名（用户可见层）。
 *
 * 三层品牌策略（见产品层说明）：产品链经 `DSH_CLIENT_TITLE` 注入——
 * 桌面随附启动器（apps/desktop/cli/dsh、dsh.cmd）传 ASCII 系统层名 `Frondova`
 * （cmd 批处理按 ANSI 代码页解析，非 ASCII 值会以乱码抵达 Node），本模块把
 * 系统层名映射为用户可见的「元多叶」；构建链其余环节直接注入「元多叶」。
 * 裸引擎（npm 安装的上游 dsh）没有注入，回落上游标识「DeepSeek Harness」。
 * 归因层保留上游标识是上游 BRAND_GUIDELINES 允许并推荐的描述方式；标识符层
 * （包名、`dsh` 命令名、profile/bundle 机制）不动，保障上游快照 diff 可重放。
 *
 * 运行时读取而非构建期内联：上游生成的文档（gen-cli-help）与 expected 快照
 * 在无注入环境运行，产出保持上游原样，双语门禁与快照测试零改动。
 */
const injectedTitle = process.env.DSH_CLIENT_TITLE
export const productBrandName = injectedTitle === 'Frondova' ? '元多叶'
  : injectedTitle !== undefined && injectedTitle !== '' ? injectedTitle
    : 'DeepSeek Harness'
