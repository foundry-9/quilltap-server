import { Directive, ElementRef, TemplateRef, computed, effect, inject, input, type Signal } from '@angular/core';

import type { HookElementProps, SpecimenInstance } from '@/lib/ui/theme/specimen-instances';

/**
 * Calliope's specimen gallery: what a specimen is. The port of
 * `components/theme-specimens/types.ts`.
 *
 * A specimen draws one catalogued hook: the real component where it renders
 * from inputs alone, with no request and no app context; hand-written markup
 * carrying the same hooks otherwise. It is drawn once per instance
 * (`lib/ui/theme/specimen-instances.ts`) and puts `el` on the hooked element
 * with `[qtEl]`; compound things are drawn whole around it (a bubble inside
 * its row, a dialog's header with its body and footer).
 *
 * Fixture text is invented and obviously so. A specimen makes no request,
 * writes nothing and carries no DOM id.
 */

/** What a specimen's template is given. */
export interface SpecimenContext {
  /** The class and attributes for the hooked element: hand it to `[qtEl]`. */
  $implicit: HookElementProps;
  instance: SpecimenInstance;
}

/**
 * One hook's specimen: `<ng-template qtSpecimen="qt-card" let-el>…</ng-template>`
 * in one of the files of `specimens/`. The gallery draws the template on each
 * of the hook's stages, so nothing stands between a stage and the markup.
 */
@Directive({ selector: 'ng-template[qtSpecimen]' })
export class SpecimenTemplate {
  /** The hook's class name. */
  readonly hook = input.required<string>({ alias: 'qtSpecimen' });
  /** The app component drawn, when the specimen is the real thing; absent for markup. */
  readonly component = input<string>();
  /** A word for the author: what is approximate, or what shows only on interaction. */
  readonly note = input<string>();

  readonly template = inject<TemplateRef<SpecimenContext>>(TemplateRef);

  static ngTemplateContextGuard(_directive: SpecimenTemplate, _context: unknown): _context is SpecimenContext {
    return true;
  }
}

/** A file of specimens: a component that draws nothing itself and holds one template per hook. */
export abstract class SpecimenGroup {
  abstract readonly specimens: Signal<readonly SpecimenTemplate[]>;
}

/**
 * Puts a hook instance on an element: its class, the instance's own classes
 * and its attributes (a variant value, an ARIA state). Angular's form of
 * React's `{...el}`.
 *
 * The element writes the hook's class itself, so the markup reads as the
 * app's does; nothing changes on an element handed no instance (another part
 * of a compound specimen). `qtElPlain` names classes for that case only: the
 * state a part wears when it is not the one being shown.
 *
 * An attribute bound in the template that an instance may also carry is bound
 * to the instance's value first (`@let author = el?.['data-staff'] ?? staff`):
 * this directive and such a binding have no fixed order. The value is worked
 * out in a `@let` because the theme gate reads each literal of an attribute
 * binding as a value the attribute can have.
 */
@Directive({ selector: '[qtEl]', host: { '[class]': 'classes()' } })
export class SpecimenElement {
  readonly el = input.required<HookElementProps | null | undefined | false>({ alias: 'qtEl' });
  readonly plain = input('', { alias: 'qtElPlain' });

  protected readonly classes = computed(() => {
    const el = this.el();
    return el ? el.className : this.plain();
  });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    effect(() => {
      const el = this.el();
      if (!el) return;
      for (const [name, value] of Object.entries(el)) {
        if (name !== 'className') element.setAttribute(name, value);
      }
    });
  }
}
