import { fireEvent, render, screen } from '@/test/test-utils'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SyncControls } from './SyncControls'

function editDrift(value: string, key: 'Enter' | 'Escape') {
  fireEvent.click(screen.getByRole('button', { name: '0.9999308' }))
  const input = screen.getByDisplayValue('0.9999308')
  fireEvent.change(input, { target: { value } })
  fireEvent.keyDown(input, { key })
}

describe('SyncControls reset', () => {
  it('saves the reset values right away', () => {
    const { saveSyncParams } = useTrackingStore.getState()
    const saved = vi.fn()
    useTrackingStore.setState({
      extent: null,
      syncOffset: 12,
      driftRate: 0.9999308,
      saveSyncParams: async () => {
        const { syncOffset, driftRate } = useTrackingStore.getState()
        saved({ syncOffset, driftRate })
      },
    })
    render(<SyncControls />)

    fireEvent.click(screen.getByRole('button', { name: 'Reset' }))

    expect(saved).toHaveBeenCalledExactlyOnceWith({
      syncOffset: 0,
      driftRate: 1,
    })
    useTrackingStore.setState({ saveSyncParams })
  })
})

describe('SyncControls drift rate', () => {
  beforeEach(() => {
    useTrackingStore.setState({ driftRate: 0.9999308 })
  })

  it('shows a fitted rate with all its decimals', () => {
    render(<SyncControls />)
    expect(
      screen.getByRole('button', { name: '0.9999308' })
    ).toBeInTheDocument()
  })

  it('shows three decimals for a rate on the 0.001 step grid', () => {
    useTrackingStore.setState({ driftRate: 1 })
    render(<SyncControls />)
    expect(screen.getByRole('button', { name: '1.000' })).toBeInTheDocument()
  })

  it('commits a typed seven-decimal rate on Enter', () => {
    render(<SyncControls />)
    editDrift('0.9999721', 'Enter')
    expect(useTrackingStore.getState().driftRate).toBe(0.9999721)
    expect(
      screen.getByRole('button', { name: '0.9999721' })
    ).toBeInTheDocument()
  })

  it('keeps the rate when editing is cancelled with Escape', () => {
    render(<SyncControls />)
    editDrift('0.5', 'Escape')
    expect(useTrackingStore.getState().driftRate).toBe(0.9999308)
    expect(
      screen.getByRole('button', { name: '0.9999308' })
    ).toBeInTheDocument()
  })

  it('ignores input that is not a positive number', () => {
    render(<SyncControls />)
    editDrift('-1', 'Enter')
    expect(useTrackingStore.getState().driftRate).toBe(0.9999308)
  })

  it('steps by 0.001 without losing precision', () => {
    render(<SyncControls />)
    fireEvent.click(screen.getByTitle('+0.001'))
    expect(useTrackingStore.getState().driftRate).toBe(1.0009308)
    expect(
      screen.getByRole('button', { name: '1.0009308' })
    ).toBeInTheDocument()
  })
})
