import { createLucideIcon } from 'lucide-react'

/**
 * Toolbar icon for the dribble (wavy) arrow: a sine-wave shaft ending in an
 * arrowhead — the football shorthand for a player carrying the ball.
 * Built with lucide's own factory, so it takes every lucide prop
 * (`absoluteStrokeWidth` included) and the tool registry keeps one `icon` type.
 */
export const DribbleArrowIcon = createLucideIcon('DribbleArrow', [
  // Wavy shaft
  ['path', { d: 'M2 13 Q 5 8 8 13 T 14 13 T 18 12', key: 'shaft' }],
  // Arrowhead at the end
  ['path', { d: 'M15.5 9.5 L 19 11.5 L 16.5 14.5', key: 'head' }],
])
