import { useState, type KeyboardEvent } from 'react'
import type { CodeChoice } from '../utils/timelineFilter'

export const codeKey = ({ source, path }: CodeChoice) =>
  JSON.stringify([source, path])

/**
 * Which codes of a list are open. All start closed, so that a long scheme
 * leaves the rest in sight; a search looks below closed ones too.
 */
export function useOpenCodes(isSearch: boolean) {
  const [expanded, setExpanded] = useState<string[]>([])
  const expand = (key: string, next = !expanded.includes(key)) =>
    setExpanded([...expanded.filter(k => k !== key), ...(next ? [key] : [])])
  return {
    isSearch,
    expanded,
    expand,
    /** The arrow along the text opens the highlighted code, the other closes it. */
    handleKeyDown: (e: KeyboardEvent<HTMLDivElement>) => {
      if (isSearch || (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft')) return
      const key = e.currentTarget.querySelector<HTMLElement>(
        '[data-selected="true"][data-parent]'
      )?.dataset.parent
      if (!key) return
      e.preventDefault()
      const rtl = getComputedStyle(e.currentTarget).direction === 'rtl'
      expand(key, (e.key === 'ArrowRight') !== rtl)
    },
  }
}
export type OpenCodes = ReturnType<typeof useOpenCodes>
