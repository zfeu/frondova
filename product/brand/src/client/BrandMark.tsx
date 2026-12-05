/**
 * 元多叶品牌图形：由上一版 `apps/desktop/resources/icon.svg` 的蕨形标提取而来，
 * 以 currentColor 绘制，随主题与宿主容器的文字色自动适配。
 *
 * 结构约定：茎与各羽叶带 fdv-* 分组类（茎 fdv-stem、羽叶 fdv-frond），供品牌
 * 动效（入场「破土·展叶」、呼吸）按组定址——类本身无样式，纯 CSS 缺席时
 * 图形完全静态，不影响任何宿主。
 */
import type { JSX } from 'react'

/** 品牌图形入参：宿主给定的方形边长，可选宿主几何类名。 */
export interface BrandMarkProps {
  /** 边长（px）。 */
  size: number
  /** 宿主用于保持周围标识几何的类名。 */
  className?: string | undefined
}

/**
 * 绘制蕨形品牌标。
 * @param props - 边长与可选宿主类名。
 * @returns 装饰性 SVG（aria-hidden）。
 */
export function BrandMark({ size, className }: BrandMarkProps): JSX.Element {
  return (
    <svg width={size} height={size} viewBox="60 109 904 734" fill="none" className={className}
      aria-hidden="true" focusable="false">
      <g transform="translate(512 583) scale(1.4)" fill="currentColor">
        <g className="fdv-stem"><rect x="-15" y="-118" width="30" height="278" rx="15" /></g>
        <g className="fdv-frond a1"><g transform="rotate(-68)"><path d="M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z" opacity="0.62" /></g></g>
        <g className="fdv-frond a2"><g transform="rotate(-34)"><path d="M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z" opacity="0.82" /></g></g>
        <g className="fdv-frond a3"><path d="M0 0 C -48 -98 -56 -216 0 -330 C 56 -216 48 -98 0 0 Z" /></g>
        <g className="fdv-frond a4"><g transform="rotate(34)"><path d="M0 0 C -46 -92 -54 -204 0 -310 C 54 -204 46 -92 0 0 Z" opacity="0.82" /></g></g>
        <g className="fdv-frond a5"><g transform="rotate(68)"><path d="M0 0 C -44 -84 -50 -190 0 -286 C 50 -190 44 -84 0 0 Z" opacity="0.62" /></g></g>
      </g>
    </svg>
  )
}
