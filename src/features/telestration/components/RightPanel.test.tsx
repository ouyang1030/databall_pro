import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'

import { useVfxStore } from '@/features/vfx/store/vfxStore'
import { RightPanel } from './RightPanel'

beforeEach(() => {
  useVfxStore.setState(state => ({
    selectedTool: 'none',
    defaults: {
      ...state.defaults,
      freeForm: { color: '#facc15', width: 4 },
      timer: { color: '#facc15', fontSize: 28 },
    },
  }))
})

describe('RightPanel Basic tool properties', () => {
  it('opens Free Form properties and remembers color and stroke width', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Free form'))
    expect(screen.getByText('Stroke width')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('#ef4444'))
    fireEvent.click(screen.getByRole('button', { name: 'Thick' }))

    expect(useVfxStore.getState().selectedTool).toBe('freeForm')
    expect(useVfxStore.getState().defaults.freeForm).toEqual({
      color: '#ef4444',
      width: 7,
    })
  })

  it('opens Timer properties and remembers label color and size', () => {
    render(<RightPanel />)

    fireEvent.click(screen.getByTitle('Timer'))
    expect(screen.getByText('Text size')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('#3b82f6'))
    fireEvent.click(screen.getByRole('button', { name: '36px' }))

    expect(useVfxStore.getState().selectedTool).toBe('timer')
    expect(useVfxStore.getState().defaults.timer).toEqual({
      color: '#3b82f6',
      fontSize: 36,
    })
  })
})
