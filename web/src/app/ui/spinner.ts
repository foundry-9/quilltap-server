import { ChangeDetectionStrategy, Component, input } from '@angular/core';

/**
 * The app's drawn loading spinner: a faint ring with a bright quarter-arc,
 * turning. The port of `Spinner` (`components/ui/Spinner.tsx`).
 *
 * It takes the colour of the text around it (`currentColor`), so a caller
 * sets the colour with one of the theme's text-colour classes and the size
 * with `w-*`/`h-*`. Those classes go in `svgClass`, because they have to land
 * on the drawing itself: the host element only holds it and has no box of its
 * own.
 *
 * The CSS-only `qt-spinner` class (a bordered ring the theme can recolour) is
 * the other spinner; this one is for places that want the glyph to follow
 * text.
 *
 * @example
 * <qt-spinner svgClass="w-5 h-5 qt-text-brand" />
 */
@Component({
  selector: 'qt-spinner',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <svg class="animate-spin" [class]="svgClass()" fill="none" viewBox="0 0 24 24">
      <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" />
      <path
        class="opacity-75"
        fill="currentColor"
        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
      />
    </svg>
  `,
})
export class Spinner {
  /** Size and colour classes for the drawing, e.g. `w-4 h-4`. */
  readonly svgClass = input('');
}
