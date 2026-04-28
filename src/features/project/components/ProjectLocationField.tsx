/**
 * Project Location picker — shared between NewProjectDialog and
 * NewLiveProjectDialog. Both dialogs collect the destination directory the
 * same way (read-only Input + folder Button), so the field lives here.
 */
import { FolderOpen } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface ProjectLocationFieldProps {
  /** Unique DOM id for the input — must differ between dialogs on the same page. */
  id: string
  /** Resolved project directory string (read-only display). */
  value: string
  /** Called when the user clicks the folder button. */
  onPick: () => void | Promise<void>
  disabled?: boolean
}

export function ProjectLocationField({
  id,
  value,
  onPick,
  disabled,
}: ProjectLocationFieldProps) {
  const { t } = useTranslation()
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{t('newProject.projectLocation')}</Label>
      <div className="flex gap-2">
        <Input
          id={id}
          value={value}
          readOnly
          placeholder={t('newProject.locationPlaceholder')}
          className="flex-1"
          disabled={disabled}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          onClick={onPick}
          disabled={disabled}
        >
          <FolderOpen className="h-4 w-4" />
        </Button>
      </div>
    </div>
  )
}
