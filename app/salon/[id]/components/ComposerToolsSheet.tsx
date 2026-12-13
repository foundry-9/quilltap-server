'use client'

/**
 * The composer's Tools button and sheet, for a narrow chat.
 *
 * When the chat itself is narrower than 640 pixels (the Salon's container query in
 * `app/styles/qt-components/_narrow.css`: a phone, or a narrow split pane on a
 * wide window) the gutter tools, the "speaking as" portrait with its
 * established-fact toggle and the composer's own toolbar no longer sit beside
 * the message box; this one button (`qt-narrow-composer-tools-button`) takes
 * their place and opens them in a bottom sheet (`qt-narrow-composer-tools-sheet`).
 * The button is always rendered and drawn only by the container query, so a
 * phone's first paint already has it.
 *
 * The sheet is a `BaseModal`: it portals into the dialog host of the chat's
 * workspace pane (#645), outside the chat's size container, so it sits at the
 * foot of that pane; it takes focus and gives it back to the button, closes on
 * Escape or the backdrop, and stands down while its workspace tab is hidden,
 * so a sheet left open in a kept-alive chat never floats over another tab.
 * The caller renders the tools with the `close` it is handed, and closes the
 * sheet as a tool is chosen.
 *
 * @module app/salon/[id]/components/ComposerToolsSheet
 */

import { useCallback, useState, type ReactNode } from 'react'
import { BaseModal } from '@/components/ui/BaseModal'
import { Icon } from '@/components/ui/icon'

export interface ComposerToolsSheetProps {
  /** The sheet's contents, given the function that closes it. */
  children: (close: () => void) => ReactNode
}

export function ComposerToolsSheet({ children }: ComposerToolsSheetProps) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])

  return (
    <>
      {/* No Tooltip: its anchor span would stay in the composer's row (and
          take a gap) while the button is hidden in a wide chat. */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation()
          setOpen((wasOpen) => !wasOpen)
        }}
        className="qt-narrow-composer-tools-button"
        aria-label="Tools"
        title="Tools"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Icon name="wrench" className="w-5 h-5" />
      </button>
      <BaseModal
        isOpen={open}
        onClose={close}
        title="Tools"
        subtitle="Every implement of the composer, within reach of a thumb."
        showCloseButton
        maxWidth="full"
        dirty={false}
        className="qt-narrow-composer-tools-sheet"
        bodyClassName="qt-dialog-body-default"
      >
        {children(close)}
      </BaseModal>
    </>
  )
}

export default ComposerToolsSheet
