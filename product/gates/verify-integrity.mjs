#!/usr/bin/env node
/**
 * 门禁十：改动完整性。
 *
 * 长任务、模型切换、额度中断、工具更换都可能让一次改动停在半路。本门禁不看
 * 「代码是否符合设计」，只看「文件本身是否是一个完整的文件」，把最常见的
 * 半成品形态变成可执行检查：
 *
 *   1. 文件存在且非空；
 *   2. 没有 Git 冲突标记残留；
 *   3. 以换行结尾（编辑器与工具写完整文件的常态）；
 *   4. JSON/JSONC 可解析、YAML 可解析（若可加载解析器）；
 *   5. `.mjs` / `.js` / `.cjs` 通过 `node --check`；
 *   6. Markdown 代码围栏成对闭合。
 *
 * 判定范围：相对基线的全部改动（已跟踪 + 未跟踪，排除删除）。语法/类型/行为
 * 的深层正确性由 verify-build、typecheck、单测与其余门禁负责，本门禁只回答
 * 「有没有写坏/写半」。
 *
 * 用法：node product/gates/verify-integrity.mjs [--base <ref>]
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { resolveGit } from './git.mjs'

const GATE_DIR = dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = resolve(GATE_DIR, '..', '..')

const GIT = resolveGit()
if (GIT === undefined) {
  console.error('verify-integrity: 找不到 git。请安装 Git、设置 GIT_EXE，或把 git 加入 PATH。')
  process.exit(1)
}

/**
 * Remove JSONC comments outside strings so the completeness gate can parse
 * this repository's commented `tsconfig*.json` and `.oxlintrc*.json` files.
 * @param text JSONC text.
 * @returns Comment-free text.
 */
function stripJsonComments(text) {
  let result = ''
  let index = 0
  let quote
  let lineComment = false
  let blockComment = false
  while (index < text.length) {
    const char = text[index]
    const next = text[index + 1]
    if (lineComment) {
      if (char === '\n') {
        lineComment = false
        result += char
      }
      index += 1
      continue
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false
        // 注释等价空白，避免合并相邻 token（1/*x*/2 不能变成 12）。
        result += ' '
        index += 2
        continue
      }
      index += 1
      continue
    }
    if (quote !== undefined) {
      result += char
      if (char === '\\') {
        result += next ?? ''
        index += 2
        continue
      }
      if (char === quote) quote = undefined
      index += 1
      continue
    }
    if (char === '"') {
      quote = char
      result += char
      index += 1
      continue
    }
    if (char === '/' && next === '/') {
      lineComment = true
      index += 2
      continue
    }
    if (char === '/' && next === '*') {
      blockComment = true
      index += 2
      continue
    }
    result += char
    index += 1
  }
  if (blockComment || quote !== undefined) throw new Error('unterminated JSONC block comment or string')
  return result
}

/**
 * Remove JSONC trailing commas outside strings, but keep leading commas so a
 * malformed empty element still fails JSON.parse.
 * @param text Comment-free text.
 * @returns Strict-JSON text.
 */
function removeTrailingCommas(text) {
  let result = ''
  let index = 0
  let quote
  while (index < text.length) {
    const char = text[index]
    if (quote !== undefined) {
      result += char
      if (char === '\\') {
        result += text[index + 1] ?? ''
        index += 2
        continue
      }
      if (char === quote) quote = undefined
      index += 1
      continue
    }
    if (char === '"') {
      quote = char
      result += char
      index += 1
      continue
    }
    if (char === ',') {
      let before = index - 1
      while (before >= 0 && /\s/u.test(text[before])) before -= 1
      let after = index + 1
      while (after < text.length && /\s/u.test(text[after])) after += 1
      const previous = text[before]
      const nextChar = text[after]
      if (previous !== '[' && previous !== '{' && (nextChar === '}' || nextChar === ']')) {
        index += 1
        continue
      }
    }
    result += char
    index += 1
  }
  return result
}

/**
 * Convert commented JSONC into strict JSON.
 * @param text JSONC text.
 * @returns Strict-JSON text.
 */
function stripJsonc(text) {
  return removeTrailingCommas(stripJsonComments(text))
}

/**
 * Whether the path is a known commented JSON configuration file.
 * @param path Repository-relative path.
 * @returns Whether JSONC parsing applies.
 */
function isJsoncPath(path) {
  return /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/u.test(path)
    || /(?:^|\/)\.oxlintrc(?:\.staged)?\.json$/u.test(path)
}

/**
 * 读取基线 ref：命令行优先，否则跟随唯一版本源的上游 tag。
 * @returns 基线 ref。
 */
function baseline() {
  const flag = process.argv.indexOf('--base')
  if (flag !== -1 && process.argv[flag + 1] !== undefined) return process.argv[flag + 1]
  try {
    const record = JSON.parse(readFileSync(join(REPO_ROOT, 'product', 'version.json'), 'utf8'))
    if (typeof record?.upstream?.tag === 'string' && record.upstream.tag !== '') return record.upstream.tag
  } catch {
    // 版本源不可读时退回 HEAD，仍然能覆盖未提交改动。
  }
  return 'HEAD'
}

/**
 * 运行 git 并按行返回。
 * @param args - git 参数。
 * @returns 非空行。
 */
function gitLines(args) {
  return spawnSync(GIT, ['-c', 'core.quotepath=false', ...args], { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .stdout.split('\n').map(line => line.trim()).filter(line => line !== '')
}

const ref = baseline()
const changed = [...new Set([
  ...gitLines(['diff', '--name-only', ref, '--']),
  ...gitLines(['ls-files', '--others', '--exclude-standard']),
])]
const deleted = new Set(gitLines(['diff', '--name-only', '--diff-filter=D', ref, '--']))

/**
 * 尽力加载 YAML 解析器：仓库根没有声明它，从声明了它的应用包解析。
 * @returns 解析函数，或 undefined（此时跳过 YAML 解析检查）。
 */
function yamlParser() {
  for (const from of ['apps/desktop/package.json', 'packages/mcp/mcp-client/package.json', 'package.json']) {
    try {
      const require = createRequire(join(REPO_ROOT, from))
      const mod = require('js-yaml')
      if (typeof mod?.load !== 'function') continue
      // 上游 patch 允许 `!!js` 表达式（cordis.yml 的 disabled/config 值）；js-yaml
      // 默认 schema 不认识该标签，改为把它当不透明标量，避免合法上游文件被误报。
      const jsType = new mod.Type('tag:yaml.org,2002:js', { kind: 'scalar', construct: value => value })
      const schema = mod.DEFAULT_SCHEMA.extend([jsType])
      return text => mod.load(text, { schema })
    } catch {
      // 继续尝试下一个包。
    }
  }
  return undefined
}
const parseYaml = yamlParser()

const CODE_EXTENSIONS = new Set(['.mjs', '.cjs', '.js'])
const YAML_EXTENSIONS = new Set(['.yml', '.yaml'])
/** 只检查文本面：二进制资源（图片、图标、字体）没有「换行结尾」语义。 */
const TEXT_EXTENSIONS = new Set([
  '.mjs', '.cjs', '.js', '.ts', '.tsx', '.mts', '.cts', '.json', '.yml', '.yaml', '.md',
  '.css', '.html', '.txt', '.sh', '.ps1', '.cmd', '.nsh', '.toml', '.xml', '.svg', '.py',
])
const CONFLICT_MARKER = /^(?:<{7}|={7}|>{7})(?:\s|$)/mu

const failures = []
const skipped = []
let checked = 0

for (const path of changed) {
  if (deleted.has(path)) continue
  const absolute = join(REPO_ROOT, path)
  if (!existsSync(absolute)) {
    failures.push(`${path}: 改动清单里有它，但文件不存在（可能被中断在半路）`)
    continue
  }
  const stat = statSync(absolute)
  if (!stat.isFile()) continue
  const extension = extname(path).toLowerCase()
  // Binary payloads (png/ico/woff and other assets) carry no text-level
  // completeness signal; skip them rather than report false truncation.
  if (!TEXT_EXTENSIONS.has(extension)) continue
  checked += 1

  if (stat.size === 0) {
    failures.push(`${path}: 空文件`)
    continue
  }

  const text = readFileSync(absolute, 'utf8')
  if (CONFLICT_MARKER.test(text)) failures.push(`${path}: 残留 Git 冲突标记`)
  if (!text.endsWith('\n')) failures.push(`${path}: 未以换行结尾（写入可能被截断）`)

  if (extension === '.json') {
    try {
      JSON.parse(isJsoncPath(path) ? stripJsonc(text) : text)
    } catch (error) {
      failures.push(`${path}: JSON 无法解析（${error instanceof Error ? error.message : String(error)}）`)
    }
  } else if (YAML_EXTENSIONS.has(extension) && parseYaml !== undefined) {
    try {
      parseYaml(text)
    } catch (error) {
      failures.push(`${path}: YAML 无法解析（${error instanceof Error ? error.message.split('\n')[0] : String(error)}）`)
    }
  } else if (CODE_EXTENSIONS.has(extension)) {
    const check = spawnSync(process.execPath, ['--check', absolute], { encoding: 'utf8' })
    if (check.status !== 0) {
      failures.push(`${path}: node --check 失败（${(check.stderr ?? '').split('\n').slice(0, 3).join(' ').trim()}）`)
    }
  } else if (extension === '.md') {
    const fences = (text.match(/^```/gmu) ?? []).length
    if (fences % 2 !== 0) failures.push(`${path}: Markdown 代码围栏未闭合`)
  }
}

if (parseYaml === undefined) skipped.push('YAML 解析（未找到 js-yaml）')

if (failures.length > 0) {
  console.error(`verify-integrity: ${String(failures.length)} 处改动不完整（基线 ${ref}）`)
  for (const failure of failures) console.error(`  ${failure}`)
  console.error('  处理方式：补全或还原该文件后重跑；不要在有半成品时继续叠加改动。')
  process.exit(1)
}

const skipNote = skipped.length > 0 ? `；跳过 ${skipped.join('、')}` : ''
console.log(`verify-integrity: 通过（基线 ${ref}，检查 ${String(checked)} 个改动文件：无冲突标记、结尾完整、可解析${skipNote}）`)
