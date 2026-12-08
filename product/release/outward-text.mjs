/**
 * 对外文案的内部信息检查。
 *
 * 发布正文（GitHub Release / CNB Release）是用户下载页，只能出现变更说明与
 * 已知边界；维护者台账（去化规则计数、露出面通道、偏离台账、门禁脚本名）
 * 一律属于 job summary，不得出现在这里。
 *
 * 这里只做纯文本判定，不做网络或文件读写，便于直接单测。
 */

/** 维护者台账词：命中任一即视为内部信息泄露。 */
const INTERNAL_LEDGER = [
  /品牌验收摘要/u,
  /acceptedHits/u,
  /露出面通道/u,
  /偏离台账/u,
  /标识符锚点/u,
  /去化扫描/u,
  /最近复核日期/u,
  /待上游/u,
  /扫描面与豁免台账/u,
  /verify-product:/u,
  /verify-runtime:/u,
  /verify-update-feed:/u,
  /verify-build:/u,
  /postflight:/u,
  /smoke-windows-installer:/u,
  /manual:/u,
]

/**
 * 列出正文里命中的内部台账标记。
 * @param text 待检查的对外文案。
 * @returns 命中的模式源码；空数组表示没有内部信息。
 */
export function internalLedgerHits(text) {
  if (typeof text !== 'string' || text === '') return []
  return INTERNAL_LEDGER.filter(pattern => pattern.test(text)).map(pattern => pattern.source)
}
