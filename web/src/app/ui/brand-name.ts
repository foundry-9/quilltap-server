import { ChangeDetectionStrategy, Component } from '@angular/core';

/**
 * Renders "Quilltap" in the brand font (EB Garamond). Use this component
 * wherever the Quilltap name appears in the UI. The port of `BrandName`
 * (`components/ui/brand-name.tsx`).
 *
 * The host element is the span itself, so a class the caller writes on it
 * sits beside `qt-font-brand` as React's `className` did.
 *
 * @example
 * <h1 class="qt-heading-1">About <qt-brand-name /></h1>
 */
@Component({
  selector: 'qt-brand-name',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'qt-font-brand' },
  template: 'Quilltap',
})
export class BrandName {}
