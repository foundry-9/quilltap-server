import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, contentChild, input, signal } from '@angular/core';

/**
 * Flagged words, blurred or folded away until a person asks for them: the
 * port of `DangerContentWrapper`. The words are its `<ng-template>`: in the page
 * but unreadable while blurred, and not drawn at all while folded.
 */
@Component({
  selector: 'qt-danger-cover',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    @if (mode() === 'SHOW' || revealed()) {
      <ng-container [ngTemplateOutlet]="words()" />
    } @else if (mode() === 'BLUR') {
      <div class="relative">
        <div class="blur-md select-none pointer-events-none"><ng-container [ngTemplateOutlet]="words()" /></div>
        <div class="absolute inset-0 flex items-center justify-center">
          <button
            type="button"
            class="px-3 py-1.5 rounded-lg qt-bg-warning/10 qt-text-warning text-sm font-medium hover:qt-bg-warning/20 qt-shadow-sm"
            (click)="revealed.set(true)"
          >
            Click to reveal flagged content
          </button>
        </div>
      </div>
    } @else {
      <div class="border qt-border-warning/30 rounded-lg p-3 qt-bg-warning/10">
        <button type="button" class="text-sm qt-text-warning hover:underline" (click)="revealed.set(true)">
          [Flagged Content - Click to reveal]
        </button>
      </div>
    }
  `,
})
export class DangerCover {
  readonly mode = input.required<'SHOW' | 'BLUR' | 'COLLAPSE'>();
  protected readonly words = contentChild.required(TemplateRef);
  protected readonly revealed = signal(false);
}
