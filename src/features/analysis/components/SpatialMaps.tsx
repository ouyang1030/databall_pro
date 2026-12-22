import {
  useEffect,
  useRef,
  useState,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { useTranslation } from 'react-i18next'
import type { PlayerScope, Region, TeamSide } from '@/lib/bindings'
import { cn } from '@/lib/utils'
import { Segments } from '@/shared/components/Segments'
import { clipMoments, usePlayerAnalysis } from '../hooks/usePlayerAnalysis'
import type { PlayerScopeState } from '../hooks/useScope'
import { HEATMAP_GRID } from '../utils/heatmapCanvas'
import { spatialDensity } from '../utils/kde'
import { boxText, normalizedBox, type Box, type Zone } from '../utils/passes'
import { MINUS, signed } from '../utils/stats'
import { Choices } from './Choices'
import { CompareButton } from './ScopeBar'
import { StatsReview } from './StatsReview'

/** From the left touchline to the right one, the team attacking right. */
const CHANNELS: { channel: number; zone: Zone; from: number; to: number }[] = [
  { channel: 2, zone: 'leftWing', from: 34, to: 20.16 },
  { channel: 1, zone: 'leftHalfSpace', from: 20.16, to: 9.16 },
  { channel: 0, zone: 'centre', from: 9.16, to: -9.16 },
  { channel: -1, zone: 'rightHalfSpace', from: -9.16, to: -20.16 },
  { channel: -2, zone: 'rightWing', from: -20.16, to: -34 },
]
const WHOLE: Box = [-52.5, -34, 52.5, 34]

/** What is asked about, together; the whole pitch where there is none. */
export interface Areas {
  channels: number[]
  boxes: Box[]
}

/** The channel that holds most of a position map, whose rows go from the left. */
function fullestChannel(grid: number[]): number | undefined {
  const { width, height } = HEATMAP_GRID
  const seconds = new Map<number, number>()
  for (let j = 0; j < height; j++) {
    const y = 34 - (68 * (j + 0.5)) / height
    const at = CHANNELS.find(({ to }) => y >= to)?.channel ?? 0
    for (let i = 0; i < width; i++)
      seconds.set(at, (seconds.get(at) ?? 0) + (grid[j * width + i] ?? 0))
  }
  const [first] = [...seconds].sort(([, a], [, b]) => b - a)
  return first && first[1] > 0 ? first[0] : undefined
}

/** A pointer that moves less than this many metres has clicked. */
const CLICK_M = 1

function pitchPoint(event: PointerEvent<SVGSVGElement>): [number, number] {
  const rect = event.currentTarget.getBoundingClientRect()
  return [
    Math.max(
      -52.5,
      Math.min(52.5, (105 * (event.clientX - rect.left)) / rect.width - 52.5)
    ),
    Math.max(
      -34,
      Math.min(34, 34 - (68 * (event.clientY - rect.top)) / rect.height)
    ),
  ]
}

function Pitch({
  label,
  grid,
  max,
  boxes,
  onDraw,
  onPick,
  isDifference = false,
}: {
  label: string
  grid: Float64Array | null
  max: number
  /** The chosen areas; those with a number carry it. */
  boxes: { box: Box; number?: number }[]
  onDraw: (box: Box) => void
  /** A click at this distance from the middle, the left wing first. */
  onPick: (y: number) => void
  isDifference?: boolean
}) {
  const ref = useRef<HTMLCanvasElement>(null)
  const [drag, setDrag] = useState<Box | null>(null)
  useEffect(() => {
    const ctx = ref.current?.getContext('2d')
    if (!ctx) return
    const image = ctx.createImageData(210, 136)
    grid?.forEach((v, i) => {
      const color = isDifference
        ? v < 0
          ? [244, 145, 72]
          : [53, 195, 255]
        : [255, 206, 80]
      image.data.set(
        [...color, max ? 255 * Math.sqrt(Math.abs(v) / max) : 0],
        4 * i
      )
    })
    ctx.putImageData(image, 0, 0)
  }, [grid, max, isDifference])
  return (
    <div className="relative aspect-[105/68] min-w-0 overflow-hidden rounded bg-[#102e32]">
      <canvas className="size-full" width={210} height={136} ref={ref} />
      <svg
        role="img"
        aria-label={label}
        className="absolute inset-0 size-full cursor-crosshair touch-none"
        viewBox="-52.5 -34 105 68"
        fill="none"
        stroke="#fff9"
        strokeWidth=".25"
        onPointerDown={event => {
          event.currentTarget.setPointerCapture(event.pointerId)
          const point = pitchPoint(event)
          setDrag([...point, ...point])
        }}
        onPointerMove={event => {
          if (drag) setDrag([drag[0], drag[1], ...pitchPoint(event)])
        }}
        onPointerCancel={() => setDrag(null)}
        onPointerUp={event => {
          if (!drag) return
          const [x, y] = pitchPoint(event)
          setDrag(null)
          if (Math.hypot(x - drag[0], y - drag[1]) < CLICK_M) return onPick(y)
          const drawn = normalizedBox([drag[0], drag[1], x, y])
          if (drawn) onDraw(drawn)
        }}
      >
        <rect x="-52.5" y="-34" width="105" height="68" />
        <path d="M0 -34V34 M-52.5 -20.16H-36V20.16H-52.5 M52.5 -20.16H36V20.16H52.5 M-52.5 -9.16H-47V9.16H-52.5 M52.5 -9.16H47V9.16H52.5" />
        <circle r="9.15" />
        {[...boxes, ...(drag ? [{ box: drag, number: undefined }] : [])].map(
          ({ box: [x, y, u, v], number }, i) => (
            <g key={i} stroke="white" strokeWidth=".55">
              <rect
                fill="#ffffff20"
                x={Math.min(x, u)}
                y={-Math.max(y, v)}
                width={Math.abs(x - u)}
                height={Math.abs(y - v)}
              />
              {number && (
                <text
                  stroke="none"
                  fill="white"
                  fontSize="3"
                  x={Math.min(x, u) + 1}
                  y={3.2 - Math.max(y, v)}
                >
                  {number}
                </text>
              )}
            </g>
          )
        )}
      </svg>
    </div>
  )
}

const input = 'h-7 w-13 rounded border border-border bg-background px-1'
const small = 'h-7 rounded-md border border-border px-2 hover:bg-muted'

/** The drawn areas and the time in numbers. */
function ExactRange({
  boxes,
  crop,
  isMapped,
  onBoxes,
  onCrop,
}: {
  boxes: Box[]
  crop: [number, number] | null
  isMapped: boolean
  onBoxes: (boxes: Box[]) => void
  onCrop: (crop: [number, number] | null) => void
}) {
  const { t } = useTranslation()
  return (
    <Choices
      isWide
      label={t('analysis.player.exact')}
      text={
        crop ? `${t('analysis.player.frames')} ${crop.join('–')}` : undefined
      }
    >
      <div className="space-y-1">
        <p className="text-muted-foreground">{t('analysis.player.area')}</p>
        {/* One line for each area, and an empty one for the next. */}
        {[...boxes, null].map((box, i) => (
          <form
            key={`${i} ${box}`}
            className="flex items-center gap-1"
            onSubmit={event => {
              event.preventDefault()
              const data = new FormData(event.currentTarget)
              const next = normalizedBox(
                ['x1', 'y1', 'x2', 'y2'].map(key =>
                  Number(data.get(key))
                ) as Box
              )
              if (next)
                onBoxes([...boxes.slice(0, i), next, ...boxes.slice(i + 1)])
            }}
          >
            {/* As on the pitch. */}
            {boxes.length > 1 && (
              <span className="w-3 tabular-nums">{box && i + 1}</span>
            )}
            {['x1', 'y1', 'x2', 'y2'].map((key, k) => (
              <input
                key={key}
                required
                className={input}
                type="number"
                step="any"
                min={k % 2 ? -34 : -52.5}
                max={k % 2 ? 34 : 52.5}
                name={key}
                aria-label={boxes.length > 0 ? `${i + 1} ${key}` : key}
                placeholder={key}
                defaultValue={box?.[k]?.toFixed(1)}
              />
            ))}
            <button className={small}>{t('analysis.explorer.apply')}</button>
            {box && (
              <button
                type="button"
                className={small}
                onClick={() => onBoxes(boxes.filter((_, k) => k !== i))}
              >
                {t('analysis.player.clear')}
              </button>
            )}
          </form>
        ))}
      </div>
      <form
        key={JSON.stringify(crop)}
        className="space-y-1"
        onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const [from, to] = [Number(data.get('from')), Number(data.get('to'))]
          if (to > from) onCrop([from, to])
        }}
      >
        <p className="text-muted-foreground">{t('analysis.player.frames')}</p>
        <div className="flex flex-wrap items-center gap-1">
          {(['from', 'to'] as const).map((key, i) => (
            <input
              key={key}
              required
              type="number"
              min={0}
              name={key}
              aria-label={`${t('analysis.player.frames')} ${i + 1}`}
              className={cn(input, 'w-20')}
              defaultValue={crop?.[i]}
            />
          ))}
          <button
            disabled={!isMapped}
            title={isMapped ? undefined : t('analysis.explorer.noClock')}
            className={cn(small, 'disabled:opacity-50')}
          >
            {t('analysis.explorer.apply')}
          </button>
          {crop && (
            <button
              type="button"
              className={small}
              onClick={() => onCrop(null)}
            >
              {t('analysis.player.clear')}
            </button>
          )}
        </div>
      </form>
    </Choices>
  )
}

const seconds = (value: number) => String(Number(value.toFixed(1)))

/** How long one player spends in some areas, and the stays behind the share. */
export function SpatialMaps({
  playerId,
  side,
  scope,
  areas,
  onAreas,
  bandwidth,
  smoothing,
  onJump,
}: {
  playerId: string
  side: TeamSide | null
  scope: PlayerScopeState
  /** Until the user chooses, the channel where the player is most. */
  areas: Areas | null
  onAreas: (areas: Areas) => void
  bandwidth: number
  smoothing: ReactNode
  onJump: () => void
}) {
  const { t, i18n } = useTranslation()
  const [mode, setMode] = useState<'both' | 'difference'>('both')
  const [reviewing, setReviewing] = useState<{ key: string; i: number }>()
  const [fullest, setFullest] = useState<number>()
  const boxes = areas?.boxes ?? []
  // Channels need a direction of attack.
  const channels = !side
    ? []
    : (areas?.channels ?? (fullest === undefined ? [] : [fullest]))
  const toggle = (channel: number) =>
    onAreas({
      boxes,
      channels: channels.includes(channel)
        ? channels.filter(of => of !== channel)
        : [...channels, channel],
    })
  const chosen: {
    name: string
    title?: string
    region: Region
    box: Box
    number?: number
    remove: () => void
  }[] = [
    ...CHANNELS.filter(({ channel }) => channels.includes(channel)).map(
      ({ channel, zone, from, to }) => ({
        name: t(`analysis.explorer.zone.${zone}`),
        region: { channel },
        box: [-52.5, to, 52.5, from] as Box,
        remove: () => toggle(channel),
      })
    ),
    ...boxes.map((box, i) => {
      const number = boxes.length > 1 ? i + 1 : undefined
      return {
        name: [t('analysis.explorer.drawn'), number].filter(Boolean).join(' '),
        title: boxText(box),
        region: { rectangle: box },
        box,
        number,
        remove: () =>
          onAreas({ channels, boxes: boxes.filter((_, k) => k !== i) }),
      }
    }),
  ]
  const {
    key,
    data,
    grids: cells,
    error,
    sides,
    clock,
  } = usePlayerAnalysis(
    scope,
    playerId,
    side,
    chosen.length > 0
      ? chosen.map(({ region }) => region)
      : [{ rectangle: WHOLE }]
  )
  // Compared times share the areas, so those of A decide.
  const known = !areas && side ? cells.map(fullestChannel) : []
  const next = known.find(channel => channel !== undefined)
  if (next !== undefined && next !== fullest) setFullest(next)
  const { pin } = scope.comparison
  const toolbar = (
    <div className="ms-auto flex flex-wrap items-center gap-2">
      <ExactRange
        boxes={boxes}
        crop={scope.live.crop}
        isMapped={!!clock.toVideo}
        onBoxes={next => onAreas({ channels, boxes: next })}
        onCrop={scope.setCrop}
      />
      <CompareButton comparison={scope.comparison} live={scope.live} />
    </div>
  )
  const wide = (content: ReactNode) => (
    <>
      {toolbar}
      <div className="min-w-0 basis-full">{content}</div>
    </>
  )
  if (error) return wide(<p role="alert">{error}</p>)
  if (data?.needsConfirmation)
    return wide(
      <button
        type="button"
        className={cn(small, 'h-auto py-1 text-start')}
        onClick={() => scope.setConfirmCsv(true)}
      >
        {t('analysis.player.csvPitch')}
      </button>
    )

  const rows = data?.rows ?? []
  const grids = cells.map(grid => spatialDensity(grid, bandwidth))
  const [a, b] = grids
  const most = (grid: Float64Array | null | undefined) =>
    grid?.reduce((max, value) => Math.max(max, Math.abs(value)), 0) ?? 0
  const max = Math.max(...grids.map(most))
  const difference = pin && a && b ? b.map((v, i) => v - (a[i] ?? 0)) : null
  const detail = reviewing?.key === key ? reviewing : undefined
  const reviewed = detail && rows[detail.i]

  const names = chosen.map(({ name }) => name).join(' + ')
  const removal = ({ name, remove }: (typeof chosen)[number]) => (
    <button
      type="button"
      className="rounded px-1 text-muted-foreground hover:bg-muted hover:text-foreground"
      aria-label={`${t('analysis.player.clear')}: ${name}`}
      onClick={remove}
    >
      ×
    </button>
  )
  /** A row's share of the player's time, of one area or of them together. */
  const portion = (row: PlayerScope, i?: number) =>
    (100 *
      (i === undefined ? row.regionSeconds : (row.eachRegionSeconds[i] ?? 0))) /
    row.seconds
  /** The share, which opens the stays, and what it is a share of. */
  const share = (i: number, isLarge: boolean) => {
    const row = rows[i]
    if (!row) return null
    if (!grids[i])
      return (
        <span className="text-muted-foreground">
          {sides[i]?.isOther
            ? t('analysis.scope.notInTeam')
            : t('analysis.scope.empty')}
        </span>
      )
    return (
      <>
        <button
          type="button"
          disabled={!row.clips.length}
          aria-pressed={detail?.i === i}
          className={cn(
            'rounded tabular-nums underline-offset-4 enabled:underline enabled:hover:bg-muted aria-pressed:bg-primary/20',
            isLarge ? 'text-3xl font-semibold' : 'px-1 font-semibold'
          )}
          onClick={() => setReviewing({ key, i })}
        >
          {portion(row).toFixed(1)}%
        </button>{' '}
        <bdi className="tabular-nums">
          ({seconds(row.regionSeconds)} / {seconds(row.seconds)} s)
        </bdi>
        {row.outsideSeconds > 0 && (
          <span className="block text-muted-foreground">
            {t('analysis.player.outside', {
              seconds: seconds(row.outsideSeconds),
            })}
          </span>
        )}
      </>
    )
  }
  const overlap = rows.some(
    row =>
      row.eachRegionSeconds.reduce((sum, own) => sum + own, 0) >
      row.regionSeconds + 0.05
  ) && (
    <p className="text-muted-foreground">{t('analysis.player.overlapAreas')}</p>
  )
  const review = reviewed && (
    <StatsReview
      key={JSON.stringify(detail)}
      isWide={!!pin}
      moments={clipMoments(
        [...reviewed.clips].sort((x, y) => x.startMs - y.startMs),
        clock.toVideo
      )}
      onJump={onJump}
    />
  )
  const pitch = (grid: Float64Array | null, label: string, isDiff = false) => (
    <Pitch
      label={label}
      grid={grid}
      max={isDiff ? most(grid) : max}
      boxes={chosen}
      onDraw={box => onAreas({ channels, boxes: [...boxes, box] })}
      onPick={y => {
        const at = CHANNELS.find(({ to }) => y >= to)
        if (side && at) toggle(at.channel)
      }}
      isDifference={isDiff}
    />
  )
  const map = (content: ReactNode, heading?: ReactNode) => (
    // The pitch and the attack keep their direction in every language.
    <div
      dir="ltr"
      className={cn(
        'grid min-w-0 gap-1',
        side ? 'grid-cols-[auto_minmax(0,1fr)]' : 'grid-cols-1'
      )}
    >
      {heading && <div className={cn(side && 'col-start-2')}>{heading}</div>}
      {side && (
        // Level with the channels on the pitch.
        <div
          role="group"
          aria-label={t('analysis.explorer.channels')}
          className="grid gap-px"
          style={{
            gridTemplateRows: CHANNELS.map(
              ({ from, to }) => `${from - to}fr`
            ).join(' '),
          }}
        >
          {CHANNELS.map(({ channel, zone }) => (
            <button
              key={channel}
              type="button"
              aria-pressed={channels.includes(channel)}
              className="min-h-0 rounded-s border border-border px-2 text-end hover:bg-muted aria-pressed:border-primary/40 aria-pressed:bg-primary/15"
              onClick={() => toggle(channel)}
            >
              {t(`analysis.explorer.zone.${zone}`)}
            </button>
          ))}
        </div>
      )}
      {content}
      {side && (
        <p className="col-start-2 text-center text-[11px] text-muted-foreground">
          {t('analysis.explorer.attack')} →
        </p>
      )}
    </div>
  )

  if (!pin)
    return (
      <>
        {toolbar}
        <div className="grid min-w-0 basis-full grid-cols-[minmax(0,1fr)_minmax(13rem,25%)] gap-4">
          <div className="min-w-0">
            {map(pitch(a ?? null, names || t('analysis.player.pitch')))}
          </div>
          <div
            className={cn(
              'flex min-w-0 flex-col gap-3',
              // The smoothing ends with the pitch, above its caption.
              side && 'pb-5'
            )}
          >
            <div>
              <p className="font-medium">
                {/* Which channel it is, is known with the first answer. */}
                {names || (data && t('analysis.player.pitch'))}{' '}
                {chosen.length === 1 && chosen.map(removal)}
              </p>
              {data ? (
                share(0, true)
              ) : (
                <span className="text-muted-foreground">
                  {t('analysis.metrics.loading')}
                </span>
              )}
            </div>
            {chosen.length > 1 && (
              <ul className="grid grid-cols-[1fr_auto_auto] items-center gap-x-2">
                {chosen.map((of, i) => (
                  <li key={of.name} className="contents">
                    <span title={of.title}>{of.name}</span>{' '}
                    <span className="text-end tabular-nums">
                      {rows[0] &&
                        grids[0] &&
                        `${portion(rows[0], i).toFixed(1)}%`}
                    </span>
                    {removal(of)}
                  </li>
                ))}
              </ul>
            )}
            {overlap}
            {review}
            <div className="mt-auto">{smoothing}</div>
          </div>
        </div>
      </>
    )

  const [first, second] = rows
  const change = (i?: number) =>
    difference &&
    first &&
    second && (
      <>
        <bdi>{signed(portion(second, i) - portion(first, i), 1)}</bdi>{' '}
        {t('analysis.explorer.points')}
      </>
    )
  return (
    <>
      {toolbar}
      <div className="min-w-0 basis-full space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
          <table className="tabular-nums [&_td]:py-0.5 [&_td]:pe-6 [&_td]:align-top [&_th]:pe-6 [&_th]:text-start [&_th]:align-top">
            <thead>
              <tr>
                <td />
                {['A', 'B', `B ${MINUS} A`].map(of => (
                  <th key={of} scope="col" className="font-semibold">
                    <bdi>{of}</bdi>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row" className="font-medium">
                  {names || t('analysis.player.pitch')}{' '}
                  {chosen.length === 1 && chosen.map(removal)}
                </th>
                <td>{share(0, false)}</td>
                <td>{share(1, false)}</td>
                <td>{change()}</td>
              </tr>
              {chosen.length > 1 &&
                chosen.map((of, i) => (
                  <tr key={of.name}>
                    <th scope="row" className="font-normal" title={of.title}>
                      {of.name} {removal(of)}
                    </th>
                    {[0, 1].map(k => (
                      <td key={k} className="ps-1">
                        {rows[k] &&
                          grids[k] &&
                          `${portion(rows[k], i).toFixed(1)}%`}
                      </td>
                    ))}
                    <td>{change(i)}</td>
                  </tr>
                ))}
            </tbody>
          </table>
          <Segments
            name="area-mode"
            label={t('analysis.explorer.map')}
            value={mode}
            onChange={setMode}
            options={[
              { value: 'both', label: t('analysis.compare.both') },
              {
                value: 'difference',
                label: t('analysis.compare.difference'),
                unavailable: difference ? undefined : t('analysis.scope.empty'),
              },
            ]}
          />
        </div>
        {overlap}
        {mode === 'difference' && difference ? (
          <div className="mx-auto max-w-[calc((100dvh-20rem)*1.7)] space-y-2">
            {map(pitch(difference, `B ${MINUS} A`, true))}
            <p dir="ltr" className="flex justify-center gap-4">
              {(
                [
                  ['A', '#F49148'],
                  ['B', '#35C3FF'],
                ] as const
              ).map(([of, color]) => (
                <span key={of} className="inline-flex items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-2.5 rounded-sm"
                    style={{ background: color }}
                  />
                  {t('analysis.compare.more', { side: of })}
                </span>
              ))}
            </p>
          </div>
        ) : (
          map(
            <div dir={i18n.dir()} className="grid min-w-0 grid-cols-2 gap-4">
              {pitch(a ?? null, 'A')}
              {pitch(b ?? null, 'B')}
            </div>,
            <div
              dir={i18n.dir()}
              className="grid grid-cols-2 gap-4 font-semibold"
            >
              <span>A</span>
              <span>B</span>
            </div>
          )
        )}
        <div className="flex justify-end">{smoothing}</div>
        {review}
      </div>
    </>
  )
}
