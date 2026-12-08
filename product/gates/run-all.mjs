#!/usr/bin/env node
/**
 * 门禁编排：串行运行全部门禁，任一失败立即停止并以非零码退出。
 *
 * 门禁集合此前只有 README 里的手工命令表，没有一个把「发布前必须全绿」变成
 * 单条命令的入口；verify-runtime 与 verify-audit 这类耗时门禁因此极易被跳过。
 * 本脚本是上游同步与打包发布前统一的验证入口。
 *
 * 顺序按「快速失败优先」排列：先跑无需构建产物的本地门禁（一 白名单、十 完整性、
 * 十一 文档一致性、九 标识符、八 钉死、五 版本、六 目录卫生），再跑需要构建产物的
 * 组合校验（三 构建组合、十二 产品闭包、十三 上游契约、十四 更新源、二 产物品牌、
 * 四 运行时组合、十七 交付包路径），最后跑供应链审计（七，需网络）。编号沿用各门禁头部的自述编号。
 *
 * 用法：node product/gates/run-all.mjs [--artifact <win-unpacked 产物目录>]
 *
 * --artifact 透传给 verify-product 与 verify-runtime 的位置参数。**未提供时，
 * 需要产物的门禁（二/四/十七/二十）显式跳过**——用于周期体检这类无产物的
 * 源码面运行；发版与上游同步验证必须带 --artifact（由调用方 fail-closed 保证，
 * 见 release.yml / frondova-upstream-sync.yml 工作流），因此产物门禁在交付链
 * 上不可被跳过。
 */

import { spawnSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))

const artifactFlag = process.argv.indexOf('--artifact')
const artifact = artifactFlag !== -1 && process.argv[artifactFlag + 1] !== undefined
  ? resolve(process.argv[artifactFlag + 1])
  : undefined
if (artifactFlag !== -1 && artifact === undefined) {
  console.error('run-all: --artifact 需要一个产物目录参数')
  process.exit(1)
}

/**
 * 依次执行的门禁；number 对应门禁头部自述编号，artifact 为真时透传目标目录，
 * args 为附加参数。
 */
const gates = [
  { number: '一', script: 'verify-allowlist.mjs' },
  { number: '十', script: 'verify-integrity.mjs' },
  { number: '十一', script: 'verify-docs.mjs' },
  { number: '九', script: 'verify-identifiers.mjs' },
  { number: '八', script: 'verify-pins.mjs' },
  { number: '五', script: 'verify-version.mjs' },
  { number: '十五', script: 'verify-commits.mjs' },
  { number: '六', script: 'verify-hygiene.mjs' },
  { number: '二十二', script: 'verify-workspace.mjs' },
  { number: '十八', script: 'verify-secrets.mjs' },
  { number: '十九', script: 'verify-electron-config.mjs' },
  { number: '三', script: 'verify-build.mjs' },
  // run-all 在构建之后执行，产物必然存在，因此要求闭包含构建产物。
  { number: '十二', script: 'verify-closure.mjs', args: ['--require-artifacts'] },
  { number: '十三', script: 'verify-upstream.mjs' },
  { number: '十四', script: 'verify-update-feed.mjs' },
  // 文档生成物与约定：受行号漂移影响，只有全量门禁跑（约 7 分钟）。
  { number: '十六', script: 'verify-docsync.mjs' },
  { number: '二', script: 'verify-product.mjs', takesArtifact: true },
  { number: '四', script: 'verify-runtime.mjs', takesArtifact: true },
  { number: '十七', script: 'verify-package-paths.mjs', takesArtifact: true },
  { number: '二十', script: 'verify-artifact-clean.mjs', takesArtifact: true },
  { number: '二十一', script: 'verify-overrides.mjs' },
  { number: '七', script: 'verify-audit.mjs' },
]

for (const gate of gates) {
  if (gate.takesArtifact && artifact === undefined) {
    console.log(`\n=== run-all: 门禁${gate.number} ${gate.script}（跳过：未提供产物；交付链必须带 --artifact） ===`)
    continue
  }
  const args = [join(GATE_DIR, gate.script), ...(gate.args ?? [])]
  if (gate.takesArtifact && artifact !== undefined) args.push(artifact)
  // 更新源门禁的交付目录 = win-unpacked 的父目录：那里有安装包、blockmap 与
  // nightly.yml（打包侧产物布局）。不传时该门禁只做源码面校验，feed 一致性
  // 会静默跳过（2026-11-26 审计）。
  if (gate.script === 'verify-update-feed.mjs' && artifact !== undefined) {
    args.push('--release-dir', dirname(artifact))
  }
  console.log(`\n=== run-all: 门禁${gate.number} ${gate.script}${gate.takesArtifact && artifact !== undefined ? `（产物 ${artifact}）` : ''} ===`)
  const result = spawnSync(process.execPath, args, { cwd: GATE_DIR, stdio: 'inherit' })
  if (result.error !== undefined) {
    console.error(`run-all: 门禁${gate.number} ${gate.script} 无法启动：${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) {
    console.error(`run-all: 门禁${gate.number} ${gate.script} 失败（exit ${result.status ?? 'signal'}），后续门禁未执行`)
    process.exit(result.status ?? 1)
  }
}

console.log('\nrun-all: 全部门禁通过')
process.exit(0)
