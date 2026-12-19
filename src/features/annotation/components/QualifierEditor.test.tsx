import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { QualifierEditor } from './QualifierEditor'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import type { Annotation, Project } from '@/lib/bindings'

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
    { group: 'Outcome', text: 'Won' },
    { group: null, text: 'Review' },
  ],
  clipPath: null,
  createdAt: '',
  updatedAt: '',
}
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

describe('QualifierEditor', () => {
  it('lists the qualifiers and removes one', () => {
    render(<QualifierEditor annotation={annotation} />)
    expect(screen.getByText('Won')).toBeInTheDocument()
    expect(screen.getByText('Review')).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Remove Outcome: Won'))
    expect(setQualifiers).toHaveBeenCalledWith('/project', 'a', [
      { group: null, text: 'Review' },
    ])
  })

  it('adds a qualifier with a trimmed group and text', () => {
    render(<QualifierEditor annotation={annotation} />)
    fireEvent.change(screen.getByLabelText('Group (optional)'), {
      target: { value: ' Player ' },
    })
    fireEvent.change(screen.getByLabelText('Qualifier'), {
      target: { value: ' 10 ' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(setQualifiers).toHaveBeenCalledWith('/project', 'a', [
      ...annotation.qualifiers,
      { group: 'Player', text: '10' },
    ])
  })

  it('refuses a separator and a duplicate', () => {
    render(<QualifierEditor annotation={annotation} />)
    const text = screen.getByLabelText('Qualifier')
    fireEvent.change(text, { target: { value: '10 | 7' } })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    fireEvent.change(text, { target: { value: 'Review' } })
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
  })
})
