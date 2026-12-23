import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Directive, ElementRef, computed, effect, inject, input, signal } from '@angular/core';

import type { HookDef } from '@/lib/themes/hooks';
import { hookElementProps, isDense, specimenInstances } from '@/lib/ui/theme/specimen-instances';

import { InspectService } from './inspect/inspect.service';
import type { SpecimenTemplate } from './specimen';

export type GalleryMode = 'light' | 'dark';

export interface StageTheme {
  /** The theme the stages wear. */
  themeId: string;
  /** The choice attributes the root carries (`data-qt-density`, …), copied so a stage resolves as the page does. */
  choiceAttributes: Readonly<Record<string, string>>;
}

/** The id of a hook's specimen heading, which takes focus when the inspector reveals it. */
export const specimenHeadingId = (className: string): string => `specimen-${className}`;

/**
 * A stage: an element wearing the shown theme and one mode, so the tokens
 * resolve afresh there. It contains layout and paint, so a fixed overlay or a
 * full-height shell stays inside it.
 */
@Directive({
  selector: '[qtSpecimenStage]',
  host: {
    class: 'qt-bg-default qt-text rounded border qt-border-default p-3',
    style: 'contain: layout paint; position: relative; overflow: auto; max-height: 20rem',
    'data-inspect-target': '',
    '[class.light]': 'mode() === "light"',
    '[class.dark]': 'mode() === "dark"',
    '[attr.data-specimen-stage]': 'mode()',
    '[attr.data-theme]': 'theme().themeId',
  },
})
export class SpecimenStage {
  readonly mode = input.required<GalleryMode>({ alias: 'qtSpecimenStage' });
  readonly theme = input.required<StageTheme>({ alias: 'qtSpecimenStageTheme' });

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    let worn: string[] = [];
    effect(() => {
      const attributes = this.theme().choiceAttributes;
      for (const name of worn) if (!(name in attributes)) element.removeAttribute(name);
      worn = Object.keys(attributes);
      for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    });
  }
}

/**
 * One hook in the gallery: its name, its description, "Inspect this" and
 * "Show on this page", and every instance on its stages. The port of
 * `HookSpecimen`, `SpecimenActions` and `Stage`
 * (`components/theme-specimens/SpecimenGallery.tsx`).
 *
 * The host element is the article itself, so the section's spacing and the
 * card's own land on it as they do on React's `<article>`.
 *
 * The theme probe (`scripts/theme-probe`) addresses an instance as
 * `[data-specimen-for] [data-specimen-instance] [data-specimen-stage]`.
 */
@Component({
  selector: 'qt-hook-specimen',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, SpecimenStage],
  host: {
    role: 'article',
    class: 'block qt-card p-4 space-y-3',
    style: 'content-visibility: auto; contain-intrinsic-size: auto 16rem',
    '[attr.aria-labelledby]': 'headingId()',
    '[attr.data-specimen-for]': 'hook().className',
  },
  template: `
    <header class="space-y-1">
      <div class="flex items-baseline justify-between gap-2 flex-wrap">
        <h3 [id]="headingId()" tabindex="-1" class="qt-heading-4 scroll-mt-24">{{ hook().label }}</h3>
        <span class="qt-text-xs qt-text-muted">{{ specimen()?.component() ? 'The real ' + specimen()?.component() : 'Markup' }}</span>
      </div>
      <p class="qt-text-xs font-mono qt-text-secondary">.{{ hook().className }}</p>
      @if (hook().description) {
        <p class="qt-text-xs qt-text-secondary">{{ hook().description }}</p>
      }
      @if (specimen()?.note(); as note) {
        <p class="qt-text-xs qt-text-muted">{{ note }}</p>
      }
      <div class="flex items-center gap-2 flex-wrap">
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="inspectHere()">Inspect this</button>
        <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="showOnPage()">Show on this page</button>
        <span role="status" class="qt-text-xs qt-text-secondary">{{ said() }}</span>
      </div>
    </header>
    @if (specimen(); as drawn) {
      <ul
        [class]="dense() ? 'grid gap-3' : 'space-y-3'"
        [style.grid-template-columns]="dense() ? 'repeat(auto-fill, minmax(min(100%, 16rem), 1fr))' : null"
        [attr.aria-label]="hook().label + ': instances'"
      >
        @for (item of instances(); track item.instance.key) {
          <li class="space-y-1 min-w-0" [attr.data-specimen-instance]="item.instance.key">
            <p class="qt-text-xs qt-text-secondary">{{ item.instance.label }}@if (item.instance.kind !== 'base') {<span class="font-mono qt-text-muted"> · {{ item.instance.selector }}</span>}</p>
            <div
              [class]="modes().length > 1 ? 'grid gap-2' : ''"
              [style.grid-template-columns]="modes().length > 1 ? 'repeat(auto-fit, minmax(min(100%, 20rem), 1fr))' : null"
            >
              @for (mode of modes(); track mode) {
                <div [qtSpecimenStage]="mode" [qtSpecimenStageTheme]="stage()">
                  <ng-container [ngTemplateOutlet]="drawn.template" [ngTemplateOutletContext]="item.context" />
                </div>
              }
            </div>
          </li>
        }
      </ul>
    } @else {
      <p class="qt-text-small qt-text-destructive" role="note">No specimen has been drawn for this hook yet.</p>
    }
  `,
})
export class HookSpecimen {
  readonly hook = input.required<HookDef>();
  /** What draws the hook; undefined when nothing does, which is said on the page and fails the coverage spec. */
  readonly specimen = input.required<SpecimenTemplate | undefined>();
  /** The modes each instance is drawn in: one, or both side by side. */
  readonly modes = input.required<readonly GalleryMode[]>();
  readonly stage = input.required<StageTheme>();

  private readonly inspector = inject(InspectService);
  private readonly element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected readonly headingId = computed(() => specimenHeadingId(this.hook().className));
  protected readonly instances = computed(() => {
    const hook = this.hook();
    return specimenInstances(hook).map((instance) => ({ instance, context: { $implicit: hookElementProps(hook, instance), instance } }));
  });
  protected readonly dense = computed(() => isDense(this.instances().map((item) => item.instance)) && this.modes().length === 1);
  protected readonly said = signal('');

  protected inspectHere(): void {
    const stage = this.element.querySelector('[data-specimen-stage]') ?? undefined;
    this.said.set(this.inspector.inspectHook(this.hook().className, stage) ? '' : 'Nothing to inspect here.');
  }

  protected showOnPage(): void {
    const count = this.inspector.showMatches(`.${this.hook().className}`);
    this.said.set(
      count === 0
        ? 'Nothing on the page outside the gallery wears it just now.'
        : `${count} ${count === 1 ? 'element' : 'elements'} on the page ${count === 1 ? 'wears' : 'wear'} it, outlined.`,
    );
  }
}
