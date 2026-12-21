import { useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCurrentLanguage } from '@/hooks/use-language'
import { useCodeWindowStore } from '@/shared/stores/codeWindowStore'
import type { CodeButton, TeamSide } from '@/lib/bindings'
import { codesOf, isLinkable } from '../utils/linkedQualifiers'
import {
  containsQualifierSeparator,
  containsTagSeparator,
} from '@/lib/tag-separator'
import {
  isQualifierButton,
  isSingleGroup,
} from '@/features/annotation/utils/qualifiers'
import { isTagButton } from '@/features/annotation/utils/annotationTag'
import {
  buttonTeam,
  isTeamButton,
  TEAM_COLORS,
  TEAM_SIDES,
} from '@/features/annotation/utils/annotationTeam'

type TagField = 'label' | 'category' | 'subcategory' | 'group'

const COLOR_SWATCHES = [
  '#0FA06F',
  '#2196F3',
  '#FF9800',
  '#E91E63',
  '#9C27B0',
  '#90CBFB',
  '#263238',
  '#607D8B',
  '#795548',
  '#3F51B5',
  '#FFEB3B',
  '#F44336',
  '#009688',
  '#673AB7',
  '#CE93D8',
  '#1565C0',
  '#813032',
  '#E5F4D5',
  '#556600',
  '#9E9E9E',
  '#F87171',
]

export function ButtonPropertiesPanel() {
  const { t } = useTranslation()
  const language = useCurrentLanguage()
  const selectedButtonIds = useCodeWindowStore(
    state => state.selectedButtonIds || []
  )
  const layout = useCodeWindowStore(state => state.layout)
  const duplicateShortcuts = useCodeWindowStore(
    state => state.duplicateShortcuts
  )

  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const [rejectedField, setRejectedField] = useState<TagField | null>(null)
  const [linkDraft, setLinkDraft] = useState('')
  const [linkRejected, setLinkRejected] = useState(false)
  const dragRef = useRef<{
    startX: number
    startY: number
    origX: number
    origY: number
  } | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  if (selectedButtonIds.length === 0 || !layout) return null

  const handlePanelPointerDown = (e: React.PointerEvent) => {
    const tag = (e.target as HTMLElement).tagName.toLowerCase()
    if (
      tag === 'input' ||
      tag === 'button' ||
      (e.target as HTMLElement).closest('button')
    )
      return

    e.preventDefault()
    e.stopPropagation()

    const el = panelRef.current
    const parent = el?.offsetParent as HTMLElement | null
    if (!el || !parent) return

    const parentRect = parent.getBoundingClientRect()
    let origX: number, origY: number
    if (pos) {
      origX = pos.x
      origY = pos.y
    } else {
      const rect = el.getBoundingClientRect()
      origX = ((rect.left - parentRect.left) / parentRect.width) * 100
      origY = ((rect.top - parentRect.top) / parentRect.height) * 100
    }

    dragRef.current = { startX: e.clientX, startY: e.clientY, origX, origY }
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  const handlePanelPointerMove = (e: React.PointerEvent) => {
    if (!dragRef.current) return
    const el = panelRef.current
    const parent = el?.offsetParent as HTMLElement | null
    if (!parent) return
    const parentRect = parent.getBoundingClientRect()
    const dx = ((e.clientX - dragRef.current.startX) / parentRect.width) * 100
    const dy = ((e.clientY - dragRef.current.startY) / parentRect.height) * 100
    setPos({ x: dragRef.current.origX + dx, y: dragRef.current.origY + dy })
  }

  const handlePanelPointerUp = () => {
    dragRef.current = null
  }

  const selectedButtons = layout.buttons.filter(b =>
    selectedButtonIds.includes(b.id)
  )

  const allSameColor = selectedButtons.every(
    b => b.color === selectedButtons[0]?.color
  )
    ? selectedButtons[0]?.color
    : null

  const allSameCategory = selectedButtons.every(
    b => b.category === selectedButtons[0]?.category
  )
    ? selectedButtons[0]?.category
    : ''

  const allSameSubcategory = selectedButtons.every(
    b => b.subcategory === selectedButtons[0]?.subcategory
  )
    ? (selectedButtons[0]?.subcategory ?? '')
    : ''

  // Tag buttons turn label/category/subcategory into annotation tags, which
  // may not contain the export separator. A qualifier button's label and
  // group become a qualifier, which may contain neither export separator.
  // Text headers and team buttons are free-form.
  const createsAnnotations = selectedButtons.some(isTagButton)
  const qualifies = selectedButtons.some(isQualifierButton)
  const allQualifiers = selectedButtons.every(isQualifierButton)
  const allTags = selectedButtons.every(isTagButton)
  const allTeams = selectedButtons.every(isTeamButton)
  /** A tag button's fixed team, or the team a team button sets. */
  const teamOf = (b: CodeButton): TeamSide | null =>
    isTeamButton(b) ? buttonTeam(b) : (b.team ?? null)
  // Undefined while the selection holds different teams.
  const first = selectedButtons[0]
  const sharedTeam =
    first && selectedButtons.every(b => teamOf(b) === teamOf(first))
      ? teamOf(first)
      : undefined
  // Qualifier buttons and text headers can show only for some codes.
  const allLinkable = selectedButtons.every(isLinkable)
  const isQualifierField = (field: TagField) =>
    field === 'label' || field === 'group'
  const rejects = (field: TagField, value: string | null | undefined) =>
    (qualifies &&
      isQualifierField(field) &&
      containsQualifierSeparator(value)) ||
    (createsAnnotations && field !== 'group' && containsTagSeparator(value))

  /** Refuse an edit that would put an export separator into a tag. */
  const acceptTagText = (field: TagField, value: string) => {
    if (rejects(field, value)) {
      setRejectedField(field)
      return false
    }
    if (rejectedField === field) setRejectedField(null)
    return true
  }

  const separatorHint = (field: TagField, value: string | null | undefined) =>
    rejectedField === field || rejects(field, value) ? (
      <p role="alert" className="text-[10px] text-destructive mt-0.5">
        {qualifies && isQualifierField(field)
          ? t('codeWindow.qualifierSeparator', {
              defaultValue:
                '";" and "|" are not allowed: exports use them to separate annotations and qualifiers',
            })
          : t('codeWindow.tagSeparator', {
              defaultValue:
                '";" is not allowed: exports use it to separate simultaneous annotations',
            })}
      </p>
    ) : null

  const allSameGroup = selectedButtons.every(
    b => (b.qualifierGroup ?? '') === (selectedButtons[0]?.qualifierGroup ?? '')
  )
    ? (selectedButtons[0]?.qualifierGroup ?? '')
    : ''
  // Single choice belongs to the group, so it is offered only when the
  // selection names one group, and it applies to every button of that group.
  const selectedGroup = allSameGroup.trim()
  const groupIsSingle = isSingleGroup(layout, selectedGroup || null)

  /** One property change across a selection is one undo step. */
  /** Join label lists the way the active language does — a hardcoded
   *  separator reads wrong in half of the locales we ship. */
  const formatLabelList = (labels: string[]): string => {
    try {
      return new Intl.ListFormat(language, {
        style: 'long',
        type: 'conjunction',
      }).format(labels)
    } catch {
      return labels.join(', ')
    }
  }

  /** The other buttons already bound to `shortcut`, if any. Reported for the
   *  selected button so a dead binding is visible where it is created. */
  const conflictingLabels = (shortcut: string | null): string[] => {
    if (!shortcut) return []
    const key = shortcut.toLowerCase()
    if (!duplicateShortcuts.includes(key)) return []
    return (layout?.buttons ?? [])
      .filter(
        b =>
          b.id !== selectedButtonIds[0] &&
          b.buttonType !== 'text' &&
          b.shortcut?.toLowerCase() === key
      )
      .map(b => b.label)
  }

  // Codes a qualifier button can show for: those of the layout's code buttons.
  const layoutCodes = [
    ...new Set(
      (layout?.buttons ?? []).filter(b => !isLinkable(b)).flatMap(codesOf)
    ),
  ].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
  const linkedCodes = [
    ...new Set(selectedButtons.flatMap(b => b.linkedCodes ?? [])),
  ]
  /** A change to every selected button's links is one undo step. */
  const changeLinks = (change: (links: string[]) => string[]) => {
    const store = useCodeWindowStore.getState()
    store.beginGesture()
    for (const b of selectedButtons) {
      const links = change(b.linkedCodes ?? [])
      store.updateButton(b.id, {
        linkedCodes: links.length > 0 ? links : null,
      })
    }
    store.commitGesture()
  }
  const addLink = () => {
    const code = linkDraft.trim()
    if (!code) return
    // A link is matched against code text, so it follows its rule.
    if (containsTagSeparator(code)) {
      setLinkRejected(true)
      return
    }
    changeLinks(links => (links.includes(code) ? links : [...links, code]))
    setLinkDraft('')
  }

  const bulkUpdate = (updates: Partial<CodeButton>) => {
    const store = useCodeWindowStore.getState()
    store.beginGesture()
    for (const b of selectedButtons) {
      store.updateButton(b.id, updates)
    }
    store.commitGesture()
  }
  /** Turn the selection into team buttons, one undo step; each keeps the
   *  team it had and a button without one sets the home team. */
  const makeTeamButtons = () => {
    const store = useCodeWindowStore.getState()
    store.beginGesture()
    for (const b of selectedButtons) {
      store.updateButton(b.id, { buttonType: 'team', team: b.team ?? 'home' })
    }
    store.commitGesture()
  }

  const isSingle = selectedButtonIds.length === 1
  const button = isSingle ? selectedButtons[0] : null

  if (isSingle && !button) return null

  return (
    <div
      ref={panelRef}
      className="absolute w-52 bg-panel border border-divider-strong rounded-lg p-3 shadow-xl z-50 space-y-3 cursor-grab active:cursor-grabbing properties-panel"
      style={
        pos
          ? { left: `${pos.x}%`, top: `${pos.y}%` }
          : { right: '8px', top: '8px' }
      }
      onPointerDown={handlePanelPointerDown}
      onPointerMove={handlePanelPointerMove}
      onPointerUp={handlePanelPointerUp}
      onClick={e => e.stopPropagation()}
    >
      <h3 className="text-xs font-semibold text-foreground">
        {isSingle
          ? t('codeWindow.properties', { defaultValue: 'Button Properties' })
          : t('codeWindow.bulkProperties', {
              defaultValue: 'Selection Properties',
            })}
      </h3>

      {!isSingle && (
        <p className="text-[10px] text-foreground-subtle font-medium italic">
          {t('codeWindow.selectedCount', {
            defaultValue: '{{count}} buttons selected',
            count: selectedButtonIds.length,
          })}
        </p>
      )}

      {/* Label (Single select only) */}
      {isSingle && button && (
        <div>
          <label className="text-[10px] text-foreground-subtle block mb-0.5">
            {t('codeWindow.label', { defaultValue: 'Label' })}
          </label>
          <input
            type="text"
            value={button.label}
            onChange={e => {
              if (!acceptTagText('label', e.target.value)) return
              useCodeWindowStore
                .getState()
                .updateButton(button.id, { label: e.target.value })
            }}
            className="w-full h-7 px-2 text-xs bg-panel-raised border border-divider-strong rounded text-foreground focus:outline-none focus:border-blue-500 cursor-text"
          />
          {separatorHint('label', button.label)}
        </div>
      )}

      {/* Type Selector (Single or Bulk) */}
      <div>
        <label className="text-[10px] text-foreground-subtle block mb-0.5">
          {t('codeWindow.buttonType', { defaultValue: 'Button Type' })}
        </label>
        {/* Four options in two rows of a narrow panel: long labels wrap onto
            two lines, so the buttons grow with tight leading and stretch to
            one height. */}
        <div className="grid grid-cols-2 gap-1">
          <button
            type="button"
            onClick={() =>
              isSingle && button
                ? useCodeWindowStore
                    .getState()
                    .updateButton(button.id, { buttonType: 'tag' })
                : bulkUpdate({ buttonType: 'tag' })
            }
            className={`min-h-7 px-1 py-1 text-[10px] leading-tight text-center break-words hyphens-auto rounded border font-medium cursor-pointer transition-colors flex items-center justify-center ${
              allTags
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-panel-raised border-divider-strong text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('codeWindow.typeTag', { defaultValue: 'Tag' })}
          </button>
          <button
            type="button"
            onClick={() =>
              isSingle && button
                ? useCodeWindowStore.getState().updateButton(button.id, {
                    buttonType: 'qualifier',
                    team: null,
                  })
                : bulkUpdate({ buttonType: 'qualifier', team: null })
            }
            className={`min-h-7 px-1 py-1 text-[10px] leading-tight text-center break-words hyphens-auto rounded border font-medium cursor-pointer transition-colors flex items-center justify-center ${
              allQualifiers
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-panel-raised border-divider-strong text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('codeWindow.typeQualifier', { defaultValue: 'Qualifier' })}
          </button>
          <button
            type="button"
            onClick={makeTeamButtons}
            className={`min-h-7 px-1 py-1 text-[10px] leading-tight text-center break-words hyphens-auto rounded border font-medium cursor-pointer transition-colors flex items-center justify-center ${
              allTeams
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-panel-raised border-divider-strong text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('codeWindow.typeTeam')}
          </button>
          <button
            type="button"
            onClick={() =>
              isSingle && button
                ? useCodeWindowStore
                    .getState()
                    .updateButton(button.id, { buttonType: 'text', team: null })
                : bulkUpdate({ buttonType: 'text', team: null })
            }
            className={`min-h-7 px-1 py-1 text-[10px] leading-tight text-center break-words hyphens-auto rounded border font-medium cursor-pointer transition-colors flex items-center justify-center ${
              (
                isSingle
                  ? button?.buttonType === 'text'
                  : selectedButtons.every(b => b.buttonType === 'text')
              )
                ? 'bg-blue-600 border-blue-500 text-white'
                : 'bg-panel-raised border-divider-strong text-muted-foreground hover:text-foreground'
            }`}
          >
            {t('codeWindow.typeText', { defaultValue: 'Text Header' })}
          </button>
        </div>
      </div>

      {/* Color (Single or Bulk) */}
      <div>
        <label className="text-[10px] text-foreground-subtle block mb-0.5">
          {t('codeWindow.color', { defaultValue: 'Color' })}
        </label>
        <div className="flex flex-wrap gap-1">
          {COLOR_SWATCHES.map(c => {
            const isActive = isSingle ? button?.color === c : allSameColor === c
            return (
              <button
                key={c}
                onClick={() =>
                  isSingle && button
                    ? useCodeWindowStore
                        .getState()
                        .updateButton(button.id, { color: c })
                    : bulkUpdate({ color: c })
                }
                className={`w-5 h-5 rounded-sm border cursor-pointer ${
                  isActive ? 'border-white scale-110' : 'border-divider-strong'
                }`}
                style={{ backgroundColor: c }}
              />
            )
          })}
        </div>
      </div>

      {allQualifiers && (
        <>
          {/* Qualifier group (Single or Bulk) */}
          <div>
            <label className="text-[10px] text-foreground-subtle block mb-0.5">
              {t('codeWindow.qualifierGroup', { defaultValue: 'Group' })}
            </label>
            <input
              type="text"
              value={isSingle ? (button?.qualifierGroup ?? '') : allSameGroup}
              placeholder={t('codeWindow.qualifierGroupPlaceholder', {
                defaultValue: 'e.g. Outcome',
              })}
              onChange={e => {
                if (!acceptTagText('group', e.target.value)) return
                const qualifierGroup = e.target.value || null
                if (isSingle && button) {
                  useCodeWindowStore
                    .getState()
                    .updateButton(button.id, { qualifierGroup })
                } else {
                  bulkUpdate({ qualifierGroup })
                }
              }}
              className="w-full h-7 px-2 text-xs bg-panel-raised border border-divider-strong rounded text-foreground focus:outline-none focus:border-blue-500 cursor-text"
            />
            {separatorHint(
              'group',
              isSingle ? button?.qualifierGroup : allSameGroup
            )}
          </div>

          {/* Single or multiple choice: a setting of the whole group. The
              explanation is a hover hint, so the panel stays one line. */}
          <label
            title={
              selectedGroup
                ? t('codeWindow.singleChoiceHint')
                : t('codeWindow.singleNeedsGroup')
            }
            className={`flex items-center gap-1.5 text-[10px] text-foreground-subtle ${
              selectedGroup ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'
            }`}
          >
            <input
              type="checkbox"
              checked={groupIsSingle}
              disabled={!selectedGroup}
              onChange={e =>
                useCodeWindowStore
                  .getState()
                  .setQualifierGroupSingle(selectedGroup, e.target.checked)
              }
            />
            <span>{t('codeWindow.singleChoice')}</span>
          </label>
        </>
      )}

      {/* Team: what a tag button records, or what a team button sets. */}
      {(allTags || allTeams) && (
        <div
          title={
            allTeams
              ? t('codeWindow.teamButtonHint')
              : t('codeWindow.tagTeamHint')
          }
        >
          <label className="text-[10px] text-foreground-subtle block mb-0.5">
            {t('annotation.team.label')}
          </label>
          <div
            className={`grid gap-1 ${allTeams ? 'grid-cols-2' : 'grid-cols-3'}`}
          >
            {(allTeams ? TEAM_SIDES : [null, ...TEAM_SIDES]).map(side => (
              <button
                key={side ?? 'none'}
                type="button"
                aria-pressed={sharedTeam === side}
                onClick={() => bulkUpdate({ team: side })}
                className={`min-h-7 px-1 py-1 text-[10px] leading-tight text-center rounded border font-medium cursor-pointer transition-colors flex items-center justify-center gap-1 ${
                  sharedTeam === side
                    ? 'bg-blue-600 border-blue-500 text-white'
                    : 'bg-panel-raised border-divider-strong text-muted-foreground hover:text-foreground'
                }`}
              >
                {side && (
                  <span
                    aria-hidden
                    className="inline-block size-2 shrink-0 rounded-full"
                    style={{ backgroundColor: TEAM_COLORS[side] }}
                  />
                )}
                {side
                  ? t(`annotation.team.${side}`)
                  : t('annotation.team.none')}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Linked codes: none shows the buttons always. */}
      {allLinkable && (
        <div title={t('codeWindow.linkedCodesHint')}>
          <label className="text-[10px] text-foreground-subtle block mb-0.5">
            {t('codeWindow.linkedCodes')}
          </label>
          {linkedCodes.length > 0 && (
            <div className="flex flex-wrap gap-1 mb-1">
              {linkedCodes.map(code => (
                <span
                  key={code}
                  className="inline-flex items-center gap-0.5 rounded border border-divider-strong bg-panel-raised px-1 text-[10px] text-foreground"
                >
                  {code}
                  <button
                    type="button"
                    aria-label={t('codeWindow.removeLinkedCode', { code })}
                    onClick={() =>
                      changeLinks(links => links.filter(c => c !== code))
                    }
                    className="text-foreground-subtle hover:text-foreground"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
          <input
            type="text"
            list="code-window-linked-codes"
            aria-label={t('codeWindow.linkedCodes')}
            value={linkDraft}
            placeholder={t('codeWindow.linkedCodesPlaceholder')}
            onChange={e => {
              setLinkDraft(e.target.value)
              setLinkRejected(false)
            }}
            onKeyDown={e => {
              if (e.key !== 'Enter') return
              e.preventDefault()
              addLink()
            }}
            className="w-full h-7 px-2 text-xs bg-panel-raised border border-divider-strong rounded text-foreground focus:outline-none focus:border-blue-500 cursor-text"
          />
          <datalist id="code-window-linked-codes">
            {layoutCodes.map(code => (
              <option key={code} value={code} />
            ))}
          </datalist>
          {linkRejected && (
            <p role="alert" className="text-[10px] text-destructive mt-0.5">
              {t('codeWindow.tagSeparator', {
                defaultValue:
                  '";" is not allowed: exports use it to separate simultaneous annotations',
              })}
            </p>
          )}
        </div>
      )}

      {!allQualifiers && !allTeams && (
        <>
          {/* Category (Single or Bulk) */}
          <div>
            <label className="text-[10px] text-foreground-subtle block mb-0.5">
              {t('codeWindow.category', { defaultValue: 'Category' })}
            </label>
            <input
              type="text"
              value={isSingle ? (button?.category ?? '') : allSameCategory}
              placeholder={isSingle ? '' : '(mixed)'}
              onChange={e => {
                if (!acceptTagText('category', e.target.value)) return
                if (isSingle && button) {
                  useCodeWindowStore
                    .getState()
                    .updateButton(button.id, { category: e.target.value })
                } else {
                  bulkUpdate({ category: e.target.value })
                }
              }}
              className="w-full h-7 px-2 text-xs bg-panel-raised border border-divider-strong rounded text-foreground focus:outline-none focus:border-blue-500 cursor-text"
            />
            {separatorHint(
              'category',
              isSingle ? button?.category : allSameCategory
            )}
          </div>

          {/* Subcategory (Single or Bulk) */}
          <div>
            <label className="text-[10px] text-foreground-subtle block mb-0.5">
              {t('codeWindow.subcategory', { defaultValue: 'Subcategory' })}
            </label>
            <input
              type="text"
              value={
                isSingle ? (button?.subcategory ?? '') : allSameSubcategory
              }
              placeholder={isSingle ? '' : '(mixed)'}
              onChange={e => {
                if (!acceptTagText('subcategory', e.target.value)) return
                if (isSingle && button) {
                  useCodeWindowStore.getState().updateButton(button.id, {
                    subcategory: e.target.value || null,
                  })
                } else {
                  bulkUpdate({ subcategory: e.target.value || null })
                }
              }}
              className="w-full h-7 px-2 text-xs bg-panel-raised border border-divider-strong rounded text-foreground focus:outline-none focus:border-blue-500 cursor-text"
            />
            {separatorHint(
              'subcategory',
              isSingle ? button?.subcategory : allSameSubcategory
            )}
          </div>
        </>
      )}

      {/* Shortcut (Single select only) */}
      {isSingle && button && (
        <div>
          <label className="text-[10px] text-foreground-subtle block mb-0.5">
            {t('codeWindow.shortcut', { defaultValue: 'Shortcut' })}
          </label>
          <input
            type="text"
            value={button.shortcut ?? ''}
            maxLength={1}
            onChange={e =>
              useCodeWindowStore
                .getState()
                .updateButton(button.id, { shortcut: e.target.value || null })
            }
            className={`w-full h-7 px-2 text-xs bg-panel-raised border rounded text-foreground focus:outline-none font-mono cursor-text ${
              conflictingLabels(button.shortcut).length > 0
                ? 'border-red-500 focus:border-red-500'
                : 'border-divider-strong focus:border-blue-500'
            }`}
            placeholder="e.g. q"
          />
          {conflictingLabels(button.shortcut).length > 0 && (
            <p className="mt-1 text-[10px] leading-tight text-red-400">
              {t('codeWindow.shortcutConflict', {
                buttons: formatLabelList(conflictingLabels(button.shortcut)),
                defaultValue:
                  'Also assigned to {{buttons}}. Only one button can fire on this key.',
              })}
            </p>
          )}
        </div>
      )}

      {/* Actions */}
      <div className="grid grid-cols-2 gap-1 pt-1">
        {isSingle && button ? (
          <>
            <button
              type="button"
              onClick={() =>
                useCodeWindowStore.getState().duplicateButton(button.id)
              }
              className="h-7 px-1.5 text-xs rounded border border-divider-strong bg-panel-raised font-medium text-muted-foreground hover:text-foreground hover:bg-panel-hover transition-colors flex items-center justify-center cursor-pointer"
            >
              {t('codeWindow.duplicate', { defaultValue: 'Duplicate' })}
            </button>
            <button
              type="button"
              onClick={() =>
                useCodeWindowStore.getState().deleteButton(button.id)
              }
              className="h-7 px-1.5 text-xs rounded border border-red-900/50 bg-red-950/20 font-medium text-red-400 hover:text-red-300 hover:bg-red-950/40 transition-colors flex items-center justify-center cursor-pointer"
            >
              {t('codeWindow.delete', { defaultValue: 'Delete' })}
            </button>
          </>
        ) : (
          <button
            type="button"
            onClick={() =>
              useCodeWindowStore.getState().deleteSelectedButtons()
            }
            className="col-span-2 h-7 px-1.5 text-xs rounded border border-red-900/50 bg-red-950/20 font-medium text-red-400 hover:text-red-300 hover:bg-red-950/40 transition-colors flex items-center justify-center cursor-pointer"
          >
            {t('codeWindow.deleteSelected', {
              defaultValue: 'Delete Selected',
            })}
          </button>
        )}
      </div>
    </div>
  )
}
