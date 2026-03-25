/**
 * App Providers
 *
 * Wraps the application with necessary context providers.
 * QueryClientProvider and other wrappers are configured here.
 */

import type { ReactNode } from 'react'

interface ProvidersProps {
  children: ReactNode
}

export function Providers({ children }: ProvidersProps) {
  // QueryClientProvider is already configured in the template's main entry
  // Add additional providers here as needed
  return <>{children}</>
}
