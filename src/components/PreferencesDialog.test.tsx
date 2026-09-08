import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import i18n from '@/i18n/config'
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

  // The language <Select> is controlled. If its `value` stops tracking the
  // active language, Radix sees the pick as a no-op and never fires
  // onValueChange — so whichever language the app booted in becomes
  // unreachable from this dialog.
  it('language select follows changeLanguage', async () => {
    await act(async () => {
      await i18n.changeLanguage('en')
    })
    useUIStore.setState({ preferencesOpen: true })
    renderComponent()

    const trigger = screen.getByLabelText(/Language/i, { selector: 'button' })
    expect(trigger).toHaveTextContent('English')

    await act(async () => {
      await i18n.changeLanguage('zh')
    })
    expect(trigger).toHaveTextContent('简体中文')

    await act(async () => {
      await i18n.changeLanguage('en')
    })
    expect(trigger).toHaveTextContent('English')
  })
})

afterEach(async () => {
  await act(async () => {
    await i18n.changeLanguage('en')
  })
})
