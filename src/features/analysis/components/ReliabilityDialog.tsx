import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { AdaptiveDialogContent } from '@/shared/components/AdaptiveDialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  AnnotationCsvError,
  firstMixedExport,
  type ReliabilityResult,
  type AnnotationRow,
  type BallStatusUse,
} from '../utils/kappa'
import type {
  TemporalIoUResult,
  BinaryIndices,
  FleissResult,
  KappaCI,
} from '../utils/reliability'
import { runReliabilityCalculation } from '../utils/reliabilityWorkerClient'
import {
  CheckCircle2,
  AlertCircle,
  FileSpreadsheet,
  Users,
  X,
  ChevronDown,
  ChevronRight,
  Copy,
  Loader2,
} from 'lucide-react'
import { writeText } from '@tauri-apps/plugin-clipboard-manager'
import { toast } from 'sonner'
import { logger } from '@/lib/logger'

interface ReliabilityDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

interface RaterFileInputProps {
  id: string
  label: string
  placeholder: string
  file: File | null
  iconClass: string
  removeLabel: string
  onSelect: (file: File | null) => void
  onClear: () => void
}

/** A CSV drop card with a hover ✕ to clear a mistakenly-uploaded file. */
function RaterFileInput({
  id,
  label,
  placeholder,
  file,
  iconClass,
  removeLabel,
  onSelect,
  onClear,
}: RaterFileInputProps) {
  return (
    <div className="min-w-0 space-y-2">
      <Label id={`${id}-label`}>{label}</Label>
      <div className="relative group border-2 border-dashed border-divider-strong rounded-lg p-4 text-center hover:bg-panel-hover/50 transition">
        <Input
          // Remount on clear so re-selecting the *same* file still fires onChange.
          key={file ? 'has-file' : 'empty'}
          type="file"
          accept=".csv"
          onChange={e => onSelect(e.target.files?.[0] || null)}
          className="hidden"
          id={id}
          aria-labelledby={`${id}-label`}
        />
        {file && (
          <button
            type="button"
            aria-label={removeLabel}
            title={removeLabel}
            onClick={onClear}
            className="absolute top-1 end-1 z-10 rounded p-0.5 text-foreground-subtle opacity-0 group-hover:opacity-100 hover:text-red-400 hover:bg-panel-hover transition"
          >
            <X className="h-4 w-4" />
          </button>
        )}
        <Label
          htmlFor={id}
          className="cursor-pointer flex flex-col items-center gap-2"
        >
          <FileSpreadsheet
            className={`h-8 w-8 ${file ? iconClass : 'text-foreground-subtle'}`}
          />
          <span className="max-w-full text-sm text-muted-foreground [overflow-wrap:anywhere]">
            {file ? file.name : placeholder}
          </span>
        </Label>
      </div>
    </div>
  )
}

export function ReliabilityDialog({
  open,
  onOpenChange,
}: ReliabilityDialogProps) {
  const { t } = useTranslation()
  const [fileA, setFileA] = useState<File | null>(null)
  const [fileB, setFileB] = useState<File | null>(null)
  const [targetColumn, setTargetColumn] =
    useState<keyof AnnotationRow>('Annotation_Label')
  const [result, setResult] = useState<ReliabilityResult | null>(null)
  const [iou, setIou] = useState<TemporalIoUResult | null>(null)
  const [binary, setBinary] = useState<BinaryIndices | null>(null)
  const [ci, setCi] = useState<KappaCI | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pairPending, setPairPending] = useState(false)

  // Fleiss' kappa (3+ raters) — independent multi-file input.
  const [fleissFiles, setFleissFiles] = useState<File[]>([])
  const [fleiss, setFleiss] = useState<FleissResult | null>(null)
  const [fleissError, setFleissError] = useState<string | null>(null)
  const [fleissPending, setFleissPending] = useState(false)
  const [fleissExpanded, setFleissExpanded] = useState(false)

  const pairVersion = useRef(0)
  const fleissVersion = useRef(0)
  const pairAbort = useRef<AbortController | null>(null)
  const fleissAbort = useRef<AbortController | null>(null)

  useEffect(
    () => () => {
      pairVersion.current++
      fleissVersion.current++
      pairAbort.current?.abort()
      fleissAbort.current?.abort()
    },
    []
  )

  const cancelPair = () => {
    pairVersion.current++
    pairAbort.current?.abort()
    pairAbort.current = null
    setPairPending(false)
  }

  const cancelFleiss = () => {
    fleissVersion.current++
    fleissAbort.current?.abort()
    fleissAbort.current = null
    setFleissPending(false)
  }

  const clearFleiss = () => {
    cancelFleiss()
    setFleiss(null)
    setFleissError(null)
  }

  // Clear a rater's file and any results derived from it.
  const clearResults = () => {
    cancelPair()
    setResult(null)
    setIou(null)
    setBinary(null)
    setCi(null)
  }

  const handleCalculate = async () => {
    if (!fileA || !fileB) {
      setError(t('analysis.reliability.selectTwoFiles'))
      return
    }
    setError(null)
    clearResults()
    const version = pairVersion.current
    const controller = new AbortController()
    pairAbort.current = controller
    setPairPending(true)

    try {
      const [textA, textB] = await Promise.all([fileA.text(), fileB.text()])
      if (version !== pairVersion.current) return
      if (firstMixedExport([textA, textB]) >= 0) {
        setError(
          t('analysis.reliability.mixedExports', {
            file: fileB.name,
            reference: fileA.name,
          })
        )
        return
      }

      const response = await runReliabilityCalculation(
        { kind: 'pair', textA, textB, targetColumn },
        controller.signal
      )
      if (version !== pairVersion.current) return
      if (response.kind !== 'pair') throw new Error('Unexpected result type')
      // κ is undefined without a frame to compare, so don't show a number.
      if (response.result.totalFrames === 0) {
        setError(t('analysis.reliability.noAnnotatedFrames'))
        return
      }
      setResult(response.result)
      setIou(response.iou)
      setBinary(response.binary)
      setCi(response.ci)
    } catch (e) {
      if (version === pairVersion.current) {
        if (!(e instanceof AnnotationCsvError))
          logger.error('Reliability agreement calculation failed', { error: e })
        setError(
          e instanceof AnnotationCsvError
            ? t(`analysis.reliability.csvError.${e.code}`)
            : t('analysis.reliability.calculationFailed')
        )
      }
    } finally {
      if (version === pairVersion.current) {
        pairAbort.current = null
        setPairPending(false)
      }
    }
  }

  const handleFleiss = async () => {
    if (fleissFiles.length < 3) {
      setFleissError(t('analysis.reliability.selectThreeFiles'))
      return
    }
    clearFleiss()
    const version = fleissVersion.current
    const controller = new AbortController()
    fleissAbort.current = controller
    setFleissPending(true)
    try {
      const texts = await Promise.all(fleissFiles.map(f => f.text()))
      if (version !== fleissVersion.current) return
      const mixed = firstMixedExport(texts)
      if (mixed >= 0) {
        setFleissError(
          t('analysis.reliability.mixedExports', {
            file: fleissFiles[mixed]?.name ?? '',
            reference: fleissFiles[0]?.name ?? '',
          })
        )
        return
      }
      const response = await runReliabilityCalculation(
        { kind: 'fleiss', texts, targetColumn },
        controller.signal
      )
      if (version !== fleissVersion.current) return
      if (response.kind !== 'fleiss') throw new Error('Unexpected result type')
      if (response.result.subjects === 0) {
        setFleissError(t('analysis.reliability.noAnnotatedFrames'))
        return
      }
      setFleiss(response.result)
    } catch (e) {
      if (version === fleissVersion.current) {
        if (!(e instanceof AnnotationCsvError))
          logger.error('Reliability Fleiss calculation failed', { error: e })
        setFleissError(
          e instanceof AnnotationCsvError
            ? t(`analysis.reliability.csvError.${e.code}`)
            : t('analysis.reliability.calculationFailed')
        )
      }
    } finally {
      if (version === fleissVersion.current) {
        fleissAbort.current = null
        setFleissPending(false)
      }
    }
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      cancelPair()
      cancelFleiss()
    }
    onOpenChange(nextOpen)
  }

  const getInterpretation = (k: number) => {
    if (k < 0) return t('analysis.reliability.poor')
    if (k <= 0.2) return t('analysis.reliability.slight')
    if (k <= 0.4) return t('analysis.reliability.fair')
    if (k <= 0.6) return t('analysis.reliability.moderate')
    if (k <= 0.8) return t('analysis.reliability.substantial')
    return t('analysis.reliability.almostPerfect')
  }

  // How the ball status decided which blank frames the result counts.
  const ballStatusNotes = (use: BallStatusUse) => {
    if (use.ballStatusMissing)
      return [
        { warning: true, text: t('analysis.reliability.ballStatusMissing') },
      ]
    const notes = [
      {
        warning: false,
        text: t('analysis.reliability.deadBallExcluded', {
          frames: use.excludedFrames,
        }),
      },
    ]
    if (use.ballStatusConflicts > 0)
      notes.push({
        warning: true,
        text: t('analysis.reliability.ballStatusConflicts', {
          frames: use.ballStatusConflicts,
        }),
      })
    return notes
  }

  const renderBallStatusNotes = (use: BallStatusUse) =>
    ballStatusNotes(use).map(({ warning, text }) => (
      <p
        key={text}
        className={`text-xs ${warning ? 'text-amber-400' : 'text-foreground-subtle'}`}
      >
        {text}
      </p>
    ))

  // Plain-text summary of every computed metric, for copy-to-clipboard.
  const buildReportText = (): string => {
    const lines: string[] = [
      t('analysis.reliability.title'),
      t(
        `analysis.reliability.${targetColumn === 'Annotation_Category' ? 'annotationCategory' : targetColumn === 'Annotation_Subcategory' ? 'annotationSubcategory' : 'annotationLabel'}`
      ),
    ]
    if (result) {
      lines.push(
        `${t('analysis.reliability.kappa', { value: result.kappa.toFixed(3) })} (${getInterpretation(result.kappa)})`
      )
      if (ci) {
        lines.push(
          `${t('analysis.reliability.confidenceInterval')} (${ci.iterations}): [${ci.lower.toFixed(3)}, ${ci.upper.toFixed(3)}]`
        )
      }
      lines.push(
        `${t('analysis.reliability.observedAgreement')}: ${(result.agreement * 100).toFixed(1)}%`
      )
      lines.push(
        `${t('analysis.reliability.totalFrames')}: ${result.totalFrames}`,
        ...ballStatusNotes(result).map(note => note.text)
      )
    }
    if (binary) {
      lines.push('', t('analysis.reliability.detection'))
      lines.push(
        `PABAK: ${binary.pabak.toFixed(3)}  ${t('analysis.reliability.eventKappa')}: ${binary.kappa.toFixed(3)}  ` +
          `${t('analysis.reliability.prevalenceIndex')}: ${binary.prevalenceIndex.toFixed(3)}  ${t('analysis.reliability.biasIndex')}: ${binary.biasIndex.toFixed(3)}`
      )
    }
    if (iou) {
      lines.push(
        '',
        `${t('analysis.reliability.temporalOverlap')}: ${t('analysis.reliability.overall')} ${(iou.overall * 100).toFixed(1)}%`
      )
      for (const l of iou.perLabel.slice(0, 30)) {
        lines.push(
          `  ${l.label}: ${(l.iou * 100).toFixed(0)}% (${l.intersection}/${l.union})`
        )
      }
    }
    return lines.join('\n')
  }

  const buildFleissText = (): string => {
    if (!fleiss) return ''
    return [
      `${t('analysis.reliability.fleissKappa', { value: fleiss.kappa.toFixed(3) })} (${getInterpretation(fleiss.kappa)})`,
      `${t('analysis.reliability.raters')}: ${fleiss.raters}  ${t('analysis.reliability.subjects')}: ${fleiss.subjects}  ` +
        `${t('analysis.reliability.observedAgreement')}: ${(fleiss.observedAgreement * 100).toFixed(1)}%  ` +
        `${t('analysis.reliability.categories')}: ${fleiss.categories}`,
      ...ballStatusNotes(fleiss).map(note => note.text),
    ].join('\n')
  }

  const copyText = async (text: string) => {
    try {
      await writeText(text)
      toast.success(
        t('analysis.reliability.copied', { defaultValue: 'Results copied' })
      )
    } catch (e) {
      logger.error('Failed to copy reliability results', { error: e })
      toast.error(
        t('analysis.reliability.copyFailed', { defaultValue: 'Copy failed' })
      )
    }
  }

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <AdaptiveDialogContent
        preferredWidth={600}
        header={
          <DialogHeader>
            <DialogTitle>{t('analysis.reliability.title')}</DialogTitle>
            <DialogDescription className="w-full !max-w-none">
              {t('analysis.reliability.description')}
            </DialogDescription>
          </DialogHeader>
        }
      >
        <div className="grid min-w-0 gap-6 py-4">
          {/* Target Column Selection */}
          <div className="space-y-2">
            <Label>{t('analysis.reliability.targetColumn')}</Label>
            <Select
              value={targetColumn}
              onValueChange={v => {
                setTargetColumn(v as keyof AnnotationRow)
                clearResults()
                clearFleiss()
                setError(null)
              }}
            >
              <SelectTrigger>
                <SelectValue
                  placeholder={t('analysis.reliability.selectColumn')}
                />
              </SelectTrigger>
              <SelectContent className="bg-panel border-border text-foreground">
                <SelectItem value="Annotation_Label">
                  {t('analysis.reliability.annotationLabel')}
                </SelectItem>
                <SelectItem value="Annotation_Category">
                  {t('analysis.reliability.annotationCategory')}
                </SelectItem>
                <SelectItem value="Annotation_Subcategory">
                  {t('analysis.reliability.annotationSubcategory')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* File Inputs */}
          <div className="grid grid-cols-2 gap-4">
            <RaterFileInput
              id="file-a"
              label={t('analysis.reliability.raterA')}
              placeholder={t('analysis.reliability.selectFileA')}
              file={fileA}
              iconClass="text-emerald-500"
              removeLabel={t('analysis.reliability.removeFile', {
                defaultValue: 'Remove file',
              })}
              onSelect={f => {
                setFileA(f)
                clearResults()
              }}
              onClear={() => {
                setFileA(null)
                clearResults()
              }}
            />
            <RaterFileInput
              id="file-b"
              label={t('analysis.reliability.raterB')}
              placeholder={t('analysis.reliability.selectFileB')}
              file={fileB}
              iconClass="text-blue-500"
              removeLabel={t('analysis.reliability.removeFile', {
                defaultValue: 'Remove file',
              })}
              onSelect={f => {
                setFileB(f)
                clearResults()
              }}
              onClear={() => {
                setFileB(null)
                clearResults()
              }}
            />
          </div>

          {error && (
            <div className="bg-red-900/20 text-red-400 p-3 rounded-md flex items-center gap-2 text-sm">
              <AlertCircle className="h-4 w-4" />
              {error}
            </div>
          )}

          <Button
            onClick={handleCalculate}
            disabled={!fileA || !fileB || pairPending}
            aria-busy={pairPending}
            className="w-full"
          >
            {pairPending && (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            )}
            {t('analysis.reliability.calculateKappa')}
          </Button>

          {/* Results */}
          {result && (
            <div className="min-w-0 space-y-4 bg-panel/50 p-4 rounded-lg border border-border">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0 flex flex-wrap items-center gap-2 text-xl font-semibold">
                  <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                  {t('analysis.reliability.kappa', {
                    value: result.kappa.toFixed(3),
                  })}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => copyText(buildReportText())}
                  title={t('analysis.reliability.copy', {
                    defaultValue: 'Copy',
                  })}
                  aria-label={t('analysis.reliability.copy', {
                    defaultValue: 'Copy',
                  })}
                  className="h-8 w-8 text-muted-foreground hover:text-foreground"
                >
                  <Copy className="h-4 w-4" />
                </Button>
              </div>

              <div className="text-sm text-muted-foreground">
                {t('analysis.reliability.interpretation')}{' '}
                <span className="text-foreground font-medium">
                  {getInterpretation(result.kappa)}
                </span>
              </div>

              {ci && (
                <div className="text-sm text-muted-foreground">
                  {t('analysis.reliability.confidenceInterval', {
                    defaultValue: '95% CI (bootstrap)',
                  })}{' '}
                  <span className="text-foreground font-mono">
                    [{ci.lower.toFixed(3)}, {ci.upper.toFixed(3)}]
                  </span>
                  <span className="text-foreground-subtle ml-1">
                    · {ci.iterations.toLocaleString()}×
                  </span>
                </div>
              )}

              <div className="grid grid-cols-2 gap-4 text-sm mt-2">
                <div className="bg-panel-raised p-2 rounded">
                  <span className="block text-foreground-subtle">
                    {t('analysis.reliability.observedAgreement')}
                  </span>
                  <span className="font-mono">
                    {(result.agreement * 100).toFixed(1)}%
                  </span>
                </div>
                <div className="bg-panel-raised p-2 rounded">
                  <span className="block text-foreground-subtle">
                    {t('analysis.reliability.totalFrames')}
                  </span>
                  <span className="font-mono">{result.totalFrames}</span>
                </div>
              </div>
              {renderBallStatusNotes(result)}

              {/* Event detection: PABAK / Prevalence / Bias indices */}
              {binary && (
                <div className="mt-2 border-t border-border pt-3">
                  <Label className="mb-1 block text-foreground">
                    {t('analysis.reliability.detection', {
                      defaultValue: 'Event detection (present vs none)',
                    })}
                  </Label>
                  <p className="text-xs text-foreground-subtle mb-2">
                    {t('analysis.reliability.detectionHint', {
                      defaultValue:
                        'Diagnoses the kappa paradox: high Prevalence = background dominates; high Bias = one rater over-marks.',
                    })}
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
                    <div className="bg-panel-raised p-2 rounded">
                      <span className="block text-foreground-subtle text-xs">
                        PABAK
                      </span>
                      <span className="font-mono">
                        {binary.pabak.toFixed(3)}
                      </span>
                    </div>
                    <div className="bg-panel-raised p-2 rounded">
                      <span className="block text-foreground-subtle text-xs">
                        {t('analysis.reliability.eventKappa', {
                          defaultValue: 'Event κ',
                        })}
                      </span>
                      <span className="font-mono">
                        {binary.kappa.toFixed(3)}
                      </span>
                    </div>
                    <div className="bg-panel-raised p-2 rounded">
                      <span className="block text-foreground-subtle text-xs">
                        {t('analysis.reliability.prevalenceIndex', {
                          defaultValue: 'Prevalence',
                        })}
                      </span>
                      <span className="font-mono">
                        {binary.prevalenceIndex.toFixed(3)}
                      </span>
                    </div>
                    <div className="bg-panel-raised p-2 rounded">
                      <span className="block text-foreground-subtle text-xs">
                        {t('analysis.reliability.biasIndex', {
                          defaultValue: 'Bias',
                        })}
                      </span>
                      <span className="font-mono">
                        {binary.biasIndex.toFixed(3)}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Temporal overlap (IoU / Jaccard) */}
              {iou && (
                <div className="mt-2 border-t border-border pt-3">
                  <div className="flex items-baseline justify-between mb-1">
                    <Label className="text-foreground">
                      {t('analysis.reliability.temporalOverlap', {
                        defaultValue: 'Temporal overlap (IoU)',
                      })}
                    </Label>
                    <span className="font-mono text-sm text-foreground">
                      {t('analysis.reliability.overall', {
                        defaultValue: 'overall',
                      })}{' '}
                      {(iou.overall * 100).toFixed(1)}%
                    </span>
                  </div>
                  {iou.perLabel.length > 0 && (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-start border-collapse">
                        <tbody>
                          {iou.perLabel.slice(0, 8).map(l => (
                            <tr key={l.label}>
                              <td
                                className="py-0.5 pe-2 text-muted-foreground whitespace-normal [overflow-wrap:anywhere]"
                                title={l.label}
                              >
                                {l.label}
                              </td>
                              <td className="py-0.5 pe-2 font-mono text-foreground text-end w-14">
                                {(l.iou * 100).toFixed(0)}%
                              </td>
                              <td className="py-0.5 font-mono text-foreground-subtle text-end">
                                {l.intersection}/{l.union}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {/* Confusion Matrix (Simple View) */}
              <div className="mt-4">
                <Label className="mb-2 block">
                  {t('analysis.reliability.confusionMatrix')}
                </Label>
                <div
                  className="max-h-[min(50dvh,32rem)] overflow-auto overscroll-contain"
                  data-slot="reliability-matrix"
                >
                  <table
                    className="w-full text-xs text-center border-separate border-spacing-0"
                    style={{ minWidth: (result.labels.length + 1) * 80 }}
                    aria-label={t('analysis.reliability.confusionMatrix')}
                  >
                    <thead className="sticky top-0 z-20">
                      <tr>
                        <th className="sticky start-0 z-20 min-w-20 p-2 border border-divider-strong bg-panel-raised text-muted-foreground">
                          A \ B
                        </th>
                        {result.labels.map(l => (
                          <th
                            key={l}
                            scope="col"
                            className="min-w-20 max-w-40 p-2 border-b border-e border-t border-divider-strong bg-panel-raised text-foreground whitespace-normal [overflow-wrap:anywhere]"
                            title={l}
                          >
                            {l}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {result.labels.map(rowLabel => (
                        <tr key={rowLabel}>
                          <th
                            scope="row"
                            className="sticky start-0 z-10 min-w-20 max-w-40 p-2 border-b border-e border-s border-divider-strong bg-panel-raised text-foreground font-medium whitespace-normal [overflow-wrap:anywhere]"
                            title={rowLabel}
                          >
                            {rowLabel}
                          </th>
                          {result.labels.map(colLabel => {
                            const val = result.matrix[rowLabel]?.[colLabel] ?? 0
                            const isMatch = rowLabel === colLabel
                            return (
                              <td
                                key={colLabel}
                                className={`p-1 border-b border-e border-divider-strong ${isMatch && val > 0 ? 'bg-emerald-900/20 text-emerald-400' : 'text-foreground-subtle'}`}
                              >
                                {val > 0 ? val : '-'}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
          {/* ── Fleiss' kappa: 3+ raters ── */}
          <div className="border-t border-border pt-4 space-y-2">
            <button
              type="button"
              onClick={() => setFleissExpanded(v => !v)}
              aria-expanded={fleissExpanded}
              className="flex items-center gap-1.5 text-start text-sm font-medium text-foreground"
            >
              <Users className="h-4 w-4" />
              {t('analysis.reliability.fleissTitle', {
                defaultValue: "Multiple raters — Fleiss' κ",
              })}
              {fleissExpanded ? (
                <ChevronDown className="h-4 w-4 text-muted-foreground" />
              ) : (
                <ChevronRight className="h-4 w-4 text-muted-foreground" />
              )}
            </button>

            {fleissExpanded && (
              <>
                <div className="flex items-center gap-3">
                  <div className="relative min-w-0 flex-1">
                    <Input
                      type="file"
                      accept=".csv"
                      multiple
                      // Remount on clear so re-selecting the same file re-fires onChange.
                      key={fleissFiles.length}
                      onChange={e => {
                        const picked = Array.from(e.target.files ?? [])
                        // Accumulate across selections, de-duping by file name so
                        // picking files one at a time adds up instead of replacing.
                        clearFleiss()
                        setFleissFiles(prev => {
                          const byName = new Map(prev.map(f => [f.name, f]))
                          for (const f of picked) byName.set(f.name, f)
                          return [...byName.values()]
                        })
                      }}
                      className="hidden"
                      id="fleiss-file-input"
                    />
                    <label
                      htmlFor="fleiss-file-input"
                      className="flex min-h-[42px] cursor-pointer items-center gap-2 rounded-lg border border-divider-strong px-3 py-2 pe-9 transition hover:bg-panel-hover/50"
                    >
                      {fleissFiles.length > 0 ? (
                        <>
                          {/* Stacked document tiles — overlapping when multiple. */}
                          <span className="flex shrink-0 items-center">
                            {fleissFiles.slice(0, 4).map((f, i) => (
                              <span
                                key={f.name}
                                className="flex h-7 w-7 items-center justify-center rounded border border-divider-strong bg-panel-raised shadow-sm"
                                style={{
                                  marginInlineStart: i > 0 ? -10 : 0,
                                  zIndex: 10 - i,
                                }}
                              >
                                <FileSpreadsheet className="h-4 w-4 text-emerald-400" />
                              </span>
                            ))}
                            {fleissFiles.length > 4 && (
                              <span className="ml-1 text-xs text-muted-foreground">
                                +{fleissFiles.length - 4}
                              </span>
                            )}
                          </span>
                          <span className="min-w-0 text-sm text-foreground [overflow-wrap:anywhere]">
                            {fleissFiles.length === 1
                              ? fleissFiles[0]?.name
                              : t('analysis.reliability.filesSelected', {
                                  defaultValue: '{{count}} files selected',
                                  count: fleissFiles.length,
                                })}
                          </span>
                        </>
                      ) : (
                        <>
                          <FileSpreadsheet className="h-6 w-6 text-foreground-subtle" />
                          <span className="text-sm text-muted-foreground">
                            {t('analysis.reliability.chooseFiles', {
                              defaultValue: 'Choose CSV files',
                            })}
                          </span>
                        </>
                      )}
                    </label>
                    {fleissFiles.length > 0 && (
                      <button
                        type="button"
                        aria-label={t('analysis.reliability.clear', {
                          defaultValue: 'Clear',
                        })}
                        title={t('analysis.reliability.clear', {
                          defaultValue: 'Clear',
                        })}
                        onClick={() => {
                          setFleissFiles([])
                          clearFleiss()
                        }}
                        className="absolute top-1/2 end-1 -translate-y-1/2 z-10 rounded p-0.5 text-foreground-subtle hover:text-red-400 hover:bg-panel-hover transition"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                  <Button
                    variant="secondary"
                    onClick={handleFleiss}
                    disabled={fleissFiles.length < 3 || fleissPending}
                    aria-busy={fleissPending}
                  >
                    {fleissPending && (
                      <Loader2
                        className="h-4 w-4 animate-spin"
                        aria-hidden="true"
                      />
                    )}
                    {t('analysis.reliability.compute', {
                      defaultValue: 'Compute',
                    })}
                  </Button>
                </div>
                {fleissError && (
                  <div className="bg-red-900/20 text-red-400 p-2 rounded-md flex items-center gap-2 text-sm">
                    <AlertCircle className="h-4 w-4" />
                    {fleissError}
                  </div>
                )}
                {fleiss && (
                  <div className="bg-panel/50 p-3 rounded-lg border border-border space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-lg font-semibold">
                        <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                        {t('analysis.reliability.fleissKappa', {
                          defaultValue: "Fleiss' κ = {{value}}",
                          value: fleiss.kappa.toFixed(3),
                        })}
                      </div>
                      <Button
                        variant="ghost"
                        size="icon"
                        onClick={() => copyText(buildFleissText())}
                        title={t('analysis.reliability.copy', {
                          defaultValue: 'Copy',
                        })}
                        aria-label={t('analysis.reliability.copy', {
                          defaultValue: 'Copy',
                        })}
                        className="h-8 w-8 text-muted-foreground hover:text-foreground"
                      >
                        <Copy className="h-4 w-4" />
                      </Button>
                    </div>
                    <div className="text-sm text-muted-foreground">
                      {getInterpretation(fleiss.kappa)}
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-xs">
                      <div className="bg-panel-raised p-2 rounded">
                        <span className="block text-foreground-subtle">
                          {t('analysis.reliability.raters', {
                            defaultValue: 'Raters',
                          })}
                        </span>
                        <span className="font-mono">{fleiss.raters}</span>
                      </div>
                      <div className="bg-panel-raised p-2 rounded">
                        <span className="block text-foreground-subtle">
                          {t('analysis.reliability.subjects', {
                            defaultValue: 'Frames',
                          })}
                        </span>
                        <span className="font-mono">{fleiss.subjects}</span>
                      </div>
                      <div className="bg-panel-raised p-2 rounded">
                        <span className="block text-foreground-subtle">
                          {t('analysis.reliability.observedAgreement')}
                        </span>
                        <span className="font-mono">
                          {(fleiss.observedAgreement * 100).toFixed(1)}%
                        </span>
                      </div>
                    </div>
                    {renderBallStatusNotes(fleiss)}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </AdaptiveDialogContent>
    </Dialog>
  )
}
