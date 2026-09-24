import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { ButtonPropertiesPanel } from './ButtonPropertiesPanel'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import type { CodeButton, CodeWindowLayout } from '@/lib/bindings'

function seed(button: Partial<CodeButton>) {
  useCodeWindowStore.getState().reset()
  useCodeWindowStore.setState({
    layout: {
      version: '1.0',
      buttons: [
        {
          id: 'b',
          label: 'Press',
          color: '#ffffff',
          category: 'Defense',
          subcategory: null,
          shortcut: null,
          buttonType: 'tag',
          x: 0,
          y: 0,
          width: 10,
          height: 5,
          ...button,
        } as CodeButton,
      ],
    } as CodeWindowLayout,
    selectedButtonId: 'b',
    selectedButtonIds: ['b'],
  })
}

const label = () => screen.getAllByRole('textbox')[0] as HTMLInputElement
const storedLabel = () =>
  useCodeWindowStore.getState().layout?.buttons[0]?.label

describe('ButtonPropertiesPanel tag separator', () => {
  beforeEach(() => seed({}))

  it('refuses a semicolon in a tag button label and says why', () => {
    render(<ButtonPropertiesPanel />)
    fireEvent.change(label(), { target: { value: 'Press; high' } })

    expect(storedLabel()).toBe('Press')
    expect(screen.getByRole('alert')).toHaveTextContent('";" is not allowed')

    fireEvent.change(label(), { target: { value: 'Press high' } })
    expect(storedLabel()).toBe('Press high')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('flags an existing label that already contains one', () => {
    seed({ label: 'Legacy; label' })
    render(<ButtonPropertiesPanel />)
    expect(screen.getByRole('alert')).toBeInTheDocument()
  })

  it('leaves text headers free-form', () => {
    seed({ buttonType: 'text' })
    render(<ButtonPropertiesPanel />)
    fireEvent.change(label(), { target: { value: 'Phase; notes' } })
    expect(storedLabel()).toBe('Phase; notes')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
