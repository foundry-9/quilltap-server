import { ChangeDetectionStrategy, Component, DestroyRef, computed, inject, input, output } from '@angular/core';

import { windowContainer } from '../ui/dialog-layer';

/** Keyboard nudge step (fraction of width). */
const KEY_STEP = 0.02;

/**
 * The draggable divider between the two panes: the port of `WorkspaceDivider`
 * (`components/workspace/WorkspaceDivider.tsx`). Dragging sets the left pane's
 * share of the width; arrow keys nudge it; a double click, Enter or Home asks
 * for an even split. The reducer clamps the ratio (`SET_SPLIT_RATIO`).
 */
@Component({
  selector: 'qt-workspace-divider',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'qt-workspace-divider',
    role: 'separator',
    'aria-orientation': 'vertical',
    'aria-label': 'Resize panes',
    'aria-valuemin': '0',
    'aria-valuemax': '100',
    tabindex: '0',
    '[attr.aria-valuenow]': 'percent()',
    '(pointerdown)': 'onPointerDown($event)',
    '(dblclick)': 'reset.emit()',
    '(keydown)': 'onKeyDown($event)',
  },
  template: `<div class="qt-workspace-divider-grip"></div>`,
})
export class WorkspaceDivider {
  /** The grid the ratio is measured across. */
  readonly container = input.required<HTMLElement>();
  readonly ratio = input.required<number>();
  readonly ratioChange = output<number>();
  // The even split, asked for by a double click, Enter or Home.
  // eslint-disable-next-line @angular-eslint/no-output-native -- React's `onReset`; this host is no form
  readonly reset = output<void>();

  protected readonly percent = computed(() => Math.round(this.ratio() * 100));

  private stop: () => void = () => {};

  constructor() {
    // End a drag still in flight when the divider goes.
    inject(DestroyRef).onDestroy(() => this.stop());
  }

  protected onPointerDown(event: PointerEvent): void {
    event.preventDefault();
    const page = windowContainer();
    const onPointerMove = (move: PointerEvent) => {
      const rect = this.container().getBoundingClientRect();
      if (rect.width <= 0) return;
      this.ratioChange.emit((move.clientX - rect.left) / rect.width);
    };
    const stop = () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', stop);
      if (page) {
        page.style.cursor = '';
        page.style.userSelect = '';
      }
    };
    this.stop = stop;
    if (page) {
      page.style.cursor = 'col-resize';
      page.style.userSelect = 'none';
    }
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', stop);
  }

  protected onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      this.ratioChange.emit(this.ratio() - KEY_STEP);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      this.ratioChange.emit(this.ratio() + KEY_STEP);
    } else if (event.key === 'Home' || event.key === 'Enter') {
      event.preventDefault();
      this.reset.emit();
    }
  }
}
