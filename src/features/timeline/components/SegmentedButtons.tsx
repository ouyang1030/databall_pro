import { cn } from '@/lib/utils'

interface SegmentedButtonsProps<T extends string> {
  /** The group's accessible name. */
  label: string
  options: { value: T; label: string; disabled?: boolean }[]
  value: T
  onChange: (value: T) => void
}

/** A compact segmented switch for the Timeline's row header. */
export function SegmentedButtons<T extends string>({
  label,
  options,
  value,
  onChange,
}: SegmentedButtonsProps<T>) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex shrink-0 items-center rounded-md bg-muted p-0.5"
    >
      {options.map(option => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          disabled={option.disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            'h-5 rounded px-1.5 text-[11px] font-medium leading-none text-muted-foreground transition-colors',
            'hover:text-foreground disabled:pointer-events-none disabled:opacity-40',
            value === option.value && 'bg-background text-foreground shadow-sm'
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  )
}
