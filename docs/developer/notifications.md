# Notifications

Messages in the app are [Sonner](https://sonner.emilkowal.ski/) toasts, bottom right.

```typescript
import { toast } from 'sonner'

toast.success(t('projectSettings.saved'))
toast.error(
  t('projectSettings.saveFailed', { message: result.error.message }),
  {
    duration: Infinity, // stays until the user closes it; otherwise milliseconds
  }
)
```

Translate every text. Rust sends no messages of its own; it returns an error and the
caller shows it, see [error-handling.md](./error-handling.md).

A toast appears only in the window that sent it, and only if that window mounts
`Toaster` (`@/components/ui/toaster`). The main window, the Code Window and Telestration
do. A new window that shows messages needs its own.

`notify()` in `src/lib/notifications.ts` is for commands, which use it through
`context.showToast`. With `{ native: true }` it sends a system notification through
`commands.sendNativeNotification`, and falls back to a toast. Nothing in the app uses
that today. `notify()` never throws.

In development builds, the palette command **Test Toast** shows a sample.
