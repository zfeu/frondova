/**
 * 列出正文里命中的内部台账标记。
 * @param text 待检查的对外文案。
 * @returns 命中的模式源码；空数组表示没有内部信息。
 */
export function internalLedgerHits(text: string): string[]
