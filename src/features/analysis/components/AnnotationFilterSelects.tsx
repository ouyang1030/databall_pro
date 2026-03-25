/**
 * Shared annotation filter UI (Category -> Subcategory -> Label dropdowns).
 *
 * Used by PhysicalMetricsDialog and PlayerHeatmapDialog.
 */
import { useTranslation } from 'react-i18next'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import type { AnnotationTimeFilter } from '../hooks/useAnnotationTimeFilter'

type FilterProps = Pick<
  AnnotationTimeFilter,
  | 'categoryFilter'
  | 'subcategoryFilter'
  | 'labelFilter'
  | 'setCategoryFilter'
  | 'setSubcategoryFilter'
  | 'setLabelFilter'
  | 'categories'
  | 'subcategories'
  | 'labels'
>

export function AnnotationFilterSelects({
  categoryFilter,
  subcategoryFilter,
  labelFilter,
  setCategoryFilter,
  setSubcategoryFilter,
  setLabelFilter,
  categories,
  subcategories,
  labels,
}: FilterProps) {
  const { t } = useTranslation()

  return (
    <>
      {/* Category Filter */}
      <div className="space-y-1">
        <Label className="text-xs text-zinc-500">
          {t('analysis.filter.category')}
        </Label>
        <Select
          value={categoryFilter}
          onValueChange={v => {
            setCategoryFilter(v)
            setSubcategoryFilter('all')
            setLabelFilter('all')
          }}
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-zinc-900 border-zinc-800 text-zinc-200">
            <SelectItem value="all">{t('analysis.filter.all')}</SelectItem>
            {categories.map(c => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Subcategory Filter */}
      <div className="space-y-1">
        <Label className="text-xs text-zinc-500">
          {t('analysis.filter.subcategory')}
        </Label>
        <Select
          value={subcategoryFilter}
          onValueChange={v => {
            setSubcategoryFilter(v)
            setLabelFilter('all')
          }}
          disabled={categoryFilter === 'all'}
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-zinc-900 border-zinc-800 text-zinc-200">
            <SelectItem value="all">{t('analysis.filter.all')}</SelectItem>
            {subcategories.map(s => (
              <SelectItem key={s} value={s}>
                {s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {/* Label Filter */}
      <div className="space-y-1">
        <Label className="text-xs text-zinc-500">
          {t('analysis.filter.label')}
        </Label>
        <Select
          value={labelFilter}
          onValueChange={setLabelFilter}
          disabled={subcategoryFilter === 'all'}
        >
          <SelectTrigger className="h-8 text-xs">
            <SelectValue />
          </SelectTrigger>
          <SelectContent className="bg-zinc-900 border-zinc-800 text-zinc-200">
            <SelectItem value="all">{t('analysis.filter.all')}</SelectItem>
            {labels.map(l => (
              <SelectItem key={l} value={l}>
                {l}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </>
  )
}
