import type { ComponentProps, CSSProperties, ReactNode } from 'react'
import { DialogContent } from '@/components/ui/dialog'
import { cn } from '@/lib/utils'

/** One width for the analysis dialogs, whatever view they show. */
export const ANALYSIS_WIDTH = 1080

interface AdaptiveDialogContentProps extends ComponentProps<
  typeof DialogContent
> {
  header: ReactNode
  footer?: ReactNode
  preferredWidth: number
}

/** Content-sized modal bounded by the current WebView, with persistent chrome. */
export function AdaptiveDialogContent({
  header,
  footer,
  preferredWidth,
  children,
  className,
  style,
  ...props
}: AdaptiveDialogContentProps) {
  return (
    <DialogContent
      {...props}
      className={cn(
        'flex w-fit min-w-[min(var(--dialog-preferred-width),calc(100vw-2rem))] max-w-[calc(100vw-2rem)] sm:max-w-[calc(100vw-2rem)] max-h-[calc(100dvh-2rem)] flex-col overflow-hidden p-4 sm:p-6',
        className
      )}
      style={
        {
          '--dialog-preferred-width': `${preferredWidth}px`,
          ...style,
        } as CSSProperties
      }
    >
      <div className="min-w-0 shrink-0 pe-8 [overflow-wrap:anywhere] [&_[data-slot=dialog-description]]:max-w-prose">
        {header}
      </div>
      <div
        data-slot="adaptive-dialog-body"
        // Room for focus rings and badges at the edge, which scrolling would cut.
        className="-m-2 min-h-0 min-w-0 overflow-x-hidden overflow-y-auto p-2 overscroll-contain [overflow-wrap:anywhere]"
      >
        {children}
      </div>
      {footer && <div className="min-w-0 shrink-0">{footer}</div>}
    </DialogContent>
  )
}
