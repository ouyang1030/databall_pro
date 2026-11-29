import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { ReliabilityDialog } from './ReliabilityDialog'
import { AnnotationCsvError, calculateKappa } from '../utils/kappa'
import {
  bootstrapKappaCI,
  calculateBinaryIndices,
  calculateFleissKappa,
  calculateTemporalIoU,
} from '../utils/reliability'
import type {
  ReliabilityWorkerRequest,
  ReliabilityWorkerResponse,
} from '../utils/reliabilityWorkerTypes'

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))

let holdWorkerResults = false
const pendingWorkerReplies: (() => void)[] = []

class TestReliabilityWorker {
  onmessage: ((event: MessageEvent<ReliabilityWorkerResponse>) => void) | null =
    null
  onerror: ((event: ErrorEvent) => void) | null = null
  onmessageerror: ((event: MessageEvent) => void) | null = null
  private stopped = false

  postMessage(request: ReliabilityWorkerRequest) {
    const deliver = () => {
      if (this.stopped) return
      let response: ReliabilityWorkerResponse
      try {
        if (request.kind === 'pair') {
          const { textA, textB, targetColumn } = request
          response = {
            kind: 'pair',
            result: calculateKappa(textA, textB, targetColumn),
            iou: calculateTemporalIoU(textA, textB, targetColumn),
            binary: calculateBinaryIndices(textA, textB, targetColumn),
            ci: bootstrapKappaCI(textA, textB, targetColumn, {
              iterations: 500,
            }),
          }
        } else {
          response = {
            kind: 'fleiss',
            result: calculateFleissKappa(request.texts, request.targetColumn),
          }
        }
      } catch (error) {
        response = {
          kind: 'error',
          message: String(error),
          ...(error instanceof AnnotationCsvError ? { code: error.code } : {}),
        }
      }
      this.onmessage?.({
        data: response,
      } as MessageEvent<ReliabilityWorkerResponse>)
    }
    if (holdWorkerResults) pendingWorkerReplies.push(deliver)
    else setTimeout(deliver, 0)
  }

  terminate() {
    this.stopped = true
  }
}

vi.stubGlobal('Worker', TestReliabilityWorker)

afterEach(() => {
  holdWorkerResults = false
  pendingWorkerReplies.length = 0
})

const longLabel = 'A long annotation label that must remain readable in results'
const csv = [
  'Frame,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label',
  `0,0,Attack,Pass,${longLabel}`,
  '1,0.04,Attack,Shot,Shot',
  `2,0.08,Attack,Pass,${longLabel}`,
].join('\n')

function raterFile(name: string, content = csv) {
  const file = new File([content], name, { type: 'text/csv' })
  // jsdom's File does not implement Blob.text().
  Object.defineProperty(file, 'text', { value: async () => content })
  return file
}

describe('ReliabilityDialog', () => {
  it('shows only a spinner while analyzing and restores the button afterward', async () => {
    const user = userEvent.setup()
    let complete!: (text: string) => void
    const slow = new File([csv], 'slow.csv', { type: 'text/csv' })
    Object.defineProperty(slow, 'text', {
      value: () => new Promise<string>(resolve => (complete = resolve)),
    })
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.upload(screen.getByLabelText(/Rater A/), slow)
    await user.upload(screen.getByLabelText(/Rater B/), raterFile('b.csv'))

    const button = screen.getByRole('button', { name: 'Analyze agreement' })
    await user.click(button)
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button.querySelector('svg.animate-spin')).toBeInTheDocument()
    expect(button).toHaveTextContent('Analyze agreement')

    await act(async () => complete(csv))
    await screen.findByRole('table', { name: 'Confusion Matrix' })
    expect(button).toBeEnabled()
    expect(button).toHaveAttribute('aria-busy', 'false')
    expect(button.querySelector('svg.animate-spin')).not.toBeInTheDocument()
  })

  it('restores the button and displays a CSV error from the worker', async () => {
    const user = userEvent.setup()
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.upload(screen.getByLabelText(/Rater A/), raterFile('a.csv'))
    await user.upload(
      screen.getByLabelText(/Rater B/),
      raterFile('bad.csv', 'Frame,Annotation_Label\n0,"unfinished')
    )

    const button = screen.getByRole('button', { name: 'Analyze agreement' })
    await user.click(button)
    expect(
      await screen.findByText('CSV contains an unclosed quoted field.')
    ).toBeVisible()
    expect(button).toBeEnabled()
    expect(button.querySelector('svg.animate-spin')).not.toBeInTheDocument()
  })

  it('refuses to compare a Fused Data file with an Annotations-Only file', async () => {
    const user = userEvent.setup()
    const fused = [
      'Frame,Timestamp_Absolute,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label',
      '100000,1.0,0.0,Attack,Pass,Pass',
    ].join('\n')
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.upload(screen.getByLabelText(/Rater A/), raterFile('a.csv'))
    await user.upload(
      screen.getByLabelText(/Rater B/),
      raterFile('fused.csv', fused)
    )

    await user.click(screen.getByRole('button', { name: 'Analyze agreement' }))
    expect(
      await screen.findByText(
        /fused\.csv and a\.csv are different export types/
      )
    ).toBeVisible()
    expect(
      screen.queryByRole('table', { name: 'Confusion Matrix' })
    ).not.toBeInTheDocument()
  })

  it('refuses a multi-rater set that mixes export types', async () => {
    const user = userEvent.setup()
    const fused = 'Frame,Timestamp_Absolute,Annotation_Label\n100000,1.0,Pass'
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /Multiple raters/ }))
    await user.upload(screen.getByLabelText(/Choose CSV files/), [
      raterFile('first.csv'),
      raterFile('second.csv'),
      raterFile('third.csv', fused),
    ])

    await user.click(screen.getByRole('button', { name: 'Compute' }))
    expect(
      await screen.findByText(
        /third\.csv and first\.csv are different export types/
      )
    ).toBeVisible()
  })

  it('says there is nothing to compare instead of showing a kappa', async () => {
    const user = userEvent.setup()
    const blank =
      'Frame,Annotation_Category,Annotation_Subcategory,Annotation_Label\n0,,,\n1,,,'
    const message =
      'No frame is annotated in the selected column, so there is nothing to compare.'
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.upload(
      screen.getByLabelText(/Rater A/),
      raterFile('a.csv', blank)
    )
    await user.upload(
      screen.getByLabelText(/Rater B/),
      raterFile('b.csv', blank)
    )
    await user.click(screen.getByRole('button', { name: 'Analyze agreement' }))
    expect(await screen.findByText(message)).toBeVisible()
    expect(screen.queryByText(/^Kappa:/)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: /Multiple raters/ }))
    await user.upload(
      screen.getByLabelText(/Choose CSV files/),
      ['1.csv', '2.csv', '3.csv'].map(name => raterFile(name, blank))
    )
    await user.click(screen.getByRole('button', { name: 'Compute' }))
    await waitFor(() => expect(screen.getAllByText(message)).toHaveLength(2))
    expect(screen.queryByText(/^Fleiss' κ =/)).not.toBeInTheDocument()
  })

  it('says how the ball status was used, on screen and in the copied text', async () => {
    const user = userEvent.setup()
    const missing = /no ball_status column/
    const excluded = /^Dead-ball frames left out .*: 1$/
    const conflicts = /disagree on ball_status in 1 frames/
    const withStatus = (...statuses: string[]) =>
      [
        'Frame,Annotation_Category,Annotation_Subcategory,Annotation_Label,ball_status',
        ...statuses.map((s, f) => `${f},,,${f ? '' : 'Shot'},${s}`),
      ].join('\n')
    const a = raterFile('a.csv', withStatus('alive', 'dead', 'alive'))
    const b = raterFile('b.csv', withStatus('alive', 'dead', 'dead'))
    const copied = () => vi.mocked(writeText).mock.lastCall?.[0]

    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    const analyze = screen.getByRole('button', { name: 'Analyze agreement' })
    await user.upload(screen.getByLabelText(/Rater A/), raterFile('old-a.csv'))
    await user.upload(screen.getByLabelText(/Rater B/), raterFile('old-b.csv'))
    await user.click(analyze)
    expect(await screen.findByText(missing)).toBeVisible()
    expect(screen.queryByText(excluded)).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(copied()).toMatch(missing))

    for (const name of [/Rater A/, /Rater B/])
      await user.upload(screen.getByLabelText(name), a)
    await user.click(analyze)
    expect(await screen.findByText(excluded)).toBeVisible()
    expect(screen.queryByText(missing)).not.toBeInTheDocument()
    expect(screen.queryByText(conflicts)).not.toBeInTheDocument()

    await user.upload(screen.getByLabelText(/Rater B/), b)
    await user.click(analyze)
    expect(await screen.findByText(conflicts)).toBeVisible()
    expect(screen.getByText(excluded)).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() => expect(copied()).toMatch(conflicts))
    expect(copied()).toContain('Frames Compared: 2')

    await user.click(screen.getByRole('button', { name: /Multiple raters/ }))
    await user.upload(
      screen.getByLabelText(/Choose CSV files/),
      ['1.csv', '2.csv', '3.csv'].map(name =>
        raterFile(name, withStatus('alive', 'dead', 'alive'))
      )
    )
    await user.click(screen.getByRole('button', { name: 'Compute' }))
    await waitFor(() => expect(screen.getAllByText(excluded)).toHaveLength(2))
    await user.click(screen.getAllByRole('button', { name: 'Copy' })[1]!)
    await waitFor(() => expect(copied()).toMatch(/Fleiss/))
    expect(copied()).toMatch(/Dead-ball frames left out .*: 1$/)
  })

  it('shows a localized failure when a file cannot be read', async () => {
    const user = userEvent.setup()
    const unreadable = new File([csv], 'unreadable.csv', { type: 'text/csv' })
    Object.defineProperty(unreadable, 'text', {
      value: () => Promise.reject(new Error('read failed')),
    })
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.upload(screen.getByLabelText(/Rater A/), unreadable)
    await user.upload(screen.getByLabelText(/Rater B/), raterFile('b.csv'))

    const button = screen.getByRole('button', { name: 'Analyze agreement' })
    await user.click(button)
    expect(
      await screen.findByText('Calculation failed. Please try again.')
    ).toBeVisible()
    expect(button).toBeEnabled()
    expect(button.querySelector('svg.animate-spin')).not.toBeInTheDocument()
  })

  it('cancels an active worker when a rater file changes', async () => {
    holdWorkerResults = true
    const user = userEvent.setup()
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.upload(screen.getByLabelText(/Rater A/), raterFile('a.csv'))
    await user.upload(screen.getByLabelText(/Rater B/), raterFile('b.csv'))

    const button = screen.getByRole('button', { name: 'Analyze agreement' })
    await user.click(button)
    await waitFor(() => expect(pendingWorkerReplies).toHaveLength(1))
    expect(button).toBeDisabled()

    await user.upload(screen.getByLabelText(/Rater B/), raterFile('new.csv'))
    await act(async () => pendingWorkerReplies.shift()?.())
    expect(button).toBeEnabled()
    expect(button.querySelector('svg.animate-spin')).not.toBeInTheDocument()
    expect(
      screen.queryByRole('table', { name: 'Confusion Matrix' })
    ).not.toBeInTheDocument()
  })

  it('calculates, copies full labels, and clears results when a rater is removed', async () => {
    const user = userEvent.setup()
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    const calculate = screen.getByRole('button', { name: 'Analyze agreement' })
    expect(calculate).toBeDisabled()

    const fileName = 'a-very-long-rater-filename-for-the-adaptive-dialog.csv'
    await user.upload(screen.getByLabelText(/Rater A/), raterFile(fileName))
    await user.upload(
      screen.getByLabelText(/Rater B/),
      raterFile('rater-b.csv')
    )
    expect(screen.getByText(fileName)).toBeVisible()
    expect(calculate).toBeEnabled()
    await user.click(calculate)

    const matrix = await screen.findByRole('table', {
      name: 'Confusion Matrix',
    })
    const fleissSection = screen.getByRole('button', {
      name: /Multiple raters/,
    })
    expect(
      calculate.compareDocumentPosition(matrix) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      matrix.compareDocumentPosition(fleissSection) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    expect(
      within(matrix).getByRole('columnheader', { name: longLabel })
    ).toBeVisible()
    expect(within(matrix).getByRole('cell', { name: '2' })).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Copy' }))
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining(longLabel))
    )

    await user.click(screen.getAllByRole('button', { name: 'Remove file' })[0]!)
    expect(
      screen.queryByRole('table', { name: 'Confusion Matrix' })
    ).not.toBeInTheDocument()
    expect(screen.queryByText(fileName)).not.toBeInTheDocument()
    expect(calculate).toBeDisabled()
  })

  it('keeps multi-rater calculation available when the section is expanded', async () => {
    const user = userEvent.setup()
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    const expand = screen.getByRole('button', { name: /Multiple raters/ })
    await user.click(expand)
    expect(expand).toHaveAttribute('aria-expanded', 'true')
    await user.upload(screen.getByLabelText(/Choose CSV files/), [
      raterFile('first.csv'),
      raterFile('second.csv'),
      raterFile('third.csv'),
    ])
    await user.click(screen.getByRole('button', { name: 'Compute' }))
    expect(await screen.findByText("Fleiss' κ = 1.000")).toBeVisible()
    await user.click(screen.getByRole('combobox'))
    await user.click(
      screen.getByRole('option', { name: 'Annotation Category' })
    )
    expect(screen.queryByText("Fleiss' κ = 1.000")).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Compute' }))
    expect(await screen.findByText("Fleiss' κ = 1.000")).toBeVisible()
    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByText("Fleiss' κ = 1.000")).not.toBeInTheDocument()
  })

  it('shows only a spinner while computing Fleiss and restores the button', async () => {
    const user = userEvent.setup()
    let complete!: (text: string) => void
    const slow = new File([csv], 'slow.csv', { type: 'text/csv' })
    Object.defineProperty(slow, 'text', {
      value: () => new Promise<string>(resolve => (complete = resolve)),
    })
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /Multiple raters/ }))
    await user.upload(screen.getByLabelText(/Choose CSV files/), [
      slow,
      raterFile('second.csv'),
      raterFile('third.csv'),
    ])

    const button = screen.getByRole('button', { name: 'Compute' })
    await user.click(button)
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button.querySelector('svg.animate-spin')).toBeInTheDocument()
    expect(button).toHaveTextContent('Compute')

    await act(async () => complete(csv))
    await screen.findByText("Fleiss' κ = 1.000")
    expect(button).toBeEnabled()
    expect(button.querySelector('svg.animate-spin')).not.toBeInTheDocument()
  })

  it('renders A rows and B columns and recalculates after the target column changes', async () => {
    const user = userEvent.setup()
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    const content = (labels: string[]) =>
      [
        'Frame,Timestamp,Annotation_Category,Annotation_Subcategory,Annotation_Label',
        ...labels.map(
          (label, frame) => `${frame},${frame / 25},Attack,Action,${label}`
        ),
      ].join('\n')
    await user.upload(
      screen.getByLabelText(/Rater A/),
      raterFile('a.csv', content(['Pass', 'Pass', 'Pass', 'Shot']))
    )
    await user.upload(
      screen.getByLabelText(/Rater B/),
      raterFile('b.csv', content(['Pass', 'Shot', 'Shot', 'Shot']))
    )
    const calculate = screen.getByRole('button', { name: 'Analyze agreement' })
    await user.click(calculate)
    const matrix = await screen.findByRole('table', {
      name: 'Confusion Matrix',
    })
    expect(
      within(matrix)
        .getAllByRole('columnheader')
        .map(cell => cell.textContent)
    ).toEqual(['A \\ B', 'No Annotation', 'Pass', 'Shot'])
    const passRow = within(matrix)
      .getByRole('rowheader', { name: 'Pass' })
      .closest('tr')!
    const shotRow = within(matrix)
      .getByRole('rowheader', { name: 'Shot' })
      .closest('tr')!
    expect(
      within(passRow)
        .getAllByRole('cell')
        .map(cell => cell.textContent)
    ).toEqual(['-', '1', '2'])
    expect(
      within(shotRow)
        .getAllByRole('cell')
        .map(cell => cell.textContent)
    ).toEqual(['-', '-', '1'])

    await user.click(screen.getByRole('combobox'))
    await user.click(
      screen.getByRole('option', { name: 'Annotation Category' })
    )
    expect(
      screen.queryByRole('table', { name: 'Confusion Matrix' })
    ).not.toBeInTheDocument()
    await user.click(calculate)
    const categoryMatrix = await screen.findByRole('table', {
      name: 'Confusion Matrix',
    })
    expect(
      within(categoryMatrix).getByRole('columnheader', { name: 'Attack' })
    ).toBeVisible()
    expect(
      within(categoryMatrix).queryByRole('columnheader', { name: 'Pass' })
    ).not.toBeInTheDocument()
    expect(
      within(categoryMatrix).getByRole('cell', { name: '4' })
    ).toBeVisible()
  })

  it('preserves keyboard dismissal through the adaptive shell', async () => {
    const user = userEvent.setup()
    const onOpenChange = vi.fn()
    render(<ReliabilityDialog open onOpenChange={onOpenChange} />)
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('Fleiss input invalidation', () => {
  it.each(['fourth.csv', 'first.csv'])(
    'invalidates results after adding or replacing %s',
    async name => {
      const user = userEvent.setup()
      render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
      await user.click(screen.getByRole('button', { name: /Multiple raters/ }))
      await user.upload(screen.getByLabelText(/Choose CSV files/), [
        raterFile('first.csv'),
        raterFile('second.csv'),
        raterFile('third.csv'),
      ])
      await user.click(screen.getByRole('button', { name: 'Compute' }))
      await screen.findByText("Fleiss' κ = 1.000")
      await user.upload(
        screen.getByLabelText(/files selected/),
        raterFile(name, csv.replaceAll('Shot', 'Pass'))
      )
      expect(screen.queryByText("Fleiss' κ = 1.000")).not.toBeInTheDocument()
    }
  )

  it('discards a calculation when its file set changes while reading', async () => {
    const user = userEvent.setup()
    let complete!: (text: string) => void
    const slow = new File([csv], 'slow.csv', { type: 'text/csv' })
    Object.defineProperty(slow, 'text', {
      value: () =>
        new Promise<string>(resolve => {
          complete = resolve
        }),
    })
    render(<ReliabilityDialog open onOpenChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: /Multiple raters/ }))
    await user.upload(screen.getByLabelText(/Choose CSV files/), [
      slow,
      raterFile('second.csv'),
      raterFile('third.csv'),
    ])
    await user.click(screen.getByRole('button', { name: 'Compute' }))
    await user.upload(
      screen.getByLabelText(/files selected/),
      raterFile('fourth.csv')
    )
    await act(async () => complete(csv))
    expect(screen.queryByText("Fleiss' κ = 1.000")).not.toBeInTheDocument()
  })
})
