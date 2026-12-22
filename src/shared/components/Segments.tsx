interface SegmentsProps<T extends string> {
  /** The radio group's name in the page. */
  name: string
  label: string
  value: T
  /** `unavailable`: why an option cannot be chosen. */
  options: { value: T; label: string; unavailable?: string }[]
  onChange: (value: T) => void
}

/** One choice of a few, side by side. */
export function Segments<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
}: SegmentsProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex w-fit max-w-full flex-wrap rounded-lg bg-muted p-[3px] text-sm"
    >
      {options.map(option => (
        <label
          key={option.value}
          title={option.unavailable}
          className="relative rounded-md border border-transparent px-2.5 py-0.5 text-muted-foreground hover:text-foreground has-checked:border-input has-checked:bg-background has-checked:text-foreground has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50 has-disabled:opacity-50 dark:has-checked:bg-input/30"
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={value === option.value}
            disabled={!!option.unavailable && value !== option.value}
            aria-description={option.unavailable}
            onChange={() => onChange(option.value)}
          />
          {option.label}
        </label>
      ))}
    </div>
  )
}
