import { createLucideIcon } from 'lucide-react'

/**
 * Custom toolbar icon for the lob (arc3d) arrow: a parabolic flight path
 * with an arrowhead at the landing and an elliptical shadow beneath it —
 * reads as "ball lifted over players" at 16 px, which the generic Spline
 * glyph never did. Built with lucide's own factory, so it takes every lucide
 * prop and the tool registry keeps a single `icon` type. The shadow fills
 * with `currentColor`, the colour every call site sets through `className`.
 */
export const LobArrowIcon = createLucideIcon('LobArrow', [
  // Parabolic flight path
  ['path', { d: 'M3 16 Q 11 2 19 11', key: 'path' }],
  // Arrowhead at the landing, following the descent tangent
  ['path', { d: 'M14.6 10.6 L 19 11 L 16.7 6.8', key: 'head' }],
  // Ground shadow under the landing point
  [
    'ellipse',
    {
      cx: '18',
      cy: '20',
      rx: '3.4',
      ry: '1.2',
      fill: 'currentColor',
      stroke: 'none',
      opacity: '0.35',
      key: 'shadow',
    },
  ],
])
