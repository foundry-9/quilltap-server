import { Directive, ElementRef, effect, inject, input } from '@angular/core';

/**
 * Puts a drawn diagram's markup in an element: the one place the Angular app
 * does. The markup is always a renderer's (`lib/ui/diagrams/render-*.ts`),
 * which hands over nothing that has not been through `sanitize-svg.ts`; it is
 * read as HTML, as React's `dangerouslySetInnerHTML` reads it, and the nodes
 * themselves are placed.
 *
 * The SVG goes into the page as markup, never as an `<img>`: "Salon Images"
 * quick-hide swaps images for placeholders, and it deliberately does not reach
 * diagrams.
 */
@Directive({ selector: '[qtDiagramMarkup]' })
export class DiagramMarkup {
  /** A renderer's finished SVG. */
  readonly svg = input.required<string>({ alias: 'qtDiagramMarkup' });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    effect(() => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      element.replaceChildren(range.createContextualFragment(this.svg()));
    });
  }
}
