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
        <SelectTrigger aria-label={label} className="h-8 text-xs">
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
  fifa,
  unresolvedCodes,
  assignments,
  sideInUse,
  assignSide,
  categoryFilter,
  subcategoryFilter,
  labelFilter,
  setCategoryFilter,
  setSubcategoryFilter,
  setLabelFilter,
  categories,
  subcategories,
  labels,
}: AnnotationTimeFilter) {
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
      {fifa ? (
        categoryFilter !== 'all' &&
        unresolvedCodes.map(code => (
          <div key={code} className="min-w-0 space-y-1">
            <Label className="text-xs text-foreground-subtle">{code}</Label>
            <Select
              value={assignments.get(code) ?? 'unknown'}
              onValueChange={v =>
                assignSide(code, v === 'home' || v === 'away' ? v : null)
              }
            >
              <SelectTrigger aria-label={code} className="h-8 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="unknown">
                  {t('analysis.metrics.unknownTeam')}
                </SelectItem>
                <SelectItem value="home" disabled={sideInUse(code, 'home')}>
                  {t('codeWindow.fifa.home')}
                </SelectItem>
                <SelectItem value="away" disabled={sideInUse(code, 'away')}>
                  {t('codeWindow.fifa.away')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        ))
      ) : (
        <FilterSelect
          label={t('analysis.filter.label')}
          value={labelFilter}
          onValueChange={setLabelFilter}
          options={labels}
          allLabel={allLabel}
          disabled={subcategoryFilter === 'all'}
        />
      )}
    </>
  )
}
