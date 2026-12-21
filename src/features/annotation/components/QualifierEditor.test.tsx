import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QualifierEditor } from './QualifierEditor'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import type { Annotation, CodeButton, Project } from '@/lib/bindings'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const annotation: Annotation = {
  id: 'a',
  projectId: 'p',
  category: 'Attacking',
  subcategory: null,
  label: 'Build up',
  startFrame: 1,
  endFrame: 9,
  coderId: 'user',
  schemeVersion: 'v1',
  notes: null,
  qualifiers: [
    { group: null, text: 'Review' },
    { group: 'Outcome', text: 'Won' },
    { group: 'Player', text: '10' },
  ],
  team: null,
  clipPath: null,
  createdAt: '',
  updatedAt: '',
}
const qualifierButton = (
  id: string,
  label: string,
  group: string
): CodeButton => ({
  id,
  label,
  color: '#E91E63',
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
  qualifierGroup: group,
})
let setQualifiers: ReturnType<typeof vi.fn>

beforeEach(() => {
  setQualifiers = vi.fn().mockResolvedValue(annotation)
  useProjectStore.setState({
    currentProject: { id: 'p', projectDir: '/project' } as Project,
  })
  useAnnotationStore.setState({
    annotations: [annotation],
    setQualifiers: setQualifiers as never,
  })
  useCodeWindowStore.setState({ layout: null })
})

const rows = () => screen.getAllByRole('listitem')

describe('QualifierEditor', () => {
  it('shows one line per group, ungrouped qualifiers last, and a count', () => {
    render(<QualifierEditor annotation={annotation} />)
    expect(rows().map(row => row.textContent)).toEqual([
      'OutcomeWon',
      'Player10',
      'No groupReview',
    ])
    expect(screen.getByText('3')).toBeInTheDocument()
  })

  it('removes a qualifier with its ×', async () => {
    render(<QualifierEditor annotation={annotation} />)
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Remove Outcome: Won'))
    })
    expect(setQualifiers).toHaveBeenCalledWith('/project', 'a', [
      { group: null, text: 'Review' },
      { group: 'Player', text: '10' },
    ])
  })

  it('adds a typed qualifier and keeps the group for the next one', async () => {
    render(<QualifierEditor annotation={annotation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument()
    const group = screen.getByLabelText('Group (optional)')
    const text = screen.getByLabelText('Qualifier')
    fireEvent.change(group, { target: { value: ' Player ' } })
    fireEvent.change(text, { target: { value: ' 7 ' } })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    })
    expect(setQualifiers).toHaveBeenCalledWith('/project', 'a', [
      ...annotation.qualifiers,
      { group: 'Player', text: '7' },
    ])
    expect(group).toHaveValue(' Player ')
    expect(text).toHaveValue('')
  })

  it('offers the Code Window qualifier buttons it lacks, by their own rule', async () => {
    useCodeWindowStore.setState({
      layout: {
        version: '1',
        buttons: [
          qualifierButton('won', 'Won', 'Outcome'),
          qualifierButton('lost', 'Lost', 'Outcome'),
          qualifierButton('seven', '7', 'Player'),
          qualifierButton('zone', 'Left', 'Zone'),
        ],
        qualifierGroups: [{ name: 'Outcome', single: true }],
      },
    })
    render(<QualifierEditor annotation={annotation} />)
    // Won is applied, so only Lost is offered beside it; Zone gets a line.
    expect(rows().map(row => row.textContent)).toEqual([
      'OutcomesingleWonLost',
      'Player107',
      'ZoneLeft',
      'No groupReview',
    ])
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add Outcome: Lost' }))
    })
    expect(setQualifiers).toHaveBeenLastCalledWith('/project', 'a', [
      { group: null, text: 'Review' },
      { group: 'Player', text: '10' },
      { group: 'Outcome', text: 'Lost' },
    ])
  })

  it('offers a linked qualifier button only for its codes', () => {
    useCodeWindowStore.setState({
      layout: {
        version: '1',
        buttons: [
          {
            ...qualifierButton('lost', 'Lost', 'Outcome'),
            linkedCodes: ['Attacking'],
          },
          {
            ...qualifierButton('throw', 'Long', 'Throw'),
            linkedCodes: ['THROW IN'],
          },
        ],
      },
    })
    render(<QualifierEditor annotation={annotation} />)
    expect(
      screen.getByRole('button', { name: 'Add Outcome: Lost' })
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add Throw: Long' })).toBeNull()
  })

  it('replaces the value of a single-choice group when one is typed', async () => {
    useCodeWindowStore.setState({
      layout: {
        version: '1',
        buttons: [],
        qualifierGroups: [{ name: 'Outcome', single: true }],
      },
    })
    render(<QualifierEditor annotation={annotation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.change(screen.getByLabelText('Group (optional)'), {
      target: { value: 'Outcome' },
    })
    fireEvent.change(screen.getByLabelText('Qualifier'), {
      target: { value: 'Lost' },
    })
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    })
    expect(setQualifiers).toHaveBeenCalledWith('/project', 'a', [
      { group: null, text: 'Review' },
      { group: 'Player', text: '10' },
      { group: 'Outcome', text: 'Lost' },
    ])
  })

  it('says why a typed qualifier cannot be added', () => {
    render(<QualifierEditor annotation={annotation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    const text = screen.getByLabelText('Qualifier')
    fireEvent.change(text, { target: { value: '10 | 7' } })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    fireEvent.change(text, { target: { value: 'Review' } })
    expect(
      screen.getByText('This annotation already has it')
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  })

  it('takes one change at a time', async () => {
    let finish: (value: Annotation) => void = () => {}
    setQualifiers.mockReturnValueOnce(
      new Promise<Annotation>(resolve => (finish = resolve))
    )
    render(<QualifierEditor annotation={annotation} />)
    fireEvent.click(screen.getByLabelText('Remove Outcome: Won'))
    expect(screen.getByLabelText('Remove Player: 10')).toBeDisabled()
    fireEvent.click(screen.getByLabelText('Remove Player: 10'))
    expect(setQualifiers).toHaveBeenCalledTimes(1)
    await act(async () => finish(annotation))
    expect(screen.getByLabelText('Remove Player: 10')).toBeEnabled()
  })

  it('closes the add form on Escape', () => {
    render(<QualifierEditor annotation={annotation} />)
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    fireEvent.keyDown(screen.getByLabelText('Qualifier'), { key: 'Escape' })
    expect(screen.queryByLabelText('Qualifier')).not.toBeInTheDocument()
  })

  it('invites adding when there is nothing yet', () => {
    const bare = { ...annotation, qualifiers: [] }
    useAnnotationStore.setState({ annotations: [bare] })
    render(<QualifierEditor annotation={bare} />)
    const section = screen.getByText(/No qualifiers yet/)
    expect(
      within(section.parentElement!).getByRole('button')
    ).toHaveTextContent('Add')
  })
})
