/**
 * Focus on the dialog itself as it opens, not on its first control, which
 * would stand out as if the user had gone to it. Tab reaches it next.
 */
export function focusDialog(event: Event) {
  event.preventDefault()
  if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
}
