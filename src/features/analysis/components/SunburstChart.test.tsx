import { useState } from 'react'
import { fireEvent, render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { SunburstChart } from './SunburstChart'

describe('SunburstChart Tag colors', () => {
  it('keeps the full Tag path when drilling into a category', () => {
    const data = {
      name: 'Total',
      value: 1,
      children: [
        {
          name: 'Attack',
          value: 1,
          children: [
            {
              name: 'Pass',
              value: 1,
              children: [{ name: 'Short', value: 1 }],
            },
          ],
        },
      ],
    }
    const colors = new Map([
      [JSON.stringify(['Attack']), '#111111'],
      [JSON.stringify(['Attack', 'Pass']), '#222222'],
      [JSON.stringify(['Attack', 'Pass', 'Short']), '#333333'],
    ])
    function Chart() {
      const [path, setPath] = useState<string[]>([])
      return (
        <SunburstChart
          data={path.length ? data.children[0]! : data}
          colorForPath={path => colors.get(JSON.stringify(path)) ?? '#000000'}
          width={450}
          height={450}
          label={node => `${node.value} clips`}
          path={path}
          onSelect={setPath}
        />
      )
    }
    const { container } = render(<Chart />)
    const fills = () =>
      Array.from(container.querySelectorAll('svg path')).map(path =>
        path.getAttribute('fill')
      )

    const centre = () => container.querySelector('svg text')?.textContent

    expect(fills()).toEqual(['#111111', '#222222', '#333333'])
    expect(centre()).toBe('All1 clips')
    fireEvent.click(container.querySelector('svg path')!)
    expect(fills()).toEqual(['#222222', '#333333'])
    // The centre names the layer and leads back.
    expect(centre()).toBe('Attack1 clips')
    fireEvent.click(container.querySelector('svg circle')!)
    expect(fills()).toEqual(['#111111', '#222222', '#333333'])
  })
})
