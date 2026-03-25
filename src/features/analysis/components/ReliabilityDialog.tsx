import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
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
  calculateKappa,
  type ReliabilityResult,
  type AnnotationRow,
} from '../utils/kappa'
import { CheckCircle2, AlertCircle, FileSpreadsheet } from 'lucide-react'

interface ReliabilityDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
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
  const [error, setError] = useState<string | null>(null)

  const handleCalculate = async () => {
    if (!fileA || !fileB) {
      setError(t('analysis.reliability.selectTwoFiles'))
      return
    }
    setError(null)
    setResult(null)

    try {
      const textA = await fileA.text()
      const textB = await fileB.text()

      const res = calculateKappa(textA, textB, targetColumn)
      setResult(res)
    } catch (e) {
      setError(String(e))
    }
  }

  const getInterpretation = (k: number) => {
    if (k < 0) return t('analysis.reliability.poor')
    if (k <= 0.2) return t('analysis.reliability.slight')
    if (k <= 0.4) return t('analysis.reliability.fair')
    if (k <= 0.6) return t('analysis.reliability.moderate')
    if (k <= 0.8) return t('analysis.reliability.substantial')
    return t('analysis.reliability.almostPerfect')
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[600px] max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{t('analysis.reliability.title')}</DialogTitle>
          <DialogDescription>
            {t('analysis.reliability.description')}
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-6 py-4">
          {/* Target Column Selection */}
          <div className="space-y-2">
            <Label>{t('analysis.reliability.targetColumn')}</Label>
            <Select
              value={targetColumn}
              onValueChange={v => setTargetColumn(v as keyof AnnotationRow)}
            >
              <SelectTrigger>
                <SelectValue
                  placeholder={t('analysis.reliability.selectColumn')}
                />
              </SelectTrigger>
              <SelectContent className="bg-zinc-900 border-zinc-800 text-zinc-200">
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
            <div className="space-y-2">
              <Label>{t('analysis.reliability.raterA')}</Label>
              <div className="border-2 border-dashed border-zinc-700 rounded-lg p-4 text-center hover:bg-zinc-800/50 transition">
                <Input
                  type="file"
                  accept=".csv"
                  onChange={e => setFileA(e.target.files?.[0] || null)}
                  className="hidden"
                  id="file-a"
                />
                <Label
                  htmlFor="file-a"
                  className="cursor-pointer flex flex-col items-center gap-2"
                >
                  <FileSpreadsheet
                    className={`h-8 w-8 ${fileA ? 'text-emerald-500' : 'text-zinc-500'}`}
                  />
                  <span className="text-sm text-zinc-400">
                    {fileA ? fileA.name : t('analysis.reliability.selectFileA')}
                  </span>
                </Label>
              </div>
            </div>

            <div className="space-y-2">
              <Label>{t('analysis.reliability.raterB')}</Label>
              <div className="border-2 border-dashed border-zinc-700 rounded-lg p-4 text-center hover:bg-zinc-800/50 transition">
                <Input
                  type="file"
                  accept=".csv"
                  onChange={e => setFileB(e.target.files?.[0] || null)}
                  className="hidden"
                  id="file-b"
                />
                <Label
                  htmlFor="file-b"
                  className="cursor-pointer flex flex-col items-center gap-2"
                >
                  <FileSpreadsheet
                    className={`h-8 w-8 ${fileB ? 'text-blue-500' : 'text-zinc-500'}`}
                  />
                  <span className="text-sm text-zinc-400">
                    {fileB ? fileB.name : t('analysis.reliability.selectFileB')}
                  </span>
                </Label>
              </div>
            </div>
          </div>

          {error && (
            <div className="bg-red-900/20 text-red-400 p-3 rounded-md flex items-center gap-2 text-sm">
              <AlertCircle className="h-4 w-4" />
              {error}
            </div>
          )}

          <Button
            onClick={handleCalculate}
            disabled={!fileA || !fileB}
            className="w-full"
          >
            {t('analysis.reliability.calculateKappa')}
          </Button>

          {/* Results */}
          {result && (
            <div className="space-y-4 bg-zinc-900/50 p-4 rounded-lg border border-zinc-800">
              <div className="flex items-center gap-2 text-xl font-semibold">
                <CheckCircle2 className="h-5 w-5 text-emerald-500" />
                {t('analysis.reliability.kappa', {
                  value: result.kappa.toFixed(3),
                })}
              </div>

              <div className="text-sm text-zinc-400">
                {t('analysis.reliability.interpretation')}{' '}
                <span className="text-zinc-200 font-medium">
                  {getInterpretation(result.kappa)}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-4 text-sm mt-2">
                <div className="bg-black/20 p-2 rounded">
                  <span className="block text-zinc-500">
                    {t('analysis.reliability.observedAgreement')}
                  </span>
                  <span className="font-mono">
                    {(result.agreement * 100).toFixed(1)}%
                  </span>
                </div>
                <div className="bg-black/20 p-2 rounded">
                  <span className="block text-zinc-500">
                    {t('analysis.reliability.totalFrames')}
                  </span>
                  <span className="font-mono">{result.totalFrames}</span>
                </div>
              </div>

              {/* Confusion Matrix (Simple View) */}
              <div className="mt-4">
                <Label className="mb-2 block">
                  {t('analysis.reliability.confusionMatrix')}
                </Label>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs text-center border-collapse">
                    <thead>
                      <tr>
                        <th className="p-1 border border-zinc-700 bg-zinc-800 text-zinc-400">
                          A \ B
                        </th>
                        {result.labels.map(l => (
                          <th
                            key={l}
                            className="p-1 border border-zinc-700 bg-zinc-800 text-zinc-300 truncate max-w-[60px]"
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
                          <td
                            className="p-1 border border-zinc-700 bg-zinc-800 text-zinc-300 font-medium truncate max-w-[60px]"
                            title={rowLabel}
                          >
                            {rowLabel}
                          </td>
                          {result.labels.map(colLabel => {
                            const val = result.matrix[rowLabel]?.[colLabel] ?? 0
                            const isMatch = rowLabel === colLabel
                            return (
                              <td
                                key={colLabel}
                                className={`p-1 border border-zinc-700 ${isMatch && val > 0 ? 'bg-emerald-900/20 text-emerald-400' : 'text-zinc-500'}`}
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
        </div>
      </DialogContent>
    </Dialog>
  )
}
