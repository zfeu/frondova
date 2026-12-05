/**
 * 元多叶品牌图形的首屏变体：与侧栏 logo 完全同一竖置蕨形，仅按宿主
 * hero 槽位的视觉层级放大（宿主传 34，×1.5 ≈ 51px，与 26px headline
 * 同行时视觉分量对齐官方 34×25 鲸鱼标的设计意图）。
 *
 * 品牌纪律：所有产品标识必须是同一图形，只允许尺寸不同——不旋转、
 * 不变形、不做变体。
 */
import type { JSX } from 'react'
import { BrandMark } from './BrandMark.tsx'

/** hero 槽位宿主传参（与 sidebar.brand.mark 同一所有者接口）。 */
export interface HeroBrandMarkProps {
  /** 宿主给定的边长（34），按固定比例放大后使用。 */
  size: number
  /** 宿主样式类（css.fish：主墨色 + 悬停动画），透传给内部 SVG。 */
  className?: string | undefined
}

/** 宿主尺寸到 hero 视觉尺寸的放大系数。 */
const HERO_SCALE = 1.5

/**
 * 绘制放大的竖置蕨形品牌标（与侧栏 logo 同一图形）。
 * @param props - 宿主传参。
 * @returns 蕨形 SVG（aria-hidden 由内部 BrandMark 承担）。
 */
export function HeroBrandMark({ size, className }: HeroBrandMarkProps): JSX.Element {
  return (
    <span className="frondova-hero">
      <BrandMark size={Math.round(size * HERO_SCALE)} className={className} />
    </span>
  )
}
