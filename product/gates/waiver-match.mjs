/**
 * 品牌豁免（acceptedHits）匹配与陈旧检测。
 *
 * 豁免按「具体文件路径 + 规则」精确匹配，因此上游改名会让豁免失效、新路径命中
 * 变成未登记违规（fail-closed）。真正的漏洞在另一边：上游把品牌文案清掉之后，
 * 豁免条目本身不会消失，台账只增不减，最终没人知道它为什么还在。这里把「文件仍
 * 在扫描面内、但已不再产生命中」的条目识别为陈旧，交由门禁打印。
 *
 * 只接受文件级豁免：目录前缀等于整包跳过，会把「逐条复核」变回历史上四起泄漏
 * 的同源做法。`lib/client.js` 也不得顺带匹配 `lib/client.js.map` 这类别的文件。
 */

/**
 * 判断前缀是否指向具体文件而非目录。
 * @param prefix - 登记条目里的路径。
 * @returns 是否形如文件路径。
 */
export function isFilePrefix(prefix) {
  if (typeof prefix !== 'string' || prefix === '' || prefix.endsWith('/')) return false
  const lastSegment = prefix.slice(prefix.lastIndexOf('/') + 1)
  return lastSegment.includes('.')
}

/**
 * 按「文件路径 + 规则」把命中分成已接受与未登记。
 * @param hits - 扫描命中 `{ name, rule }`。
 * @param entries - acceptedHits 登记条目。
 * @returns 已接受命中、未登记命中与本次实际用到的条目下标集合。
 */
export function matchAcceptedHits(hits, entries) {
  const accepted = []
  const violations = []
  const used = new Set()
  for (const hit of hits) {
    const index = entries.findIndex(entry => hit.name === entry.prefix && hit.rule === entry.rule)
    if (index < 0) {
      violations.push(hit)
      continue
    }
    used.add(index)
    accepted.push({ hit, entry: entries[index] })
  }
  return { accepted, violations, used }
}

/**
 * 找出陈旧豁免：登记的文件确实在本次扫描面内，却没有产生任何命中。
 * 文件不在扫描面（部分产物、策略检查）时不算陈旧，避免误报。
 * @param entries - acceptedHits 登记条目。
 * @param used - 本次用到的条目下标集合。
 * @param sourceNames - 本次扫描到的文件名（产物内相对路径）。
 * @returns 陈旧条目列表。
 */
export function staleWaivers(entries, used, sourceNames) {
  const names = new Set(sourceNames)
  return entries
    .map((entry, index) => ({ entry, index }))
    .filter(({ entry, index }) => !used.has(index)
      && typeof entry?.prefix === 'string'
      && names.has(entry.prefix))
    .map(({ entry }) => entry)
}
