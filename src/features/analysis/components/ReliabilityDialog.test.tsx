import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { ReliabilityDialog } from './ReliabilityDialog'

vi.mock('@tauri-apps/plugin-clipboard-manager', () => ({
  writeText: vi.fn().mockResolvedValue(undefined),
}))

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
