import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { ShineControls } from './ShineControls'

describe('ShineControls', () => {
  it('shows the shared blue outer frame on the selected colour', () => {
    const onChange = vi.fn()
    render(
      <ShineControls
        value={{ shape: 'circle', color: '#ef4444' }}
        onChange={onChange}
      />
    )

    const red = screen.getByRole('button', { name: '#ef4444' })
    expect(red).toHaveAttribute('aria-pressed', 'true')
    expect(red).toHaveClass('ring-sky-400')

    fireEvent.click(screen.getByRole('button', { name: '#3b82f6' }))
    expect(onChange).toHaveBeenCalledWith({
      shape: 'circle',
      color: '#3b82f6',
    })
  })
})
