import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import { PreferencesDialog } from './PreferencesDialog'
import { useUIStore } from '@/shared/stores/uiStore'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

vi.mock('@/hooks/use-theme', () => ({
  useTheme: () => ({
    theme: 'dark',
    setTheme: vi.fn(),
  }),
}))

vi.mock('@/services/preferences', () => ({
  usePreferences: () => ({
    data: {
      theme: 'dark',
      pitch_appearance: 'schematic',
      language: 'en',
    },
  }),
  useUpdatePreferences: () => ({
    mutate: vi.fn(),
  }),
}))

function renderComponent() {
  const queryClient = new QueryClient()
  return render(
    <QueryClientProvider client={queryClient}>
      <PreferencesDialog />
    </QueryClientProvider>
  )
}

describe('PreferencesDialog', () => {
  it('renders preferences dialog when preferencesOpen is true', () => {
    useUIStore.setState({ preferencesOpen: true })
    renderComponent()

    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('does not render dialog content when preferencesOpen is false', () => {
    useUIStore.setState({ preferencesOpen: false })
    renderComponent()

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
