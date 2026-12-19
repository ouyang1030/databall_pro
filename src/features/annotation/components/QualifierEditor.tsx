import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import type { Annotation, Qualifier } from '@/lib/bindings'
import { containsQualifierSeparator } from '@/lib/tag-separator'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import {
  buttonQualifier,
  isQualifierButton,
  qualifierLabel,
  sameQualifier,
} from '../utils/qualifiers'

/** The selected annotation's qualifiers: each removable, plus a form to add
 *  one. Every addition or removal is one undo step. */
export function QualifierEditor({ annotation }: { annotation: Annotation }) {
  const { t } = useTranslation()
  const annotations = useAnnotationStore(state => state.annotations)
  const buttons = useCodeWindowStore(state => state.layout?.buttons)
  const [group, setGroup] = useState('')
  const [text, setText] = useState('')

  // Offer every qualifier the project already uses, and those its qualifier
  // buttons attach, so a group or text is not spelled two ways.
  const known: Qualifier[] = [
    ...annotations.flatMap(a => a.qualifiers),
    ...(buttons ?? []).filter(isQualifierButton).map(buttonQualifier),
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
  const canAdd =
    !invalid &&
    candidate.text !== '' &&
    !annotation.qualifiers.some(q => sameQualifier(q, candidate))

  const save = async (qualifiers: Qualifier[]) => {
    const project = useProjectStore.getState().currentProject
    if (!project) return false
    const saved = await useAnnotationStore
      .getState()
      .setQualifiers(project.projectDir, annotation.id, qualifiers)
    if (!saved) toast.error(t('qualifiers.saveFailed'))
    return saved !== null
  }

  const add = async () => {
    if (!canAdd) return
    if (await save([...annotation.qualifiers, candidate])) setText('')
  }

  const groupListId = `qualifier-groups-${annotation.id}`
  const textListId = `qualifier-texts-${annotation.id}`

  return (
    <div className="space-y-2">
      <Label className="text-foreground-subtle text-xs">
        {t('qualifiers.title')}
      </Label>
      {annotation.qualifiers.length === 0 ? (
        <p className="text-xs text-foreground-subtle">
          {t('qualifiers.empty')}
        </p>
      ) : (
        <ul className="flex flex-wrap gap-1">
          {annotation.qualifiers.map(qualifier => (
            <li
              key={qualifierLabel(qualifier)}
              className="flex items-center gap-1 rounded-full border border-border bg-panel px-2 py-0.5 text-xs text-foreground"
            >
              <span className="select-text">
                {qualifier.group && (
                  <span className="text-foreground-subtle">
                    {qualifier.group}:{' '}
                  </span>
                )}
                {qualifier.text}
              </span>
              <button
                type="button"
                className="text-foreground-subtle hover:text-red-400"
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
            </li>
          ))}
        </ul>
      )}
      <form
        className="flex gap-1"
        onSubmit={e => {
          e.preventDefault()
          void add()
        }}
      >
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
          value={text}
          onChange={e => setText(e.target.value)}
          list={textListId}
          placeholder={t('qualifiers.textPlaceholder')}
          aria-label={t('qualifiers.textPlaceholder')}
          className="h-7 flex-1 text-xs"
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
      </form>
      {invalid && (
        <p role="alert" className="text-[10px] text-destructive">
          {t('codeWindow.qualifierSeparator')}
        </p>
      )}
    </div>
  )
}
