import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { PlayerPassages } from '@/lib/bindings'
import { useTrackingStore } from '@/shared/stores/trackingStore'
import { useDataClock } from '../hooks/useDataClock'
import {
  LENGTHS,
  passageKey,
  passageOf,
  type Measure,
  type PassageKey,
} from '../utils/passages'
import { providerPlayerLabel } from '../utils/providerLabels'
import { tenthsLabel } from '../utils/stats'
import { MetricsTable, type PlayerListProps } from './MetricsTable'
import { Opens } from './Opens'
import { StatsReview } from './StatsReview'

/** Keeps its place between others where Arabic and Latin meet. */
const isolated = (text: string) => `\u2068${text}\u2069`

/** Every player's most demanding passages, and the video of those opened. */
export function PassageTable({
  onJump,
  ...list
}: PlayerListProps<PlayerPassages, PassageKey> & { onJump: () => void }) {
  const { t } = useTranslation()
  const analysis = useTrackingStore(state => state.providerAnalysis)
  const { toVideo } = useDataClock()
  const [chosen, setChosen] = useState<{
    player: PlayerPassages
    measure: Measure
    key: PassageKey
  }>()
  const fast = `${t('analysis.metrics.table.hsr')} + ${t('analysis.metrics.table.sprint')}`
  const names = { distance: t('analysis.player.distance'), fast }
  const lengthName = (n: number) => t('analysis.metrics.minutes', { n })

  // All lengths of the measure chosen, so that they can be told apart.
  const found = chosen
    ? LENGTHS.flatMap(minutes => {
        const key = passageKey(chosen.measure, minutes)
        const of = passageOf(chosen.player, key)
        return of?.rate ? [{ key, ...of }] : []
      })
    : []

  // The shorter list may no longer reach down to the player.
  const view = useRef<HTMLDivElement>(null)
  const player = chosen?.player
  useEffect(() => {
    if (player)
      view.current
        ?.querySelector('td [aria-pressed="true"]')
        ?.scrollIntoView?.({ block: 'nearest' })
  }, [player])

  return (
    <div ref={view} className="grid min-w-0 gap-4">
      <MetricsTable
        {...list}
        // Leaves room for the video.
        className={chosen && 'max-h-[30dvh]'}
        groups={(['distance', 'fast'] as const).map(measure => ({
          label: (
            <>
              {names[measure]} <bdi>(m/min)</bdi>
              {measure === 'fast' && (
                <span className="font-normal text-muted-foreground">
                  {' '}
                  <bdi>{t('analysis.metrics.zones.fast')}</bdi>
                </span>
              )}
            </>
          ),
          columns: LENGTHS.map(minutes => ({
            key: passageKey(measure, minutes),
            label: lengthName(minutes),
            name: `${names[measure]}, ${lengthName(minutes)}`,
          })),
        }))}
        cell={(player, key) => {
          const of = passageOf(player, key)
          if (!of) {
            const n = Number(key.split(' ')[1])
            const reason = t('analysis.metrics.tooShort', { n })
            return (
              <span title={reason}>
                —<span className="sr-only"> {reason}</span>
              </span>
            )
          }
          return (
            <Opens
              isOpen={chosen?.player === player && chosen.key === key}
              isEmpty={of.rate === 0}
              onOpen={() =>
                setChosen({
                  player,
                  key,
                  measure: key.startsWith('fast') ? 'fast' : 'distance',
                })
              }
            >
              {of.rate.toFixed(1)}
            </Opens>
          )
        }}
      />
      {chosen && (
        <StatsReview
          key={`${chosen.player.teamId} ${chosen.player.playerId} ${chosen.measure}`}
          isWide
          moments={found.map(({ minutes, passage }) => {
            const from = passage.startMs / 1000
            const to = from + minutes * 60
            return {
              start: toVideo ? toVideo(from) : NaN,
              end: toVideo ? toVideo(to) : NaN,
              clock: tenthsLabel(toVideo ? toVideo(from) : from),
              caption: [
                isolated(lengthName(minutes)),
                isolated(`${passage.metres.toFixed(1)} m`),
                `${fast} ${isolated(`${passage.fastMetres.toFixed(1)} m`)}`,
              ].join(', '),
            }
          })}
          selected={found.findIndex(({ key }) => key === chosen.key)}
          onSelect={i => {
            const key = found[i]?.key
            if (key) setChosen({ ...chosen, key })
          }}
          onJump={onJump}
        >
          <p className="font-medium">
            <bdi>{providerPlayerLabel(analysis, chosen.player.playerId)}</bdi>,{' '}
            {names[chosen.measure]}
          </p>
        </StatsReview>
      )}
    </div>
  )
}
