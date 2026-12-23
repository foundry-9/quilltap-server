import { ChangeDetectionStrategy, Component, DestroyRef, ElementRef, computed, inject, input, viewChild } from '@angular/core';

import { hookGroups } from '@/lib/ui/theme/hook-groups';

import { HookSpecimen, type GalleryMode, type StageTheme } from './hook-specimen';
import type { SpecimenTemplate } from './specimen';
import { CommonSpecimens } from './specimens/common-specimens';
import { PageSpecimens } from './specimens/page-specimens';
import { SalonSpecimens } from './specimens/salon-specimens';
import { ShellSpecimens } from './specimens/shell-specimens';

export type { GalleryMode, StageTheme };

/** The id of a surface's section (the gallery's navigation). */
export const surfaceDomId = (prefix: string, surface: string): string => `${prefix}-surface-${surface}`;

/**
 * Calliope's specimen gallery: every catalogued hook, in each of its variants
 * and states, wearing the theme being shown. The port of
 * `components/theme-specimens/SpecimenGallery.tsx` and of the table in
 * `registry.ts`.
 *
 * Each instance is drawn on a stage: an element carrying `data-theme` for the
 * shown theme (the draft being edited, or the theme worn) and the mode's
 * class, so the tokens resolve afresh there and the gallery can show light
 * and dark side by side whatever the window's own mode. The gallery's own
 * words (section and hook headings, class names, instance labels) stay
 * outside the stages, in the house default, so no draft can make them
 * unreadable.
 *
 * The specimens are templates in the four files of `specimens/`. There is
 * deliberately no fallback: a hook added to the catalogue without one is
 * drawn as "no specimen" and fails the coverage spec
 * (`specimen-coverage.spec.ts`).
 *
 * Specimens make no request and write nothing; a link inside the gallery goes
 * nowhere.
 */
@Component({
  selector: 'qt-specimen-gallery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommonSpecimens, HookSpecimen, PageSpecimens, SalonSpecimens, ShellSpecimens],
  host: { class: 'contents' },
  template: `
    <qt-shell-specimens />
    <qt-salon-specimens />
    <qt-page-specimens />
    <qt-common-specimens />
    @if (groups().length === 0) {
      <p class="qt-card p-4 qt-text-small qt-text-muted">No hook answers to that description.</p>
    } @else {
      <div class="space-y-8">
        @for (group of groups(); track group.surface) {
          <section [id]="domId(group.surface)" [attr.aria-labelledby]="domId(group.surface) + '-h'" class="space-y-4 scroll-mt-4">
            <h2 [id]="domId(group.surface) + '-h'" tabindex="-1" class="qt-heading-3">{{ group.title }} <span class="qt-text-small qt-text-muted">({{ group.hooks.length }})</span></h2>
            @for (hook of group.hooks; track hook.className) {
              <qt-hook-specimen [hook]="hook" [specimen]="specimens().get(hook.className)" [modes]="modes()" [stage]="stage()" />
            }
          </section>
        }
      </div>
    }
  `,
})
export class SpecimenGallery {
  readonly query = input('');
  /** The modes each instance is drawn in: one, or both side by side. */
  readonly modes = input.required<readonly GalleryMode[]>();
  readonly stage = input.required<StageTheme>();
  /** Id prefix for section anchors (the gallery's navigation). */
  readonly idPrefix = input.required<string>();

  private readonly shell = viewChild.required(ShellSpecimens);
  private readonly salon = viewChild.required(SalonSpecimens);
  private readonly pages = viewChild.required(PageSpecimens);
  private readonly common = viewChild.required(CommonSpecimens);

  /** Every specimen, by hook class. */
  readonly specimens = computed<ReadonlyMap<string, SpecimenTemplate>>(
    () =>
      new Map(
        [this.shell(), this.salon(), this.pages(), this.common()]
          .flatMap((group) => group.specimens())
          .map((specimen) => [specimen.hook(), specimen]),
      ),
  );
  protected readonly groups = computed(() => hookGroups(this.query()));

  constructor() {
    // A click on a link inside the gallery goes nowhere. In capture, ahead of anything in a specimen.
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const stopLinks = (e: Event) => {
      if ((e.target as Element).closest?.('a[href]')) e.preventDefault();
    };
    element.addEventListener('click', stopLinks, true);
    inject(DestroyRef).onDestroy(() => element.removeEventListener('click', stopLinks, true));
  }

  protected domId(surface: string): string {
    return surfaceDomId(this.idPrefix(), surface);
  }
}
