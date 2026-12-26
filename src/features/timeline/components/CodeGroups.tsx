import type { ReactNode } from 'react'
import { Check, ChevronRight, Minus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { CommandGroup, CommandItem } from '@/components/ui/command'
import { cn } from '@/lib/utils'
import { codeKey, type OpenCodes } from '../hooks/useOpenCodes'
import { codePathText, sourceName } from '../utils/filterText'
import {
  codeState,
  type CodeChoice,
  type CodeNode,
} from '../utils/timelineFilter'

export function StateIcon({ state }: { state: 'on' | 'off' | 'partial' }) {
  const Icon = state === 'partial' ? Minus : Check
  return (
    <Icon
      className={cn('h-3 w-3', state === 'off' && 'opacity-0')}
      aria-hidden="true"
    />
  )
}

/** The codes to choose from, source by source, each open or closed. */
export function CodeGroups({
  codes,
  chosen,
  hasSources,
  heading,
  open: { isSearch, expanded, expand },
  onChoose,
}: {
  codes: CodeNode[]
  chosen: CodeChoice[]
  /** The project holds FIFA annotations too, so each source has its name. */
  hasSources: boolean
  /** Above the codes of a project with one source. */
  heading?: string
  open: OpenCodes
  onChoose: (node: CodeNode) => void
}) {
  const { t } = useTranslation()
  const items = (nodes: CodeNode[], depth: number): ReactNode[] =>
    nodes.flatMap(node => {
      const state = codeState(node, chosen)
      const path = codePathText(node.path, t)
      const key = codeKey(node)
      const parent = !isSearch && node.children.length > 0
      const isOpen = expanded.includes(key)
      return [
        <CommandItem
          key={key}
          data-parent={parent ? key : undefined}
          value={key}
          keywords={[path]}
          data-chosen={state === 'off' ? undefined : state}
          onSelect={() => onChoose(node)}
          className="text-xs"
          // Search results stand without their parents: they name them.
          style={
            isSearch ? undefined : { paddingInlineStart: `${8 + depth * 14}px` }
          }
        >
          <StateIcon state={state} />
          <span className="truncate" title={path}>
            {isSearch ? path : codePathText(node.path.slice(-1), t)}
          </span>
          {parent && (
            <span
              aria-hidden="true"
              data-expand
              className="-my-1.5 -me-2 ms-auto flex h-7 w-8 shrink-0 cursor-pointer items-center justify-center"
              onClick={e => {
                e.stopPropagation()
                expand(key)
              }}
            >
              <ChevronRight
                className={cn(
                  'h-3 w-3 transition-transform',
                  isOpen ? 'rotate-90' : 'rtl:rotate-180'
                )}
              />
            </span>
          )}
        </CommandItem>,
        ...(isSearch || isOpen ? items(node.children, depth + 1) : []),
      ]
    })
  return [...new Set(codes.map(({ source }) => source))].map(source => (
    <CommandGroup
      key={source ?? 'own'}
      heading={hasSources ? sourceName(source, t) : heading}
    >
      {items(
        codes.filter(node => node.source === source),
        0
      )}
    </CommandGroup>
  ))
}
