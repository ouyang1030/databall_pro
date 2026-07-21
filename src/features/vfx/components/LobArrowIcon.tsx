import { forwardRef } from 'react'
import type { LucideIcon, LucideProps } from 'lucide-react'

/**
 * Custom toolbar icon for the lob (arc3d) arrow: a parabolic flight path
 * with an arrowhead at the landing and an elliptical shadow beneath it —
 * reads as "ball lifted over players" at 16 px, which the generic Spline
 * glyph never did. API-compatible with lucide icons so the tool registry
 * keeps a single `icon` type.
 */
const LobArrowIconBase = forwardRef<SVGSVGElement, LucideProps>(
  function LobArrowIcon(
    { color = 'currentColor', size = 24, strokeWidth = 2, ...rest },
    ref
  ) {
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        {...rest}
      >
        {/* Parabolic flight path */}
        <path d="M3 16 Q 11 2 19 11" />
        {/* Arrowhead at the landing, following the descent tangent */}
        <path d="M14.6 10.6 L 19 11 L 16.7 6.8" />
        {/* Ground shadow under the landing point */}
        <ellipse
          cx="18"
          cy="20"
          rx="3.4"
          ry="1.2"
          fill={color}
          stroke="none"
          opacity="0.35"
        />
      </svg>
    )
  }
)

export const LobArrowIcon = LobArrowIconBase as unknown as LucideIcon
