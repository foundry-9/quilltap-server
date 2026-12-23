'use client'

/**
 * "And the pieces?" — asked when the row menu changes an outfit's pronoun
 * guidance and at least one of its same-wardrobe pieces would change with it.
 * Three answers: the outfit and its pieces, only the outfit, or nothing at
 * all (Cancel, Escape, an outside click). A yes/no confirmation would not do:
 * "no" could mean either of the last two.
 *
 * The counts come from `useWardrobeItemActions` (`guidancePrompt`); the server
 * recomputes the pieces from its own read and is the authority.
 *
 * @module components/wardrobe/PronounGuidanceScopeDialog
 */

import { BaseModal } from '@/components/ui/BaseModal'
import { pronounGuidanceScopeQuestion } from '@/lib/ui/wardrobe/pronoun-guidance-wording'
import type { PronounGuidanceChange, PronounGuidanceComponentMode } from '@/lib/schemas/wardrobe.types'

export interface PronounGuidanceScopeDialogProps {
  /** The outfit's title. */
  title: string
  change: PronounGuidanceChange
  /** Same-wardrobe pieces whose guidance would actually change. */
  changing: number
  /** Components that live in another wardrobe (never written). */
  elsewhere: number
  /** The Pronoun-aware list would drop the outfit, or a piece, after the change. */
  hidesSome: boolean
  onChoose: (components: PronounGuidanceComponentMode) => void
  onCancel: () => void
}

export { pronounGuidanceScopeQuestion }

export function PronounGuidanceScopeDialog({
  title,
  change,
  changing,
  elsewhere,
  hidesSome,
  onChoose,
  onCancel,
}: PronounGuidanceScopeDialogProps) {
  return (
    <BaseModal
      isOpen
      onClose={onCancel}
      title="A Matter of Tailoring"
      maxWidth="md"
      data-testid="pronoun-guidance-scope-dialog"
      footerClassName="qt-dialog-footer-default flex-wrap"
      footer={
        <>
          <button type="button" onClick={onCancel} className="qt-button-ghost">
            Cancel
          </button>
          <button type="button" onClick={() => onChoose('none')} className="qt-button-secondary">
            Only the outfit
          </button>
          <button type="button" onClick={() => onChoose('apply')} className="qt-button-primary" autoFocus>
            The outfit and its pieces
          </button>
        </>
      }
    >
      <div className="space-y-2 qt-text-small">
        <p>{pronounGuidanceScopeQuestion(title, change, changing)}</p>
        {elsewhere > 0 && (
          <p className="qt-text-secondary">
            {elsewhere} of its pieces {elsewhere === 1 ? 'hangs' : 'hang'} in another wardrobe and will be left
            precisely as {elsewhere === 1 ? 'it is' : 'they are'}.
          </p>
        )}
        {hidesSome && (
          <p className="qt-text-secondary">
            Be advised that some of these will retire from the present list, which is keeping to this
            character&apos;s pronouns.
          </p>
        )}
      </div>
    </BaseModal>
  )
}
