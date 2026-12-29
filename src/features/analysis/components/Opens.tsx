import type { ReactNode } from 'react'

/** A number that opens what is behind it. */
export function Opens({
  isOpen,
  isEmpty,
  onOpen,
  children,
}: {
  isOpen: boolean
  isEmpty: boolean
  onOpen: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      disabled={isEmpty}
      aria-pressed={isOpen}
      className="rounded px-1 text-start underline-offset-2 enabled:underline enabled:hover:bg-muted aria-pressed:bg-primary/20"
      onClick={onOpen}
    >
      {children}
    </button>
  )
}
