#!/usr/bin/env node
/**
 * 把安装器品牌横幅的 SVG 源渲染成 NSIS 需要的四张位图。
 *
 * 上游 rc.2 的安装器按 600×196 与 1200×392 两档、明暗两套读取 brand*.png，
 * 因此这里只是把同一份矢量源光栅化，不引入设计工具依赖。
 *
 * 用法：node product/branding/installer/render.mjs
 */

import { createRequire } from 'node:module'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join, resolve } from 'node:path'

const HERE = dirname(fileURLToPath(import.meta.url))
const ASSETS = resolve(HERE, '..', '..', '..', 'apps', 'desktop', 'installer', 'assets')
const require = createRequire(join(resolve(HERE, '..', '..', '..'), 'apps', 'desktop', 'package.json'))
const sharp = require('sharp')

/** 目标文件、矢量源与输出宽度。 */
const TARGETS = [
  { file: 'brand.png', source: 'brand-light.svg', width: 600 },
  { file: 'brand-2x.png', source: 'brand-light.svg', width: 1200 },
  { file: 'brand-dark.png', source: 'brand-dark.svg', width: 600 },
  { file: 'brand-dark-2x.png', source: 'brand-dark.svg', width: 1200 },
]

for (const target of TARGETS) {
  const svg = readFileSync(join(HERE, target.source))
  const png = await sharp(svg, { density: 384 }).resize({ width: target.width }).png({ compressionLevel: 9 }).toBuffer()
  writeFileSync(join(ASSETS, target.file), png)
  console.log(`render: ${target.file} <- ${target.source} @${target.width}px (${png.length} bytes)`)
}
