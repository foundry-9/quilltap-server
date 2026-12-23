import { DestroyRef, Directive, ElementRef, booleanAttribute, effect, inject, input, untracked } from '@angular/core';

/** What counts as a Tab stop inside a dialog. */
export const DIALOG_FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

let nextDialogId = 0;

/** One id per call, for a dialog's `aria-labelledby` and `aria-describedby` targets (React's `useId`). */
export function mintDialogId(): string {
  return `qt-dialog-${++nextDialogId}`;
}

/** What held focus, and the selection in it when it is an editor (a field keeps its own). */
interface Opener {
  element: HTMLElement;
  selected: Pick<Selection, 'anchorNode' | 'anchorOffset' | 'focusNode' | 'focusOffset'> | null;
}

function readOpener(): Opener | null {
  const element = document.activeElement as HTMLElement | null;
  if (!element) return null;
  const selection = element.closest('[contenteditable="true"]') ? document.getSelection() : null;
  if (!selection?.anchorNode || !element.contains(selection.anchorNode)) return { element, selected: null };
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  return { element, selected: { anchorNode, anchorOffset, focusNode, focusOffset } };
}

/** A browser puts the caret of an editor that is given focus at its start, so the selection is set again. */
function giveBack({ element, selected }: Opener): void {
  if (!element.isConnected) return;
  element.focus();
  if (!selected?.anchorNode || !selected.focusNode) return;
  if (!element.contains(selected.anchorNode) || !element.contains(selected.focusNode)) return;
  document.getSelection()?.setBaseAndExtent(selected.anchorNode, selected.anchorOffset, selected.focusNode, selected.focusOffset);
}

/**
 * Keyboard focus for a modal surface (WCAG 2.4.3 / 2.1.2): the port of
 * `useDialogFocus` (`hooks/useDialogFocus.ts`).
 *
 * - On open, moves focus into the host one frame later (unless something
 *   inside already took it): to a `[data-autofocus]` control when there is one
 *   (Cancel in a confirmation), else to the host itself.
 * - Keeps Tab / Shift+Tab cycling inside the host.
 * - On close or destroy, hands focus back to whatever held it before, and in
 *   an editor its caret or selection too.
 *
 * The host needs `tabindex="-1"` so it can take focus itself. `qtDialogFocus`
 * is React's `isOpen`: a host drawn only while open leaves it at its default
 * (true); a surface that stays mounted binds `[qtDialogFocus]="open()"`.
 *
 * The opener is read when the open edge is seen, not after the frame, so a
 * field inside the dialog that takes focus as it is drawn does not become the
 * opener. For a host born open that moment is the directive's construction,
 * which comes before any child's own focus call.
 */
@Directive({
  selector: '[qtDialogFocus]',
  host: { '(keydown)': 'onKeydown($event)' },
})
export class DialogFocus {
  /** Whether the surface is open. */
  readonly qtDialogFocus = input(true, { transform: booleanAttribute });

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private open = false;
  private opener: Opener | null = null;
  private frame: number | null = null;

  constructor() {
    let bornActive = readOpener();

    effect(() => {
      const isOpen = this.qtDialogFocus();
      untracked(() => {
        // Only a host open at its first check uses the construction-time read;
        // a later false-to-true edge reads the opener when the edge is seen.
        const born = bornActive;
        bornActive = null;
        if (isOpen === this.open) return;
        if (isOpen) {
          this.opener = born ?? readOpener();
          this.onOpen();
        } else {
          this.onClose();
        }
      });
    });

    inject(DestroyRef).onDestroy(() => {
      if (this.open) this.onClose();
    });
  }

  private onOpen(): void {
    this.open = true;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      const dialog = this.host;
      if (!dialog.contains(document.activeElement)) {
        const preferred = dialog.querySelector<HTMLElement>('[data-autofocus]:not([disabled])');
        (preferred ?? dialog).focus();
      }
    });
  }

  private onClose(): void {
    this.open = false;
    if (this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
    const opener = this.opener;
    this.opener = null;
    if (opener) giveBack(opener);
  }

  /** The Tab trap. */
  protected onKeydown(event: KeyboardEvent): void {
    // A surface that stays mounted (the rail's drawer) traps Tab only while open.
    if (!this.open || event.key !== 'Tab') return;
    const dialog = this.host;

    const focusable = dialog.querySelectorAll<HTMLElement>(DIALOG_FOCUSABLE);
    if (focusable.length === 0) {
      event.preventDefault();
      return;
    }

    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement;

    if (event.shiftKey && (active === first || active === dialog)) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first?.focus();
    }
  }
}
