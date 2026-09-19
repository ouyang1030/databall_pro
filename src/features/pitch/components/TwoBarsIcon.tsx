import { createLucideIcon } from 'lucide-react'

/**
 * Custom toolbar icon representing two vertical lines ("两条杠"),
 * corresponding to the 35m and 70m zone division lines rendered on the pitch canvas.
 */
export const TwoBarsIcon = createLucideIcon('TwoBars', [
  ['line', { x1: '4', y1: '4', x2: '4', y2: '20', key: 'left' }],
  ['line', { x1: '20', y1: '4', x2: '20', y2: '20', key: 'right' }],
])
