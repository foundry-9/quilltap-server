import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { FloatingDialog, FloatingDialogActions } from '../../ui/floating-dialog';
import { ConsoleBody } from './console-body';
import { ConsoleHeader } from './console-header';
import { ConsoleSeat } from './console-seat';
import { FloatingConsoleState } from './floating-console-state';

/**
 * The Brahma Console over everything, dialogs included, so the engine can be
 * consulted in the middle of filling out a form. It is drawn once and kept, so
 * a reply still arriving survives its being hidden. The port of
 * `BrahmaConsoleDialog` (`components/brahma-console/BrahmaConsoleDialog.tsx`).
 */
@Component({
  selector: 'qt-floating-console-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleBody, ConsoleHeader, FloatingDialog, FloatingDialogActions],
  host: { class: 'contents' },
  template: `
    <qt-floating-dialog
      title="Brahma Console"
      storageKey="quilltap:brahma-console-geometry"
      topmost
      [open]="state.isOpen()"
      [minWidth]="480"
      [minHeight]="400"
      [initialGeometry]="{ width: 560 }"
      (closed)="state.isOpen.set(false)"
    >
      <ng-container qtFloatingDialogActions><qt-console-header [seat]="seat" /></ng-container>
      <qt-console-body [seat]="seat" [active]="state.isOpen()" />
    </qt-floating-dialog>
  `,
})
export class FloatingConsoleDialog {
  protected readonly state = inject(FloatingConsoleState);
  protected readonly seat = new ConsoleSeat('quilltap:brahma-floating-last-id');
}
