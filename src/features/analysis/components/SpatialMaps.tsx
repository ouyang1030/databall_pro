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

/** What is asked about: a channel, unless an area is drawn. */
export interface Area {
  channel: number
  rectangle: Box | null
}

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
  box,
  onDraw,
  isDifference = false,
}: {
  label: string
  grid: Float64Array | null
  max: number
  box: Box
  onDraw: (box: Box) => void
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
  const [x, y, u, v] = drag ?? box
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
          const drawn =
            drag && normalizedBox([drag[0], drag[1], ...pitchPoint(event)])
          setDrag(null)
          if (drawn) onDraw(drawn)
        }}
      >
        <rect x="-52.5" y="-34" width="105" height="68" />
        <path d="M0 -34V34 M-52.5 -20.16H-36V20.16H-52.5 M52.5 -20.16H36V20.16H52.5 M-52.5 -9.16H-47V9.16H-52.5 M52.5 -9.16H47V9.16H52.5" />
        <circle r="9.15" />
        <rect
          stroke="white"
          fill="#ffffff15"
          strokeWidth=".55"
          x={Math.min(x, u)}
          y={-Math.max(y, v)}
          width={Math.abs(x - u)}
          height={Math.abs(y - v)}
        />
      </svg>
    </div>
  )
}

const input = 'h-7 w-13 rounded border border-border bg-background px-1'
const small = 'h-7 rounded-md border border-border px-2 hover:bg-muted'

/** The area and the time in numbers. */
function ExactRange({
  rectangle,
  crop,
  isMapped,
  onRectangle,
  onCrop,
}: {
  rectangle: Box | null
  crop: [number, number] | null
  isMapped: boolean
  onRectangle: (box: Box | null) => void
  onCrop: (crop: [number, number] | null) => void
}) {
  const { t } = useTranslation()
  const text = [
    rectangle && boxText(rectangle),
    crop && `${t('analysis.player.frames')} ${crop.join('–')}`,
  ]
    .filter(Boolean)
    .join('; ')
  return (
    <Choices label={t('analysis.player.exact')} text={text || undefined}>
      <form
        key={JSON.stringify(rectangle)}
        className="space-y-1"
        onSubmit={event => {
          event.preventDefault()
          const data = new FormData(event.currentTarget)
          const box = normalizedBox(
            ['x1', 'y1', 'x2', 'y2'].map(key => Number(data.get(key))) as Box
          )
          if (box) onRectangle(box)
        }}
      >
        <p className="text-muted-foreground">{t('analysis.player.area')}</p>
        <div className="flex flex-wrap items-center gap-1">
          {['x1', 'y1', 'x2', 'y2'].map((key, i) => (
            <input
              key={key}
              required
              className={input}
              type="number"
              step="any"
              min={i % 2 ? -34 : -52.5}
              max={i % 2 ? 34 : 52.5}
              name={key}
              aria-label={key}
              placeholder={key}
              defaultValue={rectangle?.[i]?.toFixed(1)}
            />
          ))}
          <button className={small}>{t('analysis.explorer.apply')}</button>
          {rectangle && (
            <button
              type="button"
              className={small}
              onClick={() => onRectangle(null)}
            >
              {t('analysis.player.clear')}
            </button>
          )}
        </div>
      </form>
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

const percent = (row: PlayerScope) => (100 * row.regionSeconds) / row.seconds
const seconds = (value: number) => String(Number(value.toFixed(1)))

/** How long one player spends in an area, and the stays behind the share. */
export function SpatialMaps({
  playerId,
  side,
  scope,
  area,
  onArea,
  bandwidth,
  smoothing,
  onJump,
}: {
  playerId: string
  side: TeamSide | null
  scope: PlayerScopeState
  area: Area
  onArea: (area: Area) => void
  bandwidth: number
  smoothing: ReactNode
  onJump: () => void
}) {
  const { t, i18n } = useTranslation()
  const [mode, setMode] = useState<'both' | 'difference'>('both')
  const [chosen, setChosen] = useState<{ key: string; i: number }>()
  // Channels need a direction of attack.
  const channel = side
    ? CHANNELS.find(of => of.channel === area.channel)
    : undefined
  const { rectangle } = area
  const region: Region =
    rectangle || !channel
      ? { rectangle: rectangle ?? WHOLE }
      : { channel: channel.channel }
  const box: Box =
    rectangle ?? (channel ? [-52.5, channel.from, 52.5, channel.to] : WHOLE)
  const { key, data, error, sides, clock } = usePlayerAnalysis(
    scope,
    playerId,
    side,
    region
  )
  const { pin } = scope.comparison
  const draw = (next: Box | null) => onArea({ ...area, rectangle: next })
  const toolbar = (
    <div className="ms-auto flex flex-wrap items-center gap-2">
      <ExactRange
        rectangle={rectangle}
        crop={scope.live.crop}
        isMapped={!!clock.toVideo}
        onRectangle={draw}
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
  if (!data)
    return wide(
      <p className="py-12 text-center text-sm text-muted-foreground">
        {t('analysis.metrics.loading')}
      </p>
    )
  if (data.needsConfirmation)
    return wide(
      <button
        type="button"
        className={cn(small, 'h-auto py-1 text-start')}
        onClick={() => scope.setConfirmCsv(true)}
      >
        {t('analysis.player.csvPitch')}
      </button>
    )

  const rows = data.rows
  const grids = rows.map(row => spatialDensity(row.grid, bandwidth))
  const [a, b] = grids
  const most = (grid: Float64Array | null | undefined) =>
    grid?.reduce((max, value) => Math.max(max, Math.abs(value)), 0) ?? 0
  const max = Math.max(...grids.map(most))
  const difference = pin && a && b ? b.map((v, i) => v - (a[i] ?? 0)) : null
  const detail = chosen?.key === key ? chosen : undefined
  const reviewed = detail && rows[detail.i]
  const name = rectangle
    ? t('analysis.explorer.drawn')
    : channel
      ? t(`analysis.explorer.zone.${channel.zone}`)
      : t('analysis.player.pitch')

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
          onClick={() => setChosen({ key, i })}
        >
          {percent(row).toFixed(1)}%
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
      box={box}
      onDraw={draw}
      isDifference={isDiff}
    />
  )
  /** The channels' buttons, level with them on the pitch. */
  const channels = side && (
    <div
      role="group"
      aria-label={t('analysis.explorer.channels')}
      className="grid gap-px"
      style={{
        gridTemplateRows: CHANNELS.map(({ from, to }) => `${from - to}fr`).join(
          ' '
        ),
      }}
    >
      {CHANNELS.map(of => (
        <button
          key={of.channel}
          type="button"
          aria-pressed={!rectangle && of === channel}
          className="min-h-0 rounded-s border border-border px-2 text-end hover:bg-muted aria-pressed:border-primary/40 aria-pressed:bg-primary/15"
          onClick={() => onArea({ channel: of.channel, rectangle: null })}
        >
          {t(`analysis.explorer.zone.${of.zone}`)}
        </button>
      ))}
    </div>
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
      {channels}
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
        <div className="grid min-w-0 basis-full grid-cols-[minmax(0,1.9fr)_minmax(0,1fr)] items-start gap-4">
          <div className="min-w-0 space-y-2">
            {map(pitch(a ?? null, name))}
            <div className="flex justify-end">{smoothing}</div>
          </div>
          <div className="min-w-0 space-y-3">
            <div>
              <p className="font-medium">{name}</p>
              {share(0, true)}
            </div>
            {review}
          </div>
        </div>
      </>
    )

  const [first, second] = rows
  return (
    <>
      {toolbar}
      <div className="min-w-0 basis-full space-y-3">
        <div className="flex flex-wrap items-start gap-x-6 gap-y-2">
          <p className="font-medium">{name}</p>
          {['A', 'B'].map((of, i) => (
            <div key={of}>
              <span className="font-semibold">{of}</span> {share(i, false)}
            </div>
          ))}
          {difference && first && second && (
            <p>
              <bdi className="font-semibold">B {MINUS} A</bdi>{' '}
              <bdi className="tabular-nums">
                {signed(percent(second) - percent(first), 1)}
              </bdi>{' '}
              {t('analysis.explorer.points')}
            </p>
          )}
          <div className="ms-auto">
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
                  unavailable: difference
                    ? undefined
                    : t('analysis.scope.empty'),
                },
              ]}
            />
          </div>
        </div>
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
