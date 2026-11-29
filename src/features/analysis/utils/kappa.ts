import { TAG_SEPARATOR } from '@/lib/tag-separator'

/** Empty when the file does not say. */
export type BallStatus = 'alive' | 'dead' | ''

export interface AnnotationRow {
  Frame: number
  Timestamp: number
  Annotation_Category: string
  Annotation_Subcategory: string
  Annotation_Label: string
  Ball_Status: BallStatus
}

/** How the ball status decided which unannotated frames count. */
export interface BallStatusUse {
  /** Dead-ball frames left out because no rater annotated them. */
  excludedFrames: number
  /** No file has a ball status, so no frame could be left out. */
  ballStatusMissing: boolean
  /** Frames that one file calls alive and another dead. They count. */
  ballStatusConflicts: number
}

export interface ReliabilityResult extends BallStatusUse {
  kappa: number
  agreement: number // Observed Agreement (Po)
  expected: number // Expected Agreement (Pe)
  totalFrames: number // Frames compared (see `comparedFrames`)
  conflicts: number
  matrix: Record<string, Record<string, number>> // Confusion Matrix [RaterA][RaterB] -> count
  labels: string[]
}

export class AnnotationCsvError extends Error {
  constructor(public readonly code: 'unclosedQuote' | 'missingColumns') {
    super(code)
  }
}

/** Parse records before fields: quoted newlines belong to the field. */
function parseCsvRecords(text: string): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') {
        field += '"'
        i++
      } else {
        quoted = !quoted
      }
    } else if (!quoted && ch === ',') {
      record.push(field)
      field = ''
    } else if (!quoted && (ch === '\n' || ch === '\r')) {
      record.push(field)
      if (record.some(value => value.trim())) records.push(record)
      record = []
      field = ''
      if (ch === '\r' && text[i + 1] === '\n') i++
    } else {
      field += ch
    }
  }
  if (quoted) throw new AnnotationCsvError('unclosedQuote')
  record.push(field)
  if (record.some(value => value.trim())) records.push(record)
  return records
}

export function parseCsvLine(line: string): string[] {
  return parseCsvRecords(line)[0] ?? ['']
}

/** Which frame clock an exported CSV's `Frame` column counts. */
export type ExportClock = 'tracking' | 'video'

/**
 * Fused Data rows are tracking frames — it alone carries `Timestamp_Absolute`;
 * Annotations-Only rows are video frames. Agreement aligns files on `Frame`,
 * so files on different clocks share (almost) no frames and κ collapses
 * without any error. Reads the header line only.
 */
export function exportClockOf(csvContent: string): ExportClock {
  const end = csvContent.search(/[\r\n]/)
  const header = parseCsvLine(end < 0 ? csvContent : csvContent.slice(0, end))
  return header.some(column => column.trim() === 'Timestamp_Absolute')
    ? 'tracking'
    : 'video'
}

/** Index of the first file on a different clock from the first file, or -1. */
export function firstMixedExport(csvContents: string[]): number {
  const [first, ...rest] = csvContents.map(exportClockOf)
  const index = rest.findIndex(clock => clock !== first)
  return index < 0 ? -1 : index + 1
}

/**
 * Reads a record's ball status. Annotations Only has already worked it out per
 * video frame. Fused Data has the provider's own value, which can be alive at
 * half-time, so there period 0 is dead too, as `BallStatusTimeline`
 * (`export.rs`) has it. A source that numbers no period has only period 0.
 */
function ballStatusReader(
  header: string[],
  records: string[][]
): (cols: string[]) => BallStatus {
  const statusIdx = header.findIndex(h => h.trim() === 'ball_status')
  const periodIdx = header.findIndex(h => h.trim() === 'period_id')
  const statusOf = (cols: string[]): BallStatus => {
    const status = cols[statusIdx]?.trim().toLowerCase()
    return status === 'alive' || status === 'dead' ? status : ''
  }
  const periodOf = (cols: string[]) => Number.parseInt(cols[periodIdx] ?? '')

  if (!records.some(cols => statusOf(cols))) return () => ''
  const hasPeriods = records.some(cols => periodOf(cols) > 0)
  return cols => (hasPeriods && periodOf(cols) <= 0 ? 'dead' : statusOf(cols))
}

export function parseAnnotationCSV(csvContent: string): AnnotationRow[] {
  const [header, ...records] = parseCsvRecords(csvContent)
  if (!header) return []
  const frameIdx = header.findIndex(h => h.trim() === 'Frame')
  const catIdx = header.findIndex(h => h.trim() === 'Annotation_Category')
  const subIdx = header.findIndex(h => h.trim() === 'Annotation_Subcategory')
  const lblIdx = header.findIndex(h => h.trim() === 'Annotation_Label')
  const timeIdx = header.findIndex(h => h.trim() === 'Timestamp')
  if (frameIdx === -1 || lblIdx === -1) {
    throw new AnnotationCsvError('missingColumns')
  }
  const ballStatus = ballStatusReader(header, records)
  return records
    .map(cols => ({
      Frame: Number.parseInt(cols[frameIdx] ?? ''),
      Timestamp: timeIdx >= 0 ? Number.parseFloat(cols[timeIdx] ?? '0') : 0,
      Annotation_Category: catIdx >= 0 ? (cols[catIdx] ?? '') : '',
      Annotation_Subcategory: subIdx >= 0 ? (cols[subIdx] ?? '') : '',
      Annotation_Label: cols[lblIdx] ?? '',
      Ball_Status: ballStatus(cols),
    }))
    .filter(row => Number.isFinite(row.Frame))
}

/** The export represents simultaneous labels as a semicolon-separated set. */
export function annotationCategory(value: string): string {
  return JSON.stringify(
    [
      ...new Set(
        value
          .split(TAG_SEPARATOR)
          .map(s => s.trim())
          .filter(Boolean)
      ),
    ].sort()
  )
}

/** `annotationCategory` of a frame with no annotation. */
export const NO_ANNOTATION = annotationCategory('')

export interface ComparedFrames extends BallStatusUse {
  /** Each compared frame's categories, one per file. */
  categories: string[][]
}

/**
 * The frames every chance-corrected measure compares: Cohen's κ, its bootstrap
 * CI, Fleiss' κ and the present/absent indices.
 *
 * A frame with no annotation, or absent from a file, is `NO_ANNOTATION`: the
 * background. When every rater left a frame blank, it counts as agreement
 * unless the ball is dead. Dead ball is never annotated, so leaving it blank
 * is not a judgement. A frame anyone annotated counts whatever the ball status.
 *
 * The status describes the match, not the rater, so any file can supply it. A
 * frame is dead when some file says so and none says alive; an unknown status
 * never removes a frame. With nothing annotated there is nothing to compare.
 */
export function comparedFrames(
  files: AnnotationRow[][],
  column: keyof AnnotationRow
): ComparedFrames {
  const frames = new Set<number>()
  const dead = new Set<number>()
  const alive = new Set<number>()
  const values = files.map(rows => {
    // A repeated frame keeps its last row.
    const byFrame = new Map(rows.map(row => [row.Frame, row]))
    const categories = new Map<number, string>()
    for (const [frame, row] of byFrame) {
      frames.add(frame)
      if (row.Ball_Status === 'dead') dead.add(frame)
      if (row.Ball_Status === 'alive') alive.add(frame)
      categories.set(frame, annotationCategory(String(row[column] ?? '')))
    }
    return categories
  })

  const categories: string[][] = []
  let annotated = false
  let excludedFrames = 0
  for (const frame of frames) {
    const row = values.map(byFrame => byFrame.get(frame) ?? NO_ANNOTATION)
    if (row.some(category => category !== NO_ANNOTATION)) annotated = true
    else if (dead.has(frame) && !alive.has(frame)) {
      excludedFrames++
      continue
    }
    categories.push(row)
  }

  return {
    categories: annotated ? categories : [],
    excludedFrames,
    ballStatusMissing: dead.size === 0 && alive.size === 0,
    ballStatusConflicts: [...dead].filter(frame => alive.has(frame)).length,
  }
}

/**
 * Cohen's kappa between two sets of annotations, frame by frame, over
 * `comparedFrames`.
 */
export function calculateKappa(
  fileA: string,
  fileB: string,
  targetColumn: keyof AnnotationRow = 'Annotation_Label',
  targetCategory?: string
): ReliabilityResult {
  // Filter by category if requested
  const filterFn = (r: AnnotationRow) =>
    !targetCategory || r.Annotation_Category === targetCategory
  const { categories, ...ballStatusUse } = comparedFrames(
    [fileA, fileB].map(file => parseAnnotationCSV(file).filter(filterFn)),
    targetColumn
  )
  const N = categories.length

  if (N === 0) {
    return {
      kappa: 0,
      agreement: 0,
      expected: 0,
      totalFrames: 0,
      conflicts: 0,
      matrix: {},
      labels: [],
      ...ballStatusUse,
    }
  }

  // Collect all unique labels from the target column
  const allLabels = new Set<string>([NO_ANNOTATION, ...categories.flat()])

  // Keep display labels readable while preserving a distinct empty background,
  // even when the user has a literal annotation named "No Annotation".
  const names = new Map<string, string>()
  const used = new Set<string>()
  for (const key of [
    NO_ANNOTATION,
    ...[...allLabels].filter(key => key !== NO_ANNOTATION).sort(),
  ]) {
    const parts = JSON.parse(key) as string[]
    let name = parts.length ? parts.join('; ') : 'No Annotation'
    while (used.has(name)) name = JSON.stringify(name)
    used.add(name)
    names.set(key, name)
  }
  const labels = [...names.values()].sort()

  // fromEntries creates own properties even for a literal "__proto__" label.
  const matrix: Record<string, Record<string, number>> = Object.fromEntries(
    labels.map(row => [
      row,
      Object.fromEntries(labels.map(column => [column, 0])),
    ])
  )

  for (const [
    categoryA = NO_ANNOTATION,
    categoryB = NO_ANNOTATION,
  ] of categories) {
    const labelA = names.get(categoryA) ?? 'No Annotation'
    const labelB = names.get(categoryB) ?? 'No Annotation'

    if (!matrix[labelA]) matrix[labelA] = {}
    if (!matrix[labelA][labelB]) matrix[labelA][labelB] = 0

    matrix[labelA][labelB]++
  }

  let sumPo = 0
  labels.forEach(l => {
    sumPo += matrix[l]?.[l] ?? 0
  })
  const Po = sumPo / N

  let sumPe = 0
  labels.forEach(l => {
    let rowTotal = 0
    let colTotal = 0
    labels.forEach(k => {
      rowTotal += matrix[l]?.[k] ?? 0
      colTotal += matrix[k]?.[l] ?? 0
    })
    sumPe += rowTotal * colTotal
  })
  const Pe = sumPe / (N * N)

  // Degenerate case: when both raters concentrate on a single label, Pe → 1 and
  // the (1 - Pe) denominator collapses to 0, producing NaN. Pe = 1 mathematically
  // forces Po = 1 (perfect agreement), so report kappa = 1 there; otherwise 0.
  const kappa = 1 - Pe < 1e-9 ? (Po > 1 - 1e-9 ? 1 : 0) : (Po - Pe) / (1 - Pe)

  return {
    kappa,
    agreement: Po,
    expected: Pe,
    totalFrames: N,
    conflicts: N - sumPo,
    matrix,
    labels,
    ...ballStatusUse,
  }
}
