import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MatrixWindowSnapshot } from '@/lib/cross-window-sync'
import { QualifierMatrixWindow } from './QualifierMatrixWindow'
import { NO_FILTER } from '../utils/timelineFilter'

const bridge = vi.hoisted(() => ({
  handler: null as ((snapshot: unknown) => void) | null,
  requests: [] as unknown[],
}))

vi.mock('@/lib/cross-window-sync', () => ({
  onMatrixSnapshot: (handler: (snapshot: unknown) => void) => {
    bridge.handler = handler
    return Promise.resolve(() => {})
  },
  emitMatrixRequest: (request: unknown) => {
    bridge.requests.push(request)
    return Promise.resolve()
  },
}))

const setTitle = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ setTitle }),
}))

const writeText = vi.hoisted(() => vi.fn())
vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({ writeText }))

const won = { group: 'Outcome', text: 'Won' }
const lost = { group: 'Outcome', text: 'Lost' }
const seven = { group: 'Player', text: '7' }

function snapshot(
  change: Partial<MatrixWindowSnapshot> = {}
): MatrixWindowSnapshot {
  return {
    authorityId: 'main',
    sequence: 1,
    project: { id: 'p1', name: 'Match' },
    rows: {
      legacyFifa: false,
      mode: 'category',
      canSwitch: true,
    },
    filter: NO_FILTER,
    options: {
      kinds: [],
      sources: [null],
      teams: null,
      times: false,
      codes: [],
      qualifiers: [],
      shown: 3,
      total: 3,
    },
    matrix: {
      groups: ['Outcome', 'Player'],
      columns: [won, lost, seven],
      sections: [
        {
          source: null,
          rows: [
            { key: 'Build up', label: 'Build up', total: 3, counts: [2, 0, 1] },
          ],
          totals: [2, 0, 1],
          total: 3,
        },
      ],
    },
    hiddenGroups: [],
    playlist: null,
    blocked: null,
    ...change,
  }
}

const receive = (next: MatrixWindowSnapshot) =>
  act(() => bridge.handler?.(next))

async function renderWindow() {
  render(<QualifierMatrixWindow />)
  await act(async () => {})
}

beforeEach(() => {
  bridge.handler = null
  bridge.requests = []
  setTitle.mockReset().mockResolvedValue(undefined)
  writeText.mockReset().mockResolvedValue(undefined)
})

describe('QualifierMatrixWindow', () => {
  it('asks the main window for the matrix until it answers', async () => {
    vi.useFakeTimers()
    try {
      render(<QualifierMatrixWindow />)
      await act(async () => {})
      expect(screen.getByText('Connecting to the main window…')).toBeVisible()
      expect(bridge.requests).toEqual([{ kind: 'snapshot' }])
      act(() => vi.advanceTimersByTime(600))
      expect(bridge.requests).toHaveLength(2)
      receive(snapshot())
      act(() => vi.advanceTimersByTime(3000))
      expect(bridge.requests).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the matrix, its title and the counts, zero left empty', async () => {
    await renderWindow()
    receive(snapshot())
    expect(screen.getByRole('columnheader', { name: 'Outcome' })).toBeVisible()
    expect(screen.getByRole('columnheader', { name: 'Won' })).toBeVisible()
    expect(screen.getByRole('rowheader', { name: 'Build up' })).toBeVisible()
    const row = screen.getByRole('rowheader', {
      name: 'Build up',
    }).parentElement!
    expect(
      [...row.querySelectorAll('td')].map(cell => cell.textContent)
    ).toEqual(['3', '2', '', '1'])
    await waitFor(() => expect(setTitle).toHaveBeenCalledWith('Matrix — Match'))
  })

  it('plays a number in the main window', async () => {
    const user = userEvent.setup()
    await renderWindow()
    receive(snapshot())
    const row = screen.getByRole('rowheader', {
      name: 'Build up',
    }).parentElement!
    await user.click(row.querySelectorAll('td button')[1]!)
    expect(bridge.requests).toContainEqual({
      kind: 'play',
      projectId: 'p1',
      row: 'Build up',
      column: won,
    })
    await user.click(screen.getAllByRole('button', { name: '3' })[1]!)
    expect(bridge.requests).toContainEqual({
      kind: 'play',
      projectId: 'p1',
      row: null,
      column: null,
    })
  })

  it('ends each source’s rows in a total of its own', async () => {
    const user = userEvent.setup()
    await renderWindow()
    const phase = {
      key: 'FIFA:phase:PRESS',
      label: 'PRESS',
      total: 5,
      counts: [4, 0, 0],
    }
    const matrix = snapshot().matrix!
    receive(
      snapshot({
        matrix: {
          ...matrix,
          sections: [
            ...matrix.sections,
            { source: 'phase', rows: [phase], totals: [4, 0, 0], total: 5 },
          ],
        },
        playlist: { row: { source: null }, column: won, index: 0, count: 2 },
      })
    )
    expect(
      screen.getAllByRole('rowheader').map(header => header.textContent)
    ).toEqual(['Build up', 'My annotations', 'PRESS', 'FIFA phases'])
    expect(screen.getByText('My annotations · Outcome: Won')).toBeVisible()
    const pressed = screen
      .getAllByRole('button', { pressed: true })
      .filter(button => button.closest('td'))
    expect(pressed).toHaveLength(1)
    await user.click(screen.getAllByRole('button', { name: '5' })[1]!)
    expect(bridge.requests).toContainEqual({
      kind: 'play',
      projectId: 'p1',
      row: { source: 'phase' },
      column: null,
    })
  })

  it('keeps numbers from playing without a video and says why', async () => {
    await renderWindow()
    receive(snapshot({ blocked: 'noVideo' }))
    const number = screen.getAllByRole('button', { name: '2' })[0]!
    expect(number).toBeDisabled()
    expect(number).toHaveAttribute('title', 'No video to play')
  })

  it('shows the list being played and steers it', async () => {
    const user = userEvent.setup()
    await renderWindow()
    receive(
      snapshot({
        sequence: 2,
        playlist: {
          row: { key: 'Build up', label: 'Build up' },
          column: won,
          index: 0,
          count: 2,
        },
      })
    )
    expect(screen.getByText('Build up · Outcome: Won')).toBeVisible()
    expect(screen.getByText('1 / 2')).toBeVisible()
    expect(screen.getAllByRole('button', { name: '2' })[0]).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await user.click(screen.getByRole('button', { name: 'Next annotation' }))
    expect(bridge.requests).toContainEqual({
      kind: 'playlist',
      projectId: 'p1',
      action: 'next',
    })
  })

  it('ignores an older snapshot of the same main window', async () => {
    await renderWindow()
    receive(
      snapshot({ sequence: 3, filter: { ...NO_FILTER, qualifiers: [won] } })
    )
    receive(snapshot({ sequence: 2 }))
    expect(screen.getByText('Outcome: Won')).toBeVisible()
    // A main window that reloaded starts again.
    receive(snapshot({ authorityId: 'reloaded', sequence: 1 }))
    expect(screen.queryByText('Outcome: Won')).toBeNull()
  })

  it('changes the main window’s rows from its corner', async () => {
    const user = userEvent.setup()
    await renderWindow()
    receive(snapshot())
    await user.click(screen.getByRole('button', { name: 'Group tracks by' }))
    expect(bridge.requests).toContainEqual({
      kind: 'grouping',
      projectId: 'p1',
      mode: 'subcategory',
    })
  })

  it('changes the filter through the main window, as the Timeline’s panel does', async () => {
    const user = userEvent.setup()
    await renderWindow()
    receive(
      snapshot({
        filter: { ...NO_FILTER, qualifiers: [won] },
        options: {
          ...snapshot().options!,
          kinds: ['phase', 'event'],
          sources: [null, 'phase'],
          teams: { home: 'Reds' },
        },
      })
    )
    await user.click(screen.getByRole('button', { name: /Find and filter/ }))
    // The video is the main window's: no frame to go to from here.
    expect(
      screen.getByPlaceholderText('Search annotations and qualifiers')
    ).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'FIFA events' }))
    expect(bridge.requests).toContainEqual({
      kind: 'filter',
      projectId: 'p1',
      filter: {
        ...NO_FILTER,
        qualifiers: [won],
        sources: [null, 'phase', 'event'],
      },
    })
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Team' }),
      'Home (Reds)'
    )
    expect(bridge.requests).toContainEqual({
      kind: 'filter',
      projectId: 'p1',
      filter: { ...NO_FILTER, qualifiers: [won], team: 'home' },
    })
    await user.keyboard('{Escape}')
    await user.click(
      screen.getByRole('button', { name: 'Remove Outcome: Won' })
    )
    expect(bridge.requests).toContainEqual({
      kind: 'filter',
      projectId: 'p1',
      filter: NO_FILTER,
    })
  })

  it('hides a group through the main window', async () => {
    const user = userEvent.setup()
    await renderWindow()
    receive(snapshot())
    await user.click(screen.getByRole('button', { name: /Groups/ }))
    await user.click(
      await screen.findByRole('menuitemcheckbox', { name: 'Player' })
    )
    expect(bridge.requests).toContainEqual({
      kind: 'hiddenGroups',
      projectId: 'p1',
      groups: ['Player'],
    })
  })

  it('copies the matrix as text for a spreadsheet', async () => {
    const user = userEvent.setup()
    await renderWindow()
    receive(snapshot())
    const copy = screen.getByRole('button', { name: 'Copy' })
    expect(copy.textContent).toBe('')
    await user.click(copy)
    expect(writeText).toHaveBeenCalledWith(
      [
        '\tTotal\tOutcome: Won\tOutcome: Lost\tPlayer: 7',
        'Build up\t3\t2\t0\t1',
        'Total\t3\t2\t0\t1',
      ].join('\n')
    )
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeVisible()
  })

  it('asks for a project when the main window has none', async () => {
    await renderWindow()
    receive(snapshot({ project: null, matrix: null, rows: null, sequence: 4 }))
    expect(screen.getByText('Open a project in the main window')).toBeVisible()
  })
})
