import type { SVGProps } from 'react'

/**
 * Window control icons for Windows-style title bars.
 *
 * macOS uses native traffic lights via `titleBarStyle: 'overlay'`, so its
 * SVG counterparts have been removed (see git history if you need them).
 */

export const WindowsIcons = {
  minimize: (props: SVGProps<SVGSVGElement>) => (
    <svg
      width="10"
      height="1"
      viewBox="0 0 10 1"
      fill="currentColor"
      {...props}
    >
      <rect width="10" height="1" />
    </svg>
  ),
  maximize: (props: SVGProps<SVGSVGElement>) => (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      {...props}
    >
      <rect x="0.5" y="0.5" width="9" height="9" strokeWidth="1" />
    </svg>
  ),
  restore: (props: SVGProps<SVGSVGElement>) => (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      {...props}
    >
      {/* Back window */}
      <path d="M2 0.5h7.5v7.5" strokeWidth="1" />
      {/* Front window */}
      <rect x="0.5" y="2.5" width="7" height="7" strokeWidth="1" />
    </svg>
  ),
  close: (props: SVGProps<SVGSVGElement>) => (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      fill="none"
      stroke="currentColor"
      {...props}
    >
      <path d="M0 0L10 10M10 0L0 10" strokeWidth="1" />
    </svg>
  ),
}
