import { toast } from 'sonner'
import i18n from '@/i18n/config'
import type { ButtonFeedback } from '@/lib/cross-window-sync'

export function showButtonFeedback(key: ButtonFeedback): void {
  if (key.endsWith('.saveFailed')) toast.error(i18n.t(key))
  else toast.info(i18n.t(key))
}
