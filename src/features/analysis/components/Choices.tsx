import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Button } from '@/components/ui/button'

interface ChoicesProps {
  label: string
  /** What is chosen; the label stands in for no choice. */
  text?: string
  /** The label stands before the choice, which does not say what it is of. */
  isLabelled?: boolean
  disabled?: boolean
  title?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  children: ReactNode
}

/** A button that reads as the choices it opens. */
export function Choices({
  label,
  text,
  isLabelled = false,
  disabled,
  title,
  open,
  onOpenChange,
  children,
}: ChoicesProps) {
  return (
    <Popover modal open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8 max-w-96 gap-1.5 px-2.5 text-xs font-normal"
          aria-label={text ? `${label}: ${text}` : label}
          disabled={disabled}
          title={title}
        >
          {isLabelled && text && (
            <span className="text-muted-foreground">{label}</span>
          )}
          <span className="truncate">{text ?? label}</span>
          <ChevronDown className="size-3 opacity-60" aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-3 p-3 text-xs">
        {children}
      </PopoverContent>
    </Popover>
  )
}
