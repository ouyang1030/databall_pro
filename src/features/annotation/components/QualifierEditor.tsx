import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Plus, X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Annotation, CodeButton, Qualifier } from '@/lib/bindings'
import { containsQualifierSeparator } from '@/lib/tag-separator'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import {
  codesOf,
  isButtonShown,
} from '@/features/codewindow/utils/linkedQualifiers'
import { useProjectStore } from '@/shared/stores/projectStore'
import {
  addedQualifier,
  buttonQualifier,
  isQualifierButton,
  isSingleGroup,
  qualifierLabel,
  sameQualifier,
  toggledQualifiers,
} from '../utils/qualifiers'

/** One group's line: the qualifiers the annotation has, and those the Code
 *  Window's qualifier buttons offer that it lacks. */
interface GroupRow {
  group: string | null
  applied: Qualifier[]
  offered: CodeButton[]
}

/**
 * The selected annotation's qualifiers, one line per group. A qualifier is
 * removed with its ×; the Code Window's qualifier buttons appear as dashed
 * chips that add their qualifier by the button's own rule; anything else is
 * typed in the add form. Every change is one undo step.
 */
export function QualifierEditor({ annotation }: { annotation: Annotation }) {
  const { t } = useTranslation()
  const annotations = useAnnotationStore(state => state.annotations)
  const layout = useCodeWindowStore(state => state.layout)
  const buttons = layout?.buttons
  const [adding, setAdding] = useState(false)
  const [group, setGroup] = useState('')
  const [text, setText] = useState('')
  // One change at a time: a second click before the first is stored would be
  // compared against a stale list and refused.
  const [saving, setSaving] = useState(false)
  const textInput = useRef<HTMLInputElement>(null)

  const qualifierButtons = (buttons ?? []).filter(
    button => isQualifierButton(button) && buttonQualifier(button).text !== ''
  )
  // Offered as the Code Window shows them: a linked button for its codes.
  const codes = codesOf(annotation)
  const offeredButtons = qualifierButtons.filter(button =>
    isButtonShown(button, {
      isEditMode: false,
      targetCodes: codes,
      selectedButtons: [],
    })
  )
  const rows: GroupRow[] = []
  const rowOf = (name: string | null) => {
    let row = rows.find(r => r.group === name)
    if (!row) {
      row = { group: name, applied: [], offered: [] }
      rows.push(row)
    }
    return row
  }
  for (const qualifier of annotation.qualifiers)
    rowOf(qualifier.group ?? null).applied.push(qualifier)
  for (const button of offeredButtons) {
    const qualifier = buttonQualifier(button)
    if (annotation.qualifiers.some(q => sameQualifier(q, qualifier))) continue
    const row = rowOf(qualifier.group)
    if (!row.offered.some(b => sameQualifier(buttonQualifier(b), qualifier)))
      row.offered.push(button)
  }
  // Qualifiers without a group close the list.
  rows.sort((a, b) => Number(a.group === null) - Number(b.group === null))
  const colorOf = (qualifier: Qualifier) =>
    qualifierButtons.find(b => sameQualifier(buttonQualifier(b), qualifier))
      ?.color

  // The add form offers what the project already uses and what its buttons
  // attach, so a group or text is not spelled two ways.
  const known: Qualifier[] = [
    ...annotations.flatMap(a => a.qualifiers),
    ...qualifierButtons.map(buttonQualifier),
  ]
  const groups = [
    ...new Set(known.flatMap(q => (q.group ? [q.group] : []))),
  ].sort()
  const wantedGroup = group.trim() || null
  const texts = [
    ...new Set(
      known.filter(q => (q.group ?? null) === wantedGroup).map(q => q.text)
    ),
  ].sort()
  const invalid =
    containsQualifierSeparator(group) || containsQualifierSeparator(text)
  const candidate: Qualifier = { group: wantedGroup, text: text.trim() }
  const duplicate = annotation.qualifiers.some(q => sameQualifier(q, candidate))
  const canAdd = !saving && !invalid && !duplicate && candidate.text !== ''

  const save = async (qualifiers: Qualifier[]) => {
    const project = useProjectStore.getState().currentProject
    if (!project || saving) return false
    setSaving(true)
    try {
      const saved = await useAnnotationStore
        .getState()
        .setQualifiers(project.projectDir, annotation.id, qualifiers)
      if (!saved) toast.error(t('qualifiers.saveFailed'))
      return saved !== null
    } finally {
      setSaving(false)
    }
  }

  const add = async () => {
    if (!canAdd) return
    const single = isSingleGroup(layout, candidate.group)
    if (await save(addedQualifier(annotation.qualifiers, candidate, single))) {
      // Keep the group: several players or zones are often added in a row.
      setText('')
      textInput.current?.focus()
    }
  }

  const close = () => {
    setAdding(false)
    setGroup('')
    setText('')
  }

  const groupListId = `qualifier-groups-${annotation.id}`
  const textListId = `qualifier-texts-${annotation.id}`

  return (
    <section className="space-y-2" aria-busy={saving}>
      <div className="flex items-center justify-between gap-2">
        <Label className="flex items-center gap-1.5 text-foreground-subtle text-xs">
          {t('qualifiers.title')}
          {annotation.qualifiers.length > 0 && (
            <span className="rounded-full bg-panel-raised px-1.5 text-[10px] tabular-nums text-foreground-subtle">
              {annotation.qualifiers.length}
            </span>
          )}
        </Label>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-6 gap-1 px-2 text-xs text-foreground-subtle hover:text-foreground"
          aria-expanded={adding}
          onClick={() => (adding ? close() : setAdding(true))}
        >
          {adding ? (
            t('qualifiers.done')
          ) : (
            <>
              <Plus className="h-3 w-3" />
              {t('qualifiers.add')}
            </>
          )}
        </Button>
      </div>

      {rows.length === 0 && !adding && (
        <p className="text-xs text-foreground-subtle">
          {t('qualifiers.empty')}
        </p>
      )}

      {rows.length > 0 && (
        <ul className="space-y-1.5">
          {rows.map(row => (
            <li
              key={row.group ?? ''}
              className="flex flex-wrap items-center gap-1"
            >
              <span className="me-1 max-w-full break-words text-[11px] font-medium text-foreground-subtle">
                {row.group ?? t('qualifiers.ungrouped')}
                {isSingleGroup(layout, row.group) && (
                  <span className="ms-1 rounded border border-border px-1 text-[9px] font-normal uppercase tracking-wide">
                    {t('qualifiers.single')}
                  </span>
                )}
              </span>
              {row.applied.map(qualifier => {
                const color = colorOf(qualifier)
                return (
                  <span
                    key={qualifier.text}
                    className="inline-flex items-center gap-1 rounded-full border border-border bg-panel py-0.5 pe-1 ps-2 text-xs text-foreground"
                  >
                    {color && (
                      <span
                        aria-hidden
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: color }}
                      />
                    )}
                    <span className="select-text break-words">
                      {qualifier.text}
                    </span>
                    <button
                      type="button"
                      disabled={saving}
                      className="rounded-full p-0.5 text-foreground-subtle hover:bg-panel-hover hover:text-red-400 disabled:cursor-wait disabled:opacity-50"
                      aria-label={t('qualifiers.remove', {
                        qualifier: qualifierLabel(qualifier),
                      })}
                      onClick={() =>
                        void save(
                          annotation.qualifiers.filter(
                            q => !sameQualifier(q, qualifier)
                          )
                        )
                      }
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </span>
                )
              })}
              {row.offered.map(button => {
                const qualifier = buttonQualifier(button)
                return (
                  <button
                    key={button.id}
                    type="button"
                    disabled={saving}
                    className="inline-flex items-center gap-0.5 rounded-full border border-dashed border-border px-2 py-0.5 text-xs text-foreground-subtle hover:border-foreground-subtle hover:bg-panel-hover hover:text-foreground disabled:cursor-wait disabled:opacity-50"
                    aria-label={t('qualifiers.offer', {
                      qualifier: qualifierLabel(qualifier),
                    })}
                    title={t('qualifiers.offer', {
                      qualifier: qualifierLabel(qualifier),
                    })}
                    onClick={() =>
                      void save(
                        toggledQualifiers(
                          annotation.qualifiers,
                          qualifier,
                          isSingleGroup(layout, qualifier.group)
                        )
                      )
                    }
                  >
                    <Plus className="h-3 w-3" />
                    {qualifier.text}
                  </button>
                )
              })}
            </li>
          ))}
        </ul>
      )}

      {adding && (
        <form
          className="space-y-1"
          onSubmit={e => {
            e.preventDefault()
            void add()
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.stopPropagation()
              close()
            }
          }}
        >
          <div className="flex gap-1">
            <Input
              value={group}
              onChange={e => setGroup(e.target.value)}
              list={groupListId}
              placeholder={t('qualifiers.groupPlaceholder')}
              aria-label={t('qualifiers.groupPlaceholder')}
              className="h-7 w-2/5 text-xs"
            />
            <datalist id={groupListId}>
              {groups.map(name => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <Input
              ref={textInput}
              autoFocus
              value={text}
              onChange={e => setText(e.target.value)}
              list={textListId}
              placeholder={t('qualifiers.textPlaceholder')}
              aria-label={t('qualifiers.textPlaceholder')}
              className="h-7 min-w-0 flex-1 text-xs"
            />
            <datalist id={textListId}>
              {texts.map(name => (
                <option key={name} value={name} />
              ))}
            </datalist>
            <Button
              type="submit"
              variant="secondary"
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={!canAdd}
            >
              {t('qualifiers.add')}
            </Button>
          </div>
          {invalid ? (
            <p role="alert" className="text-[10px] text-destructive">
              {t('codeWindow.qualifierSeparator')}
            </p>
          ) : (
            duplicate && (
              <p className="text-[10px] text-foreground-subtle">
                {t('qualifiers.duplicate')}
              </p>
            )
          )}
        </form>
      )}
    </section>
  )
}
