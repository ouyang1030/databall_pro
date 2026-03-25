import { useCodeStore } from '@/shared/stores/codeStore'
import { ChevronRight, ChevronDown, Circle } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { cn } from '@/lib/utils'
import type { Phase, Subphase, Formation } from '@/lib/bindings'

export function CodingSchemeTree() {
  const { t } = useTranslation()
  const activeScheme = useCodeStore(state => state.activeScheme)

  if (!activeScheme) {
    return (
      <div className="flex h-full flex-col items-center justify-center p-4 text-center text-zinc-500">
        <p className="text-sm">{t('codingScheme.noScheme')}</p>
        <p className="mt-1 text-xs">{t('codingScheme.importScheme')}</p>
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-1 p-2 overflow-y-auto">
      <div className="mb-2 px-2 text-xs font-medium text-zinc-400">
        {activeScheme.name}{' '}
        <span className="opacity-50">v{activeScheme.version}</span>
      </div>

      {activeScheme.phases.map((phase, idx) => (
        <PhaseItem key={`${phase.name}-${idx}`} phase={phase} />
      ))}
    </div>
  )
}

function PhaseItem({ phase }: { phase: Phase }) {
  const [isOpen, setIsOpen] = useState(true)

  return (
    <div className="flex flex-col">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1 rounded px-2 py-1 text-xs font-medium text-zinc-300 hover:bg-zinc-800"
      >
        {isOpen ? (
          <ChevronDown className="h-3 w-3" />
        ) : (
          <ChevronRight className="h-3 w-3" />
        )}
        {phase.name}
      </button>

      {isOpen && (
        <div className="ml-2 flex flex-col border-l border-zinc-800 pl-2">
          {phase.subphases.map((sub, idx) => (
            <SubphaseItem key={`${sub.name}-${idx}`} subphase={sub} />
          ))}
        </div>
      )}
    </div>
  )
}

function SubphaseItem({ subphase }: { subphase: Subphase }) {
  const [isOpen, setIsOpen] = useState(true)

  return (
    <div className="flex flex-col">
      <button
        onClick={() => setIsOpen(!isOpen)}
        className="flex items-center gap-1 rounded px-2 py-1 text-xs text-zinc-400 hover:bg-zinc-800"
      >
        {isOpen ? (
          <ChevronDown className="h-3 w-3 opacity-50" />
        ) : (
          <ChevronRight className="h-3 w-3 opacity-50" />
        )}
        {subphase.name}
      </button>

      {isOpen && (
        <div className="ml-4 flex flex-col gap-0.5">
          {subphase.formations.map((formation, idx) => (
            <FormationItem
              key={`${formation.name}-${idx}`}
              formation={formation}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function FormationItem({ formation }: { formation: Formation }) {
  return (
    <div className="flex items-center justify-between rounded px-2 py-1 text-xs text-zinc-500 hover:bg-zinc-800 hover:text-zinc-300">
      <div className="flex items-center gap-2">
        <Circle
          className={cn(
            'h-1.5 w-1.5 fill-current',
            formation.color ? `text-[${formation.color}]` : 'text-zinc-600'
          )}
        />
        <span>{formation.name}</span>
      </div>
      {formation.shortcut && (
        <kbd className="rounded border border-zinc-700 bg-zinc-800 px-1 font-mono text-[10px] text-zinc-400">
          {formation.shortcut}
        </kbd>
      )}
    </div>
  )
}
