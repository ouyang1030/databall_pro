/**
 * Separates simultaneous annotations in exported cells (`"; "`); the
 * Reliability tools split on it. Tag text — category, subcategory, label —
 * therefore may not contain it. Notes are free-form.
 *
 * Mirrors `TAG_SEPARATOR` in `src-tauri/src/commands/annotation.rs`, which
 * enforces the same rule on every write.
 */
export const TAG_SEPARATOR = ';'

export function containsTagSeparator(value: string | null | undefined) {
  return (value ?? '').includes(TAG_SEPARATOR)
}

/**
 * Separates the qualifiers of one annotation in exported cells (`" | "`). A
 * qualifier's group or text may contain neither separator.
 *
 * Mirrors `QUALIFIER_SEPARATOR` in `src-tauri/src/commands/annotation.rs`.
 */
export const QUALIFIER_SEPARATOR = '|'

export function containsQualifierSeparator(value: string | null | undefined) {
  const text = value ?? ''
  return text.includes(TAG_SEPARATOR) || text.includes(QUALIFIER_SEPARATOR)
}
