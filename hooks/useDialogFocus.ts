"use client";

import { useCallback, useEffect, useState, RefObject, KeyboardEvent } from 'react';

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Keyboard focus for a modal surface (WCAG 2.4.3 / 2.1.2):
 * - on open, moves focus into the dialog (unless something inside — an
 *   `autoFocus` field — already took it), to a `[data-autofocus]` control
 *   when there is one, else to the dialog itself;
 * - keeps Tab / Shift+Tab cycling inside it (attach the returned handler as
 *   the dialog's `onKeyDown`);
 * - on close or unmount, hands focus back to whatever held it before.
 *
 * The dialog element needs `tabIndex={-1}` so it can take focus itself.
 */
export function useDialogFocus(
  dialogRef: RefObject<HTMLElement | null>,
  isOpen: boolean
): (e: KeyboardEvent) => void {
  // The opener is read while rendering the open, not in the effect: by the
  // time an effect runs, an `autoFocus` field inside the dialog has already
  // taken focus, and the opener would be lost.
  const [focusState, setFocusState] = useState<{ open: boolean; opener: HTMLElement | null }>({
    open: false,
    opener: null,
  });
  if (focusState.open !== isOpen) {
    setFocusState({
      open: isOpen,
      opener: isOpen && typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null,
    });
  }
  const opener = focusState.opener;

  useEffect(() => {
    if (!isOpen) return;
    const frame = requestAnimationFrame(() => {
      const dialog = dialogRef.current;
      if (dialog && !dialog.contains(document.activeElement)) {
        // A control marked `data-autofocus` (Cancel in a confirmation) wins
        // over the dialog itself: React's autoFocus fires once, at mount, and
        // misses when the element was not yet in the document.
        const preferred = dialog.querySelector<HTMLElement>('[data-autofocus]:not([disabled])');
        (preferred ?? dialog).focus();
      }
    });
    return () => {
      cancelAnimationFrame(frame);
      if (opener && opener.isConnected) opener.focus();
    };
  }, [isOpen, dialogRef, opener]);

  return useCallback(
    (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;

      const focusable = dialog.querySelectorAll<HTMLElement>(FOCUSABLE);
      if (focusable.length === 0) {
        e.preventDefault();
        return;
      }

      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement;

      if (e.shiftKey && (active === first || active === dialog)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    },
    [dialogRef]
  );
}
