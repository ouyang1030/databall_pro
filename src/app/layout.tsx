/**
 * App Layout
 *
 * Root layout wrapper for the application.
 * Renders children within the main application shell.
 */

import type { ReactNode } from 'react'

interface LayoutProps {
  children: ReactNode
}

export function Layout({ children }: LayoutProps) {
  return <>{children}</>
}
