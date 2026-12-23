// The wizard's state lives in `lib/ui/restore/types.ts`, shared with the
// Angular app (5.0 port, lane L24).
export type { RestoreMode, RestorePreview, RestoreState, RestoreStep } from '@/lib/ui/restore/types'

export interface RestoreDialogProps {
  isOpen: boolean
  onClose: () => void
  onRestoreComplete: () => void
}
