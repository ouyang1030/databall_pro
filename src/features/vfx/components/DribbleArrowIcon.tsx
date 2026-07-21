import { forwardRef } from 'react'
import type { LucideIcon, LucideProps } from 'lucide-react'

/**
 * Toolbar icon for the dribble (wavy) arrow: a sine-wave shaft ending in an
 * arrowhead — the football shorthand for a player carrying the ball.
 * API-compatible with lucide icons so the tool registry keeps one `icon` type.
 */
const DribbleArrowIconBase = forwardRef<SVGSVGElement, LucideProps>(
  function DribbleArrowIcon(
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
        {/* Wavy shaft */}
        <path d="M2 13 Q 5 8 8 13 T 14 13 T 18 12" />
        {/* Arrowhead at the end */}
        <path d="M15.5 9.5 L 19 11.5 L 16.5 14.5" />
      </svg>
    )
  }
)

export const DribbleArrowIcon = DribbleArrowIconBase as unknown as LucideIcon
