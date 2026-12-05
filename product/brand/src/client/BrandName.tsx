/**
 * 元多叶品牌名：侧栏展开态的品牌文字。品牌名为固定产品标识，不走语言包，
 * 因而无需接管 locale 命名空间。
 */
import type { JSX } from 'react'

/**
 * 绘制品牌名与英文标注。
 * @returns 品牌名文本（装饰性，宿主已标注 aria-hidden）。
 */
export function BrandName(): JSX.Element {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'baseline', gap: '6px', whiteSpace: 'nowrap' }}>
      <span style={{ fontSize: '18px', fontWeight: 600, letterSpacing: '0.5px' }}>元多叶</span>
      <span style={{ fontSize: '10px', fontWeight: 600, letterSpacing: '2px', opacity: 0.55 }}>FRONDOVA</span>
    </span>
  )
}
