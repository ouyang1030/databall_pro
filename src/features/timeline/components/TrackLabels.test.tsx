import { describe, it, expect, afterEach } from 'vitest'
import { render, screen, act } from '@testing-library/react'
import { TrackLabels } from './TrackLabels'
import i18n from '@/i18n/config'

describe('TrackLabels', () => {
  afterEach(async () => {
    await act(async () => {
      await i18n.changeLanguage('en')
    })
  })

  it('renders translated empty state when groups is empty in English', async () => {
    await act(async () => {
      await i18n.changeLanguage('en')
    })
    render(<TrackLabels groups={[]} />)
    expect(screen.getByText('No tracks')).toBeInTheDocument()
  })

  it('renders translated empty state when groups is empty in Chinese', async () => {
    await act(async () => {
      await i18n.changeLanguage('zh')
    })
    render(<TrackLabels groups={[]} />)
    expect(screen.getByText('无轨道')).toBeInTheDocument()
  })

  it('renders translated Uncategorized label for uncategorized group', async () => {
    await act(async () => {
      await i18n.changeLanguage('zh')
    })
    render(
      <TrackLabels
        groups={[
          {
            key: 'Uncategorized',
            label: 'Uncategorized',
            items: [],
          },
        ]}
      />
    )
    expect(screen.getByText('未分类')).toBeInTheDocument()
  })

  it('renders a heading above its row', () => {
    const { container } = render(
      <TrackLabels
        groups={[
          {
            key: 'FIFA:BUILD UP',
            label: 'BUILD UP',
            heading: 'In Possession',
            items: [],
          },
          { key: 'FIFA:PROGRESSION', label: 'PROGRESSION', items: [] },
        ]}
      />
    )
    expect(
      [...container.firstElementChild!.children].map(row => row.textContent)
    ).toEqual(['In Possession', 'BUILD UP', 'PROGRESSION'])
  })

  it('renders normal group label unchanged', () => {
    render(
      <TrackLabels
        groups={[
          {
            key: 'Passing',
            label: 'Passing',
            items: [],
          },
        ]}
      />
    )
    expect(screen.getByText('Passing')).toBeInTheDocument()
  })
})
