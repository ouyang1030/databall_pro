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

describe('ButtonPropertiesPanel qualifier buttons', () => {
  const stored = () => useCodeWindowStore.getState().layout?.buttons[0]

  it('offer a group, and single choice for that group, instead of category fields', () => {
    seed({ buttonType: 'qualifier', label: 'Won', category: '' })
    render(<ButtonPropertiesPanel />)
    expect(screen.queryByText('Category')).not.toBeInTheDocument()
    const single = screen.getByLabelText('Single choice in this group')
    expect(single).toBeDisabled()
    // The explanation is a hover hint, not a line of text in the panel.
    expect(screen.getByTitle('Set a group first')).toBeInTheDocument()
    expect(screen.queryByText('Set a group first')).not.toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('e.g. Outcome'), {
      target: { value: 'Outcome' },
    })
    expect(stored()?.qualifierGroup).toBe('Outcome')
    expect(
      screen.getByTitle('A new value replaces the old one')
    ).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Single choice in this group'))
    expect(useCodeWindowStore.getState().layout?.qualifierGroups).toEqual([
      { name: 'Outcome', single: true },
    ])
    // One layout undo step, as any other button property.
    useCodeWindowStore.getState().undo()
    expect(useCodeWindowStore.getState().layout?.qualifierGroups ?? []).toEqual(
      []
    )
  })

  it('refuses either export separator in the text or the group', () => {
    seed({ buttonType: 'qualifier', label: 'Won', category: '' })
    render(<ButtonPropertiesPanel />)
    fireEvent.change(label(), { target: { value: '10 | 7' } })
    expect(stored()?.label).toBe('Won')
    expect(screen.getByRole('alert')).toHaveTextContent('"|"')
    fireEvent.change(screen.getByPlaceholderText('e.g. Outcome'), {
      target: { value: 'Out;come' },
    })
    expect(stored()?.qualifierGroup ?? null).toBeNull()
  })

  it('link several qualifier buttons to a code at once, in one undo step', () => {
    useCodeWindowStore.getState().reset()
    const base = {
      color: '#ffffff',
      subcategory: null,
      shortcut: null,
      x: 0,
      y: 0,
      width: 10,
      height: 5,
    }
    const qualifier = (id: string, label: string) =>
      ({
        ...base,
        id,
        label,
        category: '',
        buttonType: 'qualifier',
        qualifierGroup: 'GOALSCORER',
      }) as CodeButton
    useCodeWindowStore.setState({
      layout: {
        version: '1.0',
        buttons: [
          { ...base, id: 'goal', label: 'GOAL', category: 'GOAL' },
          qualifier('ana', 'Ana'),
          qualifier('bea', 'Bea'),
          qualifier('eve', 'Eve'),
        ],
      } as CodeWindowLayout,
      selectedButtonId: 'ana',
      selectedButtonIds: ['ana', 'bea', 'eve'],
    })
    render(<ButtonPropertiesPanel />)
    const links = () =>
      useCodeWindowStore
        .getState()
        .layout?.buttons.slice(1)
        .map(b => b.linkedCodes ?? null)
    const input = screen.getByLabelText('Show only for codes')
    // The layout's codes are offered.
    expect(
      [...document.querySelectorAll('#code-window-linked-codes option')].map(
        option => option.getAttribute('value')
      )
    ).toEqual(['GOAL'])
    fireEvent.change(input, { target: { value: 'GOAL' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(links()).toEqual([['GOAL'], ['GOAL'], ['GOAL']])
    // A code may not contain the export separator.
    fireEvent.change(input, { target: { value: 'GOAL; KICK' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('alert')).toHaveTextContent('";" is not allowed')
    expect(links()).toEqual([['GOAL'], ['GOAL'], ['GOAL']])
    useCodeWindowStore.getState().undo()
    expect(links()).toEqual([null, null, null])
  })

  it('link a text header, which names a group, as its buttons', () => {
    seed({ buttonType: 'text', label: 'GOALSCORER', category: '' })
    render(<ButtonPropertiesPanel />)
    const input = screen.getByLabelText('Show only for codes')
    fireEvent.change(input, { target: { value: 'GOAL' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(stored()?.linkedCodes).toEqual(['GOAL'])
  })

  it('unlink a code from the selected qualifier button', () => {
    seed({
      buttonType: 'qualifier',
      label: 'Ana',
      category: '',
      linkedCodes: ['GOAL', 'AAA_GOAL'],
    })
    render(<ButtonPropertiesPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Remove AAA_GOAL' }))
    expect(stored()?.linkedCodes).toEqual(['GOAL'])
    fireEvent.click(screen.getByRole('button', { name: 'Remove GOAL' }))
    expect(stored()?.linkedCodes ?? null).toBeNull()
  })

  it('turn a tag button into a qualifier button', () => {
    seed({})
    render(<ButtonPropertiesPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Qualifier' }))
    expect(stored()?.buttonType).toBe('qualifier')
  })
})
