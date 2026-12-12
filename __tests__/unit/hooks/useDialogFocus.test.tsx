/**
 * useDialogFocus: where focus lands when a dialog opens.
 *
 * React's `autoFocus` fires once, at mount; if the control was not yet in the
 * document, focus stays outside and the hook's frame used to move it to the
 * dialog box itself. A `[data-autofocus]` control now wins over the box, so a
 * confirmation's Cancel is focused however the mount and the frame interleave.
 */

import { describe, it, expect } from '@jest/globals'
import React, { useRef } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { useDialogFocus } from '@/hooks/useDialogFocus'

function Dialog({ marked }: { marked: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const onKeyDown = useDialogFocus(ref, true)
  return (
    <div ref={ref} role="dialog" aria-label="Test dialog" tabIndex={-1} onKeyDown={onKeyDown}>
      <button type="button">First</button>
      <button type="button" {...(marked ? { 'data-autofocus': '' } : {})}>
        Cancel
      </button>
    </div>
  )
}

describe('useDialogFocus', () => {
  it('moves focus to the [data-autofocus] control when focus is outside the dialog', async () => {
    render(<Dialog marked />)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus(), { timeout: 4000 })
  })

  it('moves focus to the dialog itself when nothing is marked', async () => {
    render(<Dialog marked={false} />)
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Test dialog' })).toHaveFocus(), { timeout: 4000 })
  })
})
