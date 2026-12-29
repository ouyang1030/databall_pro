import { expect, it } from 'vitest'
import { sortRows } from '../sortRows'

const rows = [
  { name: 'Player 10', value: 2 },
  { name: 'player 2', value: null },
  { name: 'Player 1', value: 3 },
]
const sorted = (key: 'name' | 'value', isAscending: boolean) =>
  sortRows(rows, { key, isAscending }, (row, of) => row[of]).map(
    ({ name }) => name
  )

it('sorts names by their numbers, whatever the case', () => {
  expect(sorted('name', true)).toEqual(['Player 1', 'player 2', 'Player 10'])
  expect(sorted('name', false)).toEqual(['Player 10', 'player 2', 'Player 1'])
})

it('puts rows without a value last either way', () => {
  expect(sorted('value', true)).toEqual(['Player 10', 'Player 1', 'player 2'])
  expect(sorted('value', false)).toEqual(['Player 1', 'Player 10', 'player 2'])
})
