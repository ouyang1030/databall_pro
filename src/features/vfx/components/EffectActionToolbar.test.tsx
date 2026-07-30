import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import type { ManMarkEffect } from '../types'
import { EffectActionToolbar } from './EffectActionToolbar'

describe('EffectActionToolbar Man Marking', () => {
  it('shows the complete four-action row for a static pair', () => {
    const effect: ManMarkEffect = {
      id: 'mark',
      kind: 'manMark',
      defenderTrackId: 3,
      attackerTrackId: 7,
      tracking: false,
      defenderCenter: [0.3, 0.8],
      attackerCenter: [0.6, 0.75],
      ringStyle: 'rise-shadow',
    }

    render(
      <EffectActionToolbar
        effect={effect}
        dims={{ width: 640, height: 360, dpr: 1 }}
        onConfirm={vi.fn()}
        onTrack={vi.fn()}
        onDelete={vi.fn()}
        durationMs={5000}
        onSetDuration={vi.fn()}
      />
    )

    expect(screen.getAllByRole('button')).toHaveLength(4)
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Track player' })).toBeEnabled()
    expect(
      screen.getByRole('button', { name: 'Display duration' })
    ).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled()
  })
})
