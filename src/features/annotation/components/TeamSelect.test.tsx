import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { TeamSelect } from './TeamSelect'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { mockAnalysis, mockAnnotation } from '@/test/mocks'
import type { Annotation, Project } from '@/lib/bindings'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

const annotation: Annotation = { ...mockAnnotation, id: 'a', team: 'away' }
let setTeam: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.mocked(toast.error).mockClear()
  setTeam = vi.fn().mockResolvedValue(annotation)
  useProjectStore.setState({
    currentProject: { id: 'p', projectDir: '/project' } as Project,
  })
  useAnnotationStore.setState({
    annotations: [annotation],
    setTeam: setTeam as never,
  })
  useTrackingStore.setState({
    providerAnalysis: {
      ...mockAnalysis,
      teams: [{ teamId: 't1', side: 'Home', name: 'Reds' }],
      players: [],
      periodStarts: [],
      events: [],
    },
  })
})

describe('the Details panel’s team', () => {
  it('shows the team, by the dataset’s name when it has one', () => {
    render(<TeamSelect annotation={annotation} />)
    const select = screen.getByRole('combobox', { name: 'Team' })
    expect(select).toHaveValue('away')
    expect(
      screen.getAllByRole('option').map(option => option.textContent)
    ).toEqual(['None', 'Home (Reds)', 'Away'])
  })

  it('sets and clears the team through the store', async () => {
    render(<TeamSelect annotation={annotation} />)
    const select = screen.getByRole('combobox', { name: 'Team' })
    fireEvent.change(select, { target: { value: 'home' } })
    await waitFor(() =>
      expect(setTeam).toHaveBeenCalledWith('/project', 'a', 'home')
    )
    await waitFor(() => expect(select).toBeEnabled())
    fireEvent.change(select, { target: { value: '' } })
    await waitFor(() =>
      expect(setTeam).toHaveBeenLastCalledWith('/project', 'a', null)
    )
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('says so when the team is not saved', async () => {
    setTeam.mockResolvedValue(null)
    render(<TeamSelect annotation={annotation} />)
    fireEvent.change(screen.getByRole('combobox', { name: 'Team' }), {
      target: { value: 'home' },
    })
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('The team could not be saved')
    )
  })
})
