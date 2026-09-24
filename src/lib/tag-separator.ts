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
