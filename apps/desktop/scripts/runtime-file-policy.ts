/**
 * Desktop-only omissions from already installed production npm packages.
 *
 * The immutable runtime carries executable JavaScript/native assets, product
 * skills/references/assets, devtools resources, and legal notices. Package
 * `src` TypeScript and ordinary package documentation are development-only;
 * they are not executed by the packaged Host (upstream runtime file selection
 * preserves them as unknown assets, which is why the product policy is explicit).
 */

/**
 * Identify build, diagnostic and other-platform files omitted from the immutable Desktop runtime.
 * Unrecognized assets and target runtime binaries are retained. Paths name the copied
 * node_modules tree, including nested package containers.
 * @param path - Path relative to the production node_modules directory.
 * @param target - Platform and architecture of the Electron Node runtime.
 * @param officeEngine - Engine selected from the installed kit manifest.
 * @returns Omission reason, or undefined when the entry must be copied.
 */
export function desktopRuntimeFileExclusion(
  path: string, target: { platform: NodeJS.Platform; arch: string }, officeEngine: string,
): string | undefined {
  const parts = path.split(/[\\/]/u)
  if (parts.some(part => ['.bin', '.pnpm', '.modules.yaml', '.pnpm-workspace-state-v1.json'].includes(part))) {
    return 'package-manager metadata'
  }
  const file = parts.at(-1)!
  if (/\.(?:[cm]?[jt]s|css)\.map$/u.test(file)) return 'source map'
  if (/\.d\.[cm]?ts$/u.test(file)) return 'TypeScript declaration'
  if (/\.tsbuildinfo$/u.test(file)) return 'TypeScript build cache'
  const packageParts = parts.slice(parts.lastIndexOf('node_modules') + 1)
  const nameParts = packageParts[0]?.startsWith('@') ? 2 : 1
  const name = packageParts.slice(0, nameParts).join('/')
  if (target.platform === 'linux' && target.arch === 'x64' && ['sharp', '@img/sharp-linux-x64', '@img/sharp-libvips-linux-x64'].includes(name)) {
    return 'replaced by the Linux Electron sharp distribution'
  }
  const entry = packageParts.slice(nameParts).join('/')
  const payloadResource = /^(?:skills|references|assets)(?:\/|$)/u.test(entry)
    || /^lib\/devtools(?:\/|$)/u.test(entry)
  if (!payloadResource && /\.(?:ts|tsx)$/u.test(file)) return 'TypeScript source'
  if (!payloadResource && /\.(?:test|spec)\.(?:[cm]?js)$/u.test(file)) return 'test file'
  if (!payloadResource && !name.startsWith('@deepseek-ai/')
    && (entry === '.github' || entry.startsWith('.github/'))) {
    return 'third-party repository metadata'
  }
  const productDocumentation = name.startsWith('@deepseek-ai/')
    && (/\.md$/u.test(file) || entry === 'docs' || entry.startsWith('docs/'))
  if (!payloadResource && !productDocumentation
    && /(?:^|\/)(?:tests?|__tests__|fixtures?|examples?)(?:\/|$)/u.test(entry)) {
    return 'test/example files'
  }
  // Installed product bundles use locale meta.detail/README for the Plugins detail pane;
  // keep their Markdown. Third-party package docs are never shown and are removable.
  if (!payloadResource && /\.md$/u.test(file)
    && !name.startsWith('@deepseek-ai/')
    && !/(?:^|\/)(?:license|notice|copying|copyright|mpl(?:-[^/]*)?|lgpl(?:-[^/]*)?|gpl(?:-[^/]*)?)(?:[._-][^/]*)?\.md$/iu.test(file)) {
    return 'third-party package documentation'
  }
  if (name.startsWith('@deepseek-ai/libreoffice-kit-')) {
    if (name !== `@deepseek-ai/libreoffice-kit-${officeEngine}`) return 'LibreOffice other platform'
  }
  if (name === '@deepseek-ai/libreoffice-kit' && entry.startsWith('frame-forwarding/prebuilds/')) {
    const platform = packageParts[nameParts + 2]
    if (platform !== undefined && platform !== `${target.platform}-${target.arch}`) {
      return 'frame-forwarding other platform'
    }
    if (file === (target.platform === 'win32' ? 'dsh_frame_forwarding_sdk.lib' : 'libdsh_frame_forwarding_sdk.a')) {
      return 'frame-forwarding static SDK library'
    }
  }
  if (name === 'fs-ext' && /^build\/(?:Release|Debug)\/(?:obj(?:\/|$)|fs_ext\.(?:exp|lib|pdb|iobj|ipdb)$)/u.test(entry)) {
    return 'fs-ext compiler output'
  }
  if (name === 'fs-ext' && /^build\/(?:binding\.sln|config\.gypi|fs_ext\.vcxproj(?:\.filters)?)$/u.test(entry)) {
    return 'fs-ext build configuration'
  }
  if (name === '@mixmark-io/domino' && (entry === 'test' || entry.startsWith('test/'))) return 'Domino test fixtures'
  if (name === '@mixmark-io/domino' && (entry === '.yarn' || entry.startsWith('.yarn/'))) return 'Domino development tooling'
  if (name === 'node-pty' && target.platform !== 'win32' && /^third_party\/conpty(?:\/|$)/u.test(entry)) {
    return 'node-pty Windows ConPTY sources'
  }
  if (name === 'node-pty' && entry.startsWith('third_party/conpty/')) {
    const platform = entry.split('/').find(segment => /^win(?:10|11)-/u.test(segment))
    if (platform !== undefined && !platform.endsWith(`-${target.arch}`)) return 'node-pty other platform'
  }
  if (name === 'node-pty' && entry.startsWith('prebuilds/')) {
    const platform = packageParts[nameParts + 1]
    if (platform !== undefined && platform !== `${target.platform}-${target.arch}`) return 'node-pty other platform'
    if (file.endsWith('.pdb')) return 'node-pty debug symbols'
  }
  if (name === '@koromix/koffi-win32-x64' && entry === 'win32_x64/koffi.lib') return 'Koffi import library'
  if (name.startsWith('@deepseek-ai/dsh-cua-') && entry.startsWith('native/bin/') && file.endsWith('.pdb')) {
    return 'CUA debug symbols'
  }
  if (name === '@deepseek-ai/dsh-agent-preset'
    && (entry.startsWith('skills/dsh-doc/') || entry.startsWith('skills/dsh-upgrade-plugin/'))) {
    // 上游 creator-mode 文档查阅技能（SKILL.md 描述与 references 全文均以上游品牌
    // 自称，随技能目录注入每个会话的模型上下文）。产品没有上游 checkout，技能的
    // 文档语料也已随包裁剪——排除整个技能子树，消除对话流上游名（0.1.24 实装会话
    // 自述实证）。dsh-upgrade-plugin 的步骤硬性要求读取 ../dsh-doc/references/ 下的
    // 升级指南与版本说明（上游 skills.spec 同源断言），dsh-doc 被裁剪后该技能在产物
    // 中是指向不存在文件的死链，必须随 dsh-doc 一并排除。skill-filesystem 对缺失/
    // 为空的 skills 目录按零技能处理。
    return 'harness creator-mode docs skill'
  }
  return undefined
}
