import { Injectable, signal } from '@angular/core';

/** Whether the floating Console is showing: what its button and its dialog share. */
@Injectable({ providedIn: 'root' })
export class FloatingConsoleState {
  readonly isOpen = signal(false);
}
