import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CodeButton } from './CodeButton'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import type { CodeButton as CodeButtonType } from '@/lib/bindings'

const won: CodeButtonType = {
  id: 'won',
  label: 'Won',
  color: '#607D8B',
  x: 0,
  y: 0,
  width: 10,
  height: 5,
  category: '',
  subcategory: null,
  parentId: null,
  shortcut: null,
  zIndex: 0,
  buttonType: 'qualifier',
  qualifierGroup: 'Outcome',
}

describe('qualifier button highlight', () => {
  beforeEach(() => {
    useCodeWindowStore.getState().reset()
  })

  it('is lit while the target has the qualifier', () => {
    useCodeWindowStore.setState({
      targetQualifiers: [{ group: 'Outcome', text: 'Won' }],
    })
    render(<CodeButton button={won} isRecording={false} onToggle={vi.fn()} />)
    const button = screen.getByRole('button', { name: /Won/ })
    expect(button).toHaveAttribute('aria-pressed', 'true')
    expect(button).toHaveAttribute('title', 'Outcome: Won')
  })

  it('is not lit for another group or without a target', () => {
    useCodeWindowStore.setState({
      targetQualifiers: [{ group: 'Result', text: 'Won' }],
    })
    const { rerender } = render(
      <CodeButton button={won} isRecording={false} onToggle={vi.fn()} />
    )
    expect(screen.getByRole('button', { name: /Won/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
    useCodeWindowStore.setState({ targetQualifiers: null })
    rerender(<CodeButton button={won} isRecording={false} onToggle={vi.fn()} />)
    expect(screen.getByRole('button', { name: /Won/ })).toHaveAttribute(
      'aria-pressed',
      'false'
    )
  })
})
