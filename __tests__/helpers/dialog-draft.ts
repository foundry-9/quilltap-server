/**
 * Shared gestures for the "a dialog keeps typed work" tests (#516): the
 * backdrop a stray click lands on, and the pointer-down that BaseModal reads
 * as an outside click.
 */

import { fireEvent } from '@testing-library/react'

/** The full-screen overlay a BaseModal draws behind its dialog element. */
export function backdropOf(dialog: HTMLElement): HTMLElement {
  const overlay = dialog.closest('.qt-dialog-overlay')
  if (!(overlay instanceof HTMLElement)) throw new Error('the dialog has no BaseModal overlay')
  return overlay
}

/** A stray click on the backdrop: the mousedown BaseModal listens for. */
export function clickBackdrop(dialog: HTMLElement): void {
  const overlay = backdropOf(dialog)
  fireEvent.mouseDown(overlay)
  fireEvent.mouseUp(overlay)
  fireEvent.click(overlay)
}
