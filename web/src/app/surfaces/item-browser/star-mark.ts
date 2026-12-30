import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The star beside a starred item in a picker: a mark, never a control (the
 * star is turned on the item's own row, in its browser). Draws nothing for an
 * item with no star, so a picker's rows need no test around it.
 */
@Component({
  selector: 'qt-star-mark',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (starred()) {
      <span class="qt-text-favorite shrink-0 leading-none" title="Starred" data-testid="star-mark"
        ><span aria-hidden="true">★</span><span class="sr-only">Starred</span></span
      >
    }
  `,
})
export class StarMark {
  readonly starred = input<boolean | null | undefined>(false);
}
