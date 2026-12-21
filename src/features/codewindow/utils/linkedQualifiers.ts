import type { CodeButton } from '@/lib/bindings'
import { isQualifierButton } from '@/features/annotation/utils/qualifiers'
import { isTeamButton } from '@/features/annotation/utils/annotationTeam'

interface Tagged {
  category: string
  subcategory: string | null
  label: string
}

/** The names a link can match: a code's category, subcategory and label. */
export function codesOf(tag: Tagged): string[] {
  return [tag.category, tag.subcategory ?? '', tag.label]
    .map(text => text.trim())
    .filter(Boolean)
}

/** Qualifier and team buttons, and the text headers that name their
 *  groups, can be linked to codes; code buttons always show. */
export function isLinkable(button: CodeButton): boolean {
  return (
    isQualifierButton(button) ||
    isTeamButton(button) ||
    button.buttonType === 'text'
  )
}

/** A linkable button's linked codes; none means it always shows. */
function linksOf(button: CodeButton): string[] {
  if (!isLinkable(button)) return []
  return (button.linkedCodes ?? []).map(code => code.trim()).filter(Boolean)
}

/** What decides which linked qualifier buttons show. */
export interface LinkView {
  isEditMode: boolean
  /** Use mode: the codes of the annotation a qualifier button acts on. */
  targetCodes: string[] | null
  /** Edit mode: the selected buttons. */
  selectedButtons: CodeButton[]
}

/**
 * Whether a button shows. Only a linked qualifier button or text header can
 * hide: in Use mode it shows while the target has one of its codes, in Edit
 * mode while it is selected or a selected code button has one.
 */
export function isButtonShown(button: CodeButton, view: LinkView): boolean {
  const links = linksOf(button)
  if (links.length === 0) return true
  const linked = (codes: string[]) => codes.some(code => links.includes(code))
  if (!view.isEditMode) return linked(view.targetCodes ?? [])
  return view.selectedButtons.some(
    selected =>
      selected.id === button.id ||
      (!isLinkable(selected) && linked(codesOf(selected)))
  )
}
