/**
 * 元多叶品牌插件的独立构建配置。
 *
 * 该包位于 `product/`，不进根 tsdown 的 `packages/*\/*` 扫描范围，因此自带配置：
 * 1. Host 半边：标准 ESM，供 Loader 以包名 import。
 * 2. 浏览器半边：CJS 闭包工厂，按 client-modules 的约定包进
 *    `window.__ModuleLoader__.load({ id, factory: (require) => ... })`。
 * 平台模块（react 等）保持外部，由前端模块表注入。
 */
import { readFileSync } from 'node:fs'
import { defineConfig } from 'tsdown'

/** 产品版本唯一源 product/version.json（version.mjs 同步）；直接读取，不依赖清单副本，避免硬编码与漂移。 */
const productVersion = (JSON.parse(readFileSync(new URL('../../product/version.json', import.meta.url), 'utf8')) as { version?: unknown }).version
if (typeof productVersion !== 'string' || productVersion === '') {
  throw new Error('brand build: product/version.json must carry a product version')
}

/** 由前端模块表注入的共享外部模块。 */
const PLATFORM_EXTERNALS = new Set([
  'react',
  'react/jsx-runtime',
  'react-dom',
  'react-dom/client',
  '@deepseek-ai/cordis',
  'zod',
  '@tanstack/react-virtual',
  '@deepseek-ai/dsh-client-store',
  '@deepseek-ai/dsh-client-ui-slots',
  '@deepseek-ai/dsh-client-ui-primitives',
  '@deepseek-ai/dsh-client-ui-dockkit',
])

const ID = '@frondova/dsh-brand'

export default defineConfig([
  {
    name: ID,
    entry: { index: 'src/index.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'node',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    clean: true,
  },
  {
    name: `${ID}/client`,
    entry: { client: 'src/client/index.ts' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    sourcemap: true,
    clean: false,
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV ?? 'production'),
      __FRONDOVA_PRODUCT_VERSION__: JSON.stringify(productVersion),
    },
    deps: {
      neverBundle: (specifier: string) => PLATFORM_EXTERNALS.has(specifier),
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(ID)}, factory: (require) => {`,
      footer: 'return module.exports; } });',
      intro: 'var module = { exports: {} }; var exports = module.exports;',
    },
  },
])
