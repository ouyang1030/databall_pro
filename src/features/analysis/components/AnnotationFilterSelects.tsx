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

interface FilterSelectProps {
  label: string
  value: string
  onValueChange: (v: string) => void
  options: string[]
  allLabel: string
  disabled?: boolean
}

/** Single dropdown row with `All` + dynamic options. */
function FilterSelect({
  label,
  value,
  onValueChange,
  options,
  allLabel,
  disabled,
}: FilterSelectProps) {
  return (
    <div className="min-w-0 space-y-1">
      <Label className="text-xs text-foreground-subtle">{label}</Label>
      <Select value={value} onValueChange={onValueChange} disabled={disabled}>
        <SelectTrigger className="h-8 text-xs">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="bg-panel border-border text-foreground">
          <SelectItem value="all">{allLabel}</SelectItem>
          {options.map(o => (
            <SelectItem key={o} value={o}>
              {o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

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
  const allLabel = t('analysis.filter.all')

  return (
    <>
      <FilterSelect
        label={t('analysis.filter.category')}
        value={categoryFilter}
        onValueChange={v => {
          setCategoryFilter(v)
          // Changing the parent invalidates the children selections.
          setSubcategoryFilter('all')
          setLabelFilter('all')
        }}
        options={categories}
        allLabel={allLabel}
      />
      <FilterSelect
        label={t('analysis.filter.subcategory')}
        value={subcategoryFilter}
        onValueChange={v => {
          setSubcategoryFilter(v)
          setLabelFilter('all')
        }}
        options={subcategories}
        allLabel={allLabel}
        disabled={categoryFilter === 'all'}
      />
      <FilterSelect
        label={t('analysis.filter.label')}
        value={labelFilter}
        onValueChange={setLabelFilter}
        options={labels}
        allLabel={allLabel}
        disabled={subcategoryFilter === 'all'}
      />
    </>
  )
}
