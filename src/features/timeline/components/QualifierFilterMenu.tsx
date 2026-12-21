import { useState } from 'react'
import { Check, ListFilter } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import {
  sameChoice,
  toggledChoice,
  type QualifierChoice,
  type QualifierOptionGroup,
} from '../utils/qualifierFilter'

interface QualifierFilterMenuProps {
  options: QualifierOptionGroup[]
  choices: QualifierChoice[]
  onChange: (choices: QualifierChoice[]) => void
}

/**
 * The Timeline header's qualifier filter: each group's texts and its "none",
 * searchable, highlighted with the number of choices while it filters.
 */
export function QualifierFilterMenu({
  options,
  choices,
  onChange,
}: QualifierFilterMenuProps) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const label = t('timeline.qualifierFilter.label')
  const active = choices.length > 0
  const groupName = (group: string | null) => group ?? t('qualifiers.ungrouped')
  const choiceText = (choice: QualifierChoice) =>
    choice.text ?? t('timeline.qualifierFilter.none')
  const stopActivationKeys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <span className="relative inline-flex">
        <Tooltip>
          <TooltipTrigger asChild>
            <PopoverTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={cn(
                  'h-6 w-6',
                  active && 'bg-primary/15 text-primary',
                  open && 'bg-accent text-accent-foreground dark:bg-accent/50'
                )}
                aria-label={
                  active
                    ? `${label} · ${t('timeline.qualifierFilter.count', { count: choices.length })}`
                    : label
                }
                aria-pressed={active}
                onKeyDown={stopActivationKeys}
              >
                <ListFilter className="h-3 w-3" aria-hidden="true" />
              </Button>
            </PopoverTrigger>
          </TooltipTrigger>
          {!open && <TooltipContent>{label}</TooltipContent>}
        </Tooltip>
        {active && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute -top-1 -end-1 z-10 h-3.5 min-w-3.5 rounded-full bg-primary px-0.5 text-center text-[9px] leading-[14px] font-medium text-primary-foreground"
          >
            {choices.length > 99 ? '99+' : choices.length}
          </span>
        )}
      </span>
      <PopoverContent
        align="end"
        className="w-64 p-0"
        // Leave focus on the page: Space then plays the video.
        onCloseAutoFocus={e => e.preventDefault()}
      >
        <Command>
          <CommandInput
            placeholder={t('timeline.qualifierFilter.search')}
            className="h-8 text-xs"
          />
          <CommandList className="max-h-72">
            <CommandEmpty className="px-2 py-4 text-center text-xs text-muted-foreground">
              {options.length > 0
                ? t('timeline.qualifierFilter.noResults')
                : t('timeline.qualifierFilter.empty')}
            </CommandEmpty>
            {options.map(({ group, texts }) => (
              <CommandGroup
                key={JSON.stringify(group)}
                heading={groupName(group)}
              >
                {[
                  ...texts.map(text => ({ group, text })),
                  { group, text: null },
                ].map(choice => {
                  const chosen = choices.some(c => sameChoice(c, choice))
                  return (
                    <CommandItem
                      key={choice.text ?? ''}
                      value={JSON.stringify([group, choice.text])}
                      keywords={[groupName(group), choiceText(choice)]}
                      data-chosen={chosen || undefined}
                      onSelect={() => onChange(toggledChoice(choices, choice))}
                      className="text-xs"
                    >
                      <Check
                        className={cn(
                          'h-3 w-3',
                          chosen ? 'opacity-100' : 'opacity-0'
                        )}
                        aria-hidden="true"
                      />
                      <span
                        className={cn(
                          'truncate',
                          choice.text === null && 'text-muted-foreground'
                        )}
                      >
                        {choiceText(choice)}
                      </span>
                    </CommandItem>
                  )
                })}
              </CommandGroup>
            ))}
          </CommandList>
          <div className="border-t border-border p-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 w-full text-xs"
              disabled={!active}
              onClick={() => onChange([])}
            >
              {t('timeline.qualifierFilter.clear')}
            </Button>
          </div>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
