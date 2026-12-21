import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { toast } from 'sonner'
import type { Annotation, TeamSide } from '@/lib/bindings'
import { Label } from '@/components/ui/label'
import { useAnnotationStore } from '@/shared/stores/annotationStore'
import { useProjectStore } from '@/shared/stores/projectStore'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import {
  TEAM_COLORS,
  TEAM_SIDES,
  teamLabel,
  teamNamesOf,
} from '../utils/annotationTeam'

/** The annotation's team, home, away or none; each change one undo step. */
export function TeamSelect({ annotation }: { annotation: Annotation }) {
  const { t } = useTranslation()
  const id = useId()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const [saving, setSaving] = useState(false)
  const names = teamNamesOf(analysis)

  const change = async (team: TeamSide | null) => {
    const project = useProjectStore.getState().currentProject
    if (!project || saving) return
    setSaving(true)
    try {
      const saved = await useAnnotationStore
        .getState()
        .setTeam(project.projectDir, annotation.id, team)
      if (!saved) toast.error(t('annotation.team.saveFailed'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-2">
      <Label htmlFor={id} className="text-foreground-subtle text-xs">
        {t('annotation.team.label')}
      </Label>
      <div className="flex items-center gap-2">
        <span
          aria-hidden
          className="size-2.5 shrink-0 rounded-full border border-border"
          style={{
            background: annotation.team
              ? TEAM_COLORS[annotation.team]
              : 'transparent',
          }}
        />
        <select
          id={id}
          value={annotation.team ?? ''}
          disabled={saving}
          onChange={event =>
            void change((event.target.value || null) as TeamSide | null)
          }
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-panel px-2 text-sm text-foreground disabled:cursor-wait disabled:opacity-50"
        >
          <option value="">{t('annotation.team.none')}</option>
          {TEAM_SIDES.map(side => (
            <option key={side} value={side}>
              {teamLabel(t, side, names)}
            </option>
          ))}
        </select>
      </div>
    </div>
  )
}
