import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { Box, EditorBridge } from '@/lib/ui/theme-inspect/inspect-mode';
import type { InspectReport } from '@/lib/ui/theme-inspect/report';

import { InspectPanel } from './inspect-panel';

/** What the pointer is over while inspecting: where it is, and the words beside it. */
export interface InspectHover {
  box: Box;
  label: string;
}

/**
 * What the inspector draws over the window: the outlines, the line that says
 * inspect mode is on, and the panel. The port of what `InspectProvider`
 * portals to the body (`components/theme-inspect/InspectProvider.tsx`).
 *
 * It wears the house default, so no draft can restyle or hide it, and is
 * marked `data-inspect-ignore`. {@link InspectService} mounts it on the window
 * while there is something to draw and hands it everything; it decides
 * nothing.
 */
@Component({
  selector: 'qt-inspect-layer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InspectPanel],
  host: {
    'data-theme': 'default',
    'data-inspect-ignore': '',
    'data-testid': 'inspect-layer',
    class: 'block',
    '[class.light]': 'mode() === "light"',
    '[class.dark]': 'mode() === "dark"',
  },
  template: `
    @for (outline of outlines(); track $index) {
      <div
        aria-hidden="true"
        style="position: fixed; outline-offset: 1px; pointer-events: none; z-index: 2147483000"
        [style.top.px]="outline.box.top"
        [style.left.px]="outline.box.left"
        [style.width.px]="outline.box.width"
        [style.height.px]="outline.box.height"
        [style.outline]="outline.line"
      >
        @if (outline.label) {
          <span
            class="qt-text-xs"
            style="position: absolute; left: 0; white-space: nowrap; padding: 1px 6px; border-radius: 4px; background: var(--color-primary); color: var(--color-primary-foreground)"
            [style.top.px]="outline.box.top > 24 ? -22 : outline.box.height + 2"
          >{{ outline.label }}</span>
        }
      </div>
    }
    @if (active()) {
      <p role="status" class="qt-card qt-text-xs px-3 py-1" style="position: fixed; top: 0.5rem; left: 50%; transform: translateX(-50%); z-index: 2147483001">Inspecting: point at anything, click to choose it. Escape stops.</p>
    }
    @if (report(); as current) {
      <!-- Keyed by the selection: a new choice is a new panel. -->
      @for (key of [selectionKey()]; track key) {
        <qt-inspect-panel
          [report]="current"
          [editor]="editor()"
          [canShowInGallery]="canShowInGallery()"
          (shownInGallery)="shownInGallery.emit($event)"
          (closed)="closed.emit()"
        />
      }
    }
  `,
})
export class InspectLayer {
  readonly mode = input.required<'light' | 'dark'>();
  readonly active = input.required<boolean>();
  readonly hover = input.required<InspectHover | null>();
  readonly selectedBox = input.required<Box | null>();
  readonly matchBoxes = input.required<readonly Box[]>();
  readonly report = input.required<InspectReport | null>();
  readonly selectionKey = input.required<number>();
  readonly editor = input.required<EditorBridge | null>();
  readonly canShowInGallery = input.required<boolean>();
  readonly shownInGallery = output<string>();
  readonly closed = output<void>();

  protected readonly outlines = computed(() => {
    const out: { box: Box; line: string; label?: string }[] = [];
    const hover = this.hover();
    if (this.active() && hover) out.push({ box: hover.box, label: hover.label, line: '2px dashed var(--color-primary)' });
    const selected = this.selectedBox();
    if (selected) out.push({ box: selected, line: '2px solid var(--color-primary)' });
    for (const box of this.matchBoxes()) out.push({ box, line: '2px solid var(--color-warning)' });
    return out;
  });
}
