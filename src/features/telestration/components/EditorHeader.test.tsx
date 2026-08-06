import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'

import { EditorHeader } from './EditorHeader'

describe('EditorHeader burn-in action', () => {
  it('turns the active export action into a clickable cancel control', () => {
    const onExportBurnIn = vi.fn()
    render(
      <EditorHeader
        burnInQuality="balanced"
        onBurnInQualityChange={() => undefined}
        isExportingBurnIn
        burnInProgress={42}
        onExportBurnIn={onExportBurnIn}
      />
    )

    const cancel = screen.getByRole('button', { name: /Cancel.*42%/ })
    expect(cancel).toBeEnabled()
    fireEvent.click(cancel)
    expect(onExportBurnIn).toHaveBeenCalledOnce()
  })
})
