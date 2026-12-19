#!/usr/bin/env node
/**
 * 发布后核验（postflight）：确认"对外三个出口"确实一致。
 *
 * 为什么需要：流水线跑绿不等于用户能拿到正确的东西。历史上出现过"Release 建了
 * 但正文是模板""feed 指向的安装包字节不同"这类问题——都要靠发布后核验才发现。
 *
 * 检查项：
 *   1. GitHub Release 存在，资产齐全（安装包 / blockmap / feed / SBOM / BUILD-INFO / SHA256SUMS）；
 *   2. Release 正文含该版本小节（不是旧模板）；
 *   3. CNB feed 版本 == 本次版本，且 size == GitHub 安装包 size；
 *   4. 安装包匿名可下载（Range 206）；
 *   5. CNB Release 描述含该版本小节。
 *
 * 用法：node product/release/postflight-release.mjs --version 0.1.43
 * 退出码：0 通过；1 有失败项。
 */

import { readFileSync } from 'node:fs'
import { internalLedgerHits } from './outward-text.mjs'
import { resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { verifyBytes } from './release-signature.mjs'

const { values } = parseArgs({ options: { version: { type: 'string' } } })
if (values.version === undefined) {
  console.error('用法: node product/release/postflight-release.mjs --version <版本>')
  process.exit(1)
}
const version = values.version
const tag = `v${version}`
const repo = process.env.GITHUB_REPOSITORY ?? 'zfeu/frondova'
const cnbRepo = process.env.CNB_REPO ?? 'frondova/desktop-releases'
const feedBase = `https://cnb.cool/${cnbRepo}/-/releases/download/latest`

const failures = []
const notes = []

/**
 * 读取 GitHub 令牌。
 * @returns {string | undefined} 令牌；缺失时 undefined。
 */
function readGitHubToken() {
  const token = (process.env.GH_TOKEN ?? process.env.GITHUB_TOKEN ?? '').trim()
  return token === '' ? undefined : token
}

/**
 * 读取 CNB 令牌。
 * @returns {string | undefined} 令牌；缺失时 undefined。
 */
function readCnbToken() {
  const token = process.env.CNB_TOKEN?.trim()
  return token === undefined || token === '' ? undefined : token
}

/**
 * 解析发布签名公钥：官方发布必须配置，缺失时 postflight 失败（不允许静默跳过）。
 * @returns {string | undefined} 公钥 PEM。
 */
function resolveReleasePublicKey() {
  const value = process.env.FRONDOVA_RELEASE_PUBLIC_KEY?.trim()
  if (value === undefined || value === '') return undefined
  return value.includes('-----BEGIN') ? value : readFileSync(resolve(value), 'utf8')
}

const releasePublicKey = resolveReleasePublicKey()
if (releasePublicKey === undefined) {
  failures.push('缺少 FRONDOVA_RELEASE_PUBLIC_KEY：无法验证已发布 feed 的签名（官方发布不允许跳过）')
}

const policyPath = new URL('../gates/product-policy.json', import.meta.url)
const outwardForbid = JSON.parse(readFileSync(policyPath, 'utf8')).forbid.map(rule => new RegExp(rule.pattern, 'u'))

/**
 * 对外发布文案不得出现上游品牌；发布正文/仓库简介属于用户可见面。
 * @param text - 待检查文案。
 * @param label - 失败项标签。
 */
function assertOutwardBrand(text, label) {
  if (typeof text !== 'string') return
  for (const pattern of outwardForbid) {
    if (pattern.test(text)) {
      failures.push(`${label} 仍含上游品牌（${pattern.source}）`)
      return
    }
  }
}

const REQUIRED_ASSETS = [
  '.exe', '.exe.blockmap', 'develop.yml', 'develop.yml.sig', 'nightly.yml', 'nightly.yml.sig', 'SBOM.cdx.json',
  'BUILD-INFO.json', 'BUILD-INFO.json.sig', 'SHA256SUMS.txt', 'SHA256SUMS.txt.sig', 'versions.json', 'versions.json.sig',
]

/**
 * Verify one anonymously served release metadata asset and its detached signature.
 * @param name - Flat CNB feed asset name.
 * @param publicKey - Ed25519 public key PEM.
 * @returns Nothing; failures are appended to the postflight failure list.
 */
async function verifyPublishedSignature(name, publicKey) {
  try {
    const [bodyResponse, signatureResponse] = await Promise.all([
      fetch(`${feedBase}/${name}`, { signal: AbortSignal.timeout(25000), redirect: 'follow' }),
      fetch(`${feedBase}/${name}.sig`, { signal: AbortSignal.timeout(25000), redirect: 'follow' }),
    ])
    if (bodyResponse.status !== 200) {
      failures.push(`CNB ${name} 不可读（HTTP ${String(bodyResponse.status)}）`)
      return
    }
    if (signatureResponse.status !== 200) {
      failures.push(`CNB ${name}.sig 不可读（HTTP ${String(signatureResponse.status)}）`)
      return
    }
    const bytes = Buffer.from(await bodyResponse.arrayBuffer())
    const signature = (await signatureResponse.text()).trim()
    if (!verifyBytes(bytes, signature, publicKey)) failures.push(`${name} 签名校验失败（内容被改或公钥不匹配）`)
    else notes.push(`${name} 签名：有效`)
  } catch (error) {
    failures.push(`CNB ${name} 或签名读取失败（${error instanceof Error ? error.message : String(error)}）`)
  }
}

// 1-2. GitHub Release
const ghToken = readGitHubToken()
if (ghToken === undefined) {
  failures.push('缺少 GitHub 令牌（GH_TOKEN / GITHUB_TOKEN），无法核验 Release')
} else {
  const headers = { Authorization: `Bearer ${ghToken}`, Accept: 'application/vnd.github+json', 'User-Agent': 'frondova-release' }
  const releases = await (await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, { headers, signal: AbortSignal.timeout(25000) })).json()
  const release = Array.isArray(releases) ? releases.find(item => item.tag_name === tag) : undefined
  if (release === undefined) {
    failures.push(`GitHub 找不到 Release ${tag}`)
  } else {
    const names = release.assets.map(asset => asset.name)
    for (const suffix of REQUIRED_ASSETS) {
      if (!names.some(name => name.endsWith(suffix))) failures.push(`GitHub Release 缺少资产 *${suffix}`)
    }
    if (!(release.body ?? '').includes(`## ${version}（`)) {
      failures.push('GitHub Release 正文不含该版本小节（仍是模板或未回填）')
    }
    assertOutwardBrand(release.body ?? '', 'GitHub Release 正文')
    for (const hit of internalLedgerHits(release.body ?? '')) failures.push(`GitHub Release 正文含内部工程台账（${hit}）`)
    assertOutwardBrand(release.name ?? '', 'GitHub Release 标题')
    const repoResponse = await fetch(`https://api.github.com/repos/${repo}`, { headers, signal: AbortSignal.timeout(25000) })
    if (repoResponse.status !== 200) {
      failures.push(`GitHub 仓库元数据不可读（HTTP ${String(repoResponse.status)}）`)
    } else {
      const repository = await repoResponse.json()
      assertOutwardBrand(repository.description ?? '', 'GitHub 仓库简介')
      if (repository.private !== false) failures.push('GitHub 发布仓库不是公开仓库：匿名用户无法下载 Release 资产')
      notes.push(`GitHub 仓库：private=${String(repository.private)} description=${String(repository.description ?? '')}`)
    }
    const installer = release.assets.find(asset => asset.name.endsWith('.exe'))
    notes.push(`GitHub: ${String(release.assets.length)} 个资产，安装包 ${installer === undefined ? '?' : (installer.size / 1024 / 1024).toFixed(1) + ' MB'}`)

    // 3. CNB feed 与 GitHub 安装包一致（develop 是主 feed；nightly 是同字节别名）
    const feedResponse = await fetch(`${feedBase}/develop.yml`, { signal: AbortSignal.timeout(25000) })
    if (feedResponse.status !== 200) {
      failures.push(`CNB feed 不可读（HTTP ${String(feedResponse.status)}）`)
    } else {
      const feedBytes = Buffer.from(await feedResponse.arrayBuffer())
      const feed = feedBytes.toString('utf8')
      const feedVersion = /^version:\s*(.+)$/mu.exec(feed)?.[1]?.trim()
      const feedSize = Number(/^\s+size:\s*(\d+)$/mu.exec(feed)?.[1])
      const feedPath = /^path:\s*(.+)$/mu.exec(feed)?.[1]?.trim()
      if (feedVersion !== version) failures.push(`CNB feed 版本 ${String(feedVersion)} ≠ ${version}`)
      if (installer !== undefined && feedSize !== installer.size) {
        failures.push(`CNB feed size ${String(feedSize)} ≠ GitHub 安装包 ${String(installer.size)}（两处产物不一致）`)
      }
      notes.push(`CNB feed: version=${String(feedVersion)} size=${String(feedSize)} path=${String(feedPath)}`)

      // 3b. feed 签名：官方发布必须 fail-closed 校验（未签名/被改都算失败）。
      if (releasePublicKey !== undefined) {
        const sigResponse = await fetch(`${feedBase}/develop.yml.sig`, { signal: AbortSignal.timeout(25000) })
        if (sigResponse.status !== 200) {
          failures.push(`CNB 缺少 develop.yml.sig（HTTP ${String(sigResponse.status)}）`)
        } else {
          const signature = (await sigResponse.text()).trim()
          if (!verifyBytes(feedBytes, signature, releasePublicKey)) failures.push('develop.yml 签名校验失败（内容被改或公钥不匹配）')
          else notes.push('develop.yml 签名：有效')
        }
      }

      // 3b-2. nightly 别名 feed 必须与 develop 同字节（解锁「每日构建」的用户也需可用）。
      const nightlyResponse = await fetch(`${feedBase}/nightly.yml`, { signal: AbortSignal.timeout(25000) })
      if (nightlyResponse.status !== 200) {
        failures.push(`CNB nightly.yml 不可读（HTTP ${String(nightlyResponse.status)}）`)
      } else {
        const nightlyBytes = Buffer.from(await nightlyResponse.arrayBuffer())
        if (!nightlyBytes.equals(feedBytes)) failures.push('nightly.yml 与 develop.yml 内容不一致（应同字节）')
        else notes.push('nightly.yml 与 develop.yml 同字节：一致')
        if (releasePublicKey !== undefined) {
          const nightlySigResponse = await fetch(`${feedBase}/nightly.yml.sig`, { signal: AbortSignal.timeout(25000) })
          if (nightlySigResponse.status !== 200) {
            failures.push(`CNB 缺少 nightly.yml.sig（HTTP ${String(nightlySigResponse.status)}）`)
          } else if (!verifyBytes(nightlyBytes, (await nightlySigResponse.text()).trim(), releasePublicKey)) {
            failures.push('nightly.yml 签名校验失败（内容被改或公钥不匹配）')
          } else {
            notes.push('nightly.yml 签名：有效')
          }
        }
      }

      // 3c. 其余恒定命名发布资产也必须 fail-closed 验签：SHA256SUMS、BUILD-INFO、versions。
      // develop.yml 已在 3b 单独验证，这里不重复。
      if (releasePublicKey !== undefined) {
        for (const name of ['SHA256SUMS.txt', 'BUILD-INFO.json', 'versions.json']) {
          await verifyPublishedSignature(name, releasePublicKey)
        }
      }

      // 4. 匿名可下载
      if (feedPath !== undefined) {
        const ranged = await fetch(`${feedBase}/${encodeURIComponent(feedPath)}`, {
          headers: { Range: 'bytes=0-1023' }, redirect: 'follow', signal: AbortSignal.timeout(60000),
        })
        if (ranged.status !== 206) failures.push(`安装包匿名 Range 下载返回 ${String(ranged.status)}（期望 206）`)
        else notes.push('安装包匿名 Range 下载：206 OK')
      }

      // 4b. stable 渠道存在时校验：不得超前于 develop，指向的安装包可匿名下载，签名有效。
      // 首次发布会用同一份字节 seed stable.yml；之后由 promote.yml 按成熟度维护。
      const stableResponse = await fetch(`${feedBase}/stable.yml`, { signal: AbortSignal.timeout(25000) })
      if (stableResponse.status === 404) {
        notes.push('stable 渠道：尚未建立（首次发布会用同一份字节初始化）')
      } else if (stableResponse.status !== 200) {
        failures.push(`stable.yml 不可读（HTTP ${String(stableResponse.status)}）`)
      } else {
        const stableBytes = Buffer.from(await stableResponse.arrayBuffer())
        const stableText = stableBytes.toString('utf8')
        const stableVersion = /^version:\s*(.+)$/mu.exec(stableText)?.[1]?.trim()
        const stablePath = /^path:\s*(.+)$/mu.exec(stableText)?.[1]?.trim()
        if (releasePublicKey !== undefined) {
          const stableSigResponse = await fetch(`${feedBase}/stable.yml.sig`, { signal: AbortSignal.timeout(25000) })
          if (stableSigResponse.status !== 200) {
            failures.push(`CNB 缺少 stable.yml.sig（HTTP ${String(stableSigResponse.status)}）`)
          } else if (!verifyBytes(stableBytes, (await stableSigResponse.text()).trim(), releasePublicKey)) {
            failures.push('stable.yml 签名校验失败（内容被改或公钥不匹配）')
          } else {
            notes.push('stable.yml 签名：有效')
          }
        }
        notes.push(`stable 渠道：version=${String(stableVersion)} path=${String(stablePath)}`)
        const compare = (a, b) => {
          const pa = a.split('.').map(Number)
          const pb = b.split('.').map(Number)
          for (let i = 0; i < 3; i += 1) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
          return 0
        }
        if (stableVersion !== undefined && feedVersion !== undefined && compare(stableVersion, feedVersion) > 0) {
          failures.push(`stable 渠道 ${stableVersion} 比 develop ${feedVersion} 更新（提升指针异常）`)
        }
        if (stablePath !== undefined) {
          const stableProbe = await fetch(`${feedBase}/${encodeURIComponent(stablePath)}`, {
            headers: { Range: 'bytes=0-1023' }, redirect: 'follow', signal: AbortSignal.timeout(60000),
          })
          if (stableProbe.status !== 206) failures.push(`stable 渠道指向的安装包不可下载（HTTP ${String(stableProbe.status)}）`)
        }
      }
    }
  }
}

// 5. CNB Release 描述（按 latest tag 现场查询，不硬编码固定 release id）
const cnbToken = readCnbToken()
if (cnbToken === undefined) {
  failures.push('缺少 CNB 令牌（CNB_TOKEN），无法核验 Release 描述')
} else {
  const detail = await fetch(`https://api.cnb.cool/${cnbRepo}/-/releases/tags/latest`, {
    headers: { Authorization: `Bearer ${cnbToken}`, Accept: 'application/json', 'User-Agent': 'frondova-release' },
    signal: AbortSignal.timeout(25000),
  })
  if (detail.status !== 200) {
    failures.push(`CNB latest Release 不可读（HTTP ${String(detail.status)}）`)
  } else {
    const record = await detail.json()
    const body = record.body ?? ''
    if (!body.includes(`## ${version}（`)) failures.push('CNB Release 描述不含该版本小节')
    assertOutwardBrand(body, 'CNB Release 描述')
    for (const hit of internalLedgerHits(body)) failures.push(`CNB Release 描述含内部工程台账（${hit}）`)
    notes.push(`CNB Release: ${String((record.assets ?? []).length)} 个附件`)
  }
}

console.log(`postflight: 版本 ${version}`)
for (const note of notes) console.log(`  · ${note}`)
for (const failure of failures) console.log(`  ✗ ${failure}`)
if (failures.length > 0) {
  console.error(`\npostflight: 未通过（${String(failures.length)} 个失败项）`)
  process.exit(1)
}
console.log('\npostflight: 通过（GitHub / CNB / feed 三处一致）')
