import { forwardRef } from 'react'
import type { LucideIcon, LucideProps } from 'lucide-react'

/**
 * Custom toolbar icon representing two vertical lines ("两条杠"),
 * corresponding to the 35m and 70m zone division lines rendered on the pitch canvas.
 */
const TwoBarsIconBase = forwardRef<SVGSVGElement, LucideProps>(
  function TwoBarsIcon(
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
        <line x1="4" y1="4" x2="4" y2="20" />
        <line x1="20" y1="4" x2="20" y2="20" />
      </svg>
    )
  }
)

export const TwoBarsIcon = TwoBarsIconBase as unknown as LucideIcon
