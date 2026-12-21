import type { TFunction } from 'i18next'
import type { CodeButton, ProviderAnalysisData, TeamSide } from '@/lib/bindings'

export const TEAM_SIDES: readonly TeamSide[] = ['home', 'away']

/** Clip colors while both teams show: home red, away blue. */
export const TEAM_COLORS: Record<TeamSide, string> = {
  home: '#EF4444',
  away: '#3B82F6',
}

/** The active dataset's team names by side. */
export type TeamNames = Partial<Record<TeamSide, string>>

export function teamNamesOf(
  analysis: Pick<ProviderAnalysisData, 'teams'> | null
): TeamNames {
  const names: TeamNames = {}
  for (const team of analysis?.teams ?? []) {
    const side = team.side.toLowerCase()
    const name = team.name?.trim()
    if ((side === 'home' || side === 'away') && name) names[side] = name
  }
  return names
}

/** `Home (Ajax)`, or `Home` while the dataset names no team. */
export function teamLabel(
  t: TFunction,
  side: TeamSide,
  names: TeamNames
): string {
  const name = names[side]
  return name
    ? t(`annotation.team.${side}Named`, { name })
    : t(`annotation.team.${side}`)
}

/** A button that sets the target annotation's team instead of recording. */
export function isTeamButton(button: CodeButton): boolean {
  return button.buttonType === 'team'
}

/** The team a team button sets; home when the layout names none. */
export function buttonTeam(button: CodeButton): TeamSide {
  return button.team ?? 'home'
}

/** The annotation's team after a team button: pressing the team it has
 *  clears it, any other press sets it. */
export function toggledTeam(
  current: TeamSide | null,
  pressed: TeamSide
): TeamSide | null {
  return current === pressed ? null : pressed
}
