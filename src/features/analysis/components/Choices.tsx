import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface ChoicesProps {
  label: string
  /** What is chosen; the label stands in for no choice. */
  text?: string
  /** The label stands before the choice, which does not say what it is of. */
  isLabelled?: boolean
  /** As wide as the content needs. */
  isWide?: boolean
  disabled?: boolean
  title?: string
  open?: boolean
  onOpenChange?: (open: boolean) => void
  onOpenAutoFocus?: (event: Event) => void
  onCloseAutoFocus?: (event: Event) => void
  children: ReactNode
}

/** A button that reads as the choices it opens. */
export function Choices({
  label,
  text,
  isLabelled = false,
  isWide = false,
  disabled,
  title,
  open,
  onOpenChange,
  onOpenAutoFocus,
  onCloseAutoFocus,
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
      <PopoverContent
        align="start"
        collisionPadding={8}
        className={cn('space-y-3 p-3 text-xs', isWide ? 'w-fit' : 'w-64')}
        onOpenAutoFocus={onOpenAutoFocus}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}
