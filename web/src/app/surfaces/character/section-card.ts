import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Directive, TemplateRef, computed, contentChild, inject, input, signal } from '@angular/core';

import type { CharacterSectionAnchor } from '@/lib/themes/hooks/character';

import { anchorReveal } from '../../ui/anchor-reveal';
import { Icon } from '../../ui/icon';
import { elementId } from './element-id';

/** The line of explanation under a card's title, when it is more than words: `<ng-template qtCardDescription>`. */
@Directive({ selector: 'ng-template[qtCardDescription]' })
export class CardDescription {
  readonly template = inject<TemplateRef<unknown>>(TemplateRef);
}

/** Controls on a card's heading row: `<ng-template qtCardActions>`. */
@Directive({ selector: 'ng-template[qtCardActions]' })
export class CardActions {
  readonly template = inject<TemplateRef<unknown>>(TemplateRef);
}

/** The body of a collapsible card, made when it is opened: `<ng-template qtCardBody>`. */
@Directive({ selector: 'ng-template[qtCardBody]' })
export class CardBody {
  readonly template = inject<TemplateRef<unknown>>(TemplateRef);
}

/**
 * One card of a character-page section: a heading that names the question it
 * answers, an optional line of explanation, optional controls on the heading
 * row, and the body. The port of `SectionCard`
 * (`app/aurora/[id]/components/SectionCard.tsx`).
 *
 * A `collapsible` card starts shut: its heading is a disclosure button (with
 * an optional `summary` beside it) and its body, given as `qtCardBody`, is
 * made only when opened. A stat link to its anchor opens it.
 *
 * @example
 * <qt-section-card title="Facts" anchor="facts" description="The particulars.">…</qt-section-card>
 */
@Component({
  selector: 'qt-section-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet],
  // `title` is an input here, so it must not stay on the host as a tooltip.
  host: { class: 'block', '[attr.title]': 'null' },
  template: `
    <section
      [id]="anchor()"
      [attr.data-section]="anchor()"
      [attr.aria-labelledby]="headingId"
      class="qt-card qt-section-card scroll-mt-48 space-y-4"
    >
      <div class="qt-section-card-header flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 flex-1">
          <h2 [id]="headingId" class="qt-heading-4 qt-text">
            @if (collapsible()) {
              <button
                type="button"
                class="inline-flex items-center gap-2 text-left"
                [attr.aria-expanded]="expanded()"
                [attr.aria-controls]="bodyId"
                (click)="expanded.set(!expanded())"
              >
                <qt-icon [name]="expanded() ? 'chevron-down' : 'chevron-right'" class="h-4 w-4 qt-text-secondary" />
                <span>{{ title() }}</span>
                @if (summary(); as words) {
                  <span class="qt-text-label-xs font-normal">{{ words }}</span>
                }
              </button>
            } @else {
              {{ title() }}
            }
          </h2>
          @if (richDescription(); as rich) {
            <p class="qt-text-small mt-1"><ng-container [ngTemplateOutlet]="rich.template" /></p>
          } @else if (description()) {
            <p class="qt-text-small mt-1">{{ description() }}</p>
          }
        </div>
        @if (open() && actions(); as controls) {
          <div class="flex flex-shrink-0 flex-wrap items-center gap-2"><ng-container [ngTemplateOutlet]="controls.template" /></div>
        }
      </div>
      @if (!collapsible()) {
        <div class="qt-section-card-body space-y-4"><ng-content /></div>
      } @else if (open()) {
        <div [id]="bodyId" class="qt-section-card-body space-y-4">
          @if (body(); as lazy) {
            <ng-container [ngTemplateOutlet]="lazy.template" />
          }
        </div>
      }
    </section>
  `,
})
export class SectionCard {
  readonly title = input.required<string>();
  /** A plain line of explanation; for one with markup, `qtCardDescription`. */
  readonly description = input<string>();
  /**
   * The card's element id, so a stat link can scroll to it; also written as
   * `data-section` for themes. A new one is added to the hook catalogue's
   * `CHARACTER_SECTION_ANCHORS` first.
   */
  readonly anchor = input.required<CharacterSectionAnchor>();
  /** Start shut behind a disclosure heading. */
  readonly collapsible = input(false, { transform: (value: boolean | '') => value !== false });
  /** Shown beside a collapsible card's title (a count, say). */
  readonly summary = input<string>();

  protected readonly headingId = elementId('card');
  protected readonly bodyId = elementId('card-body');
  protected readonly richDescription = contentChild(CardDescription);
  protected readonly actions = contentChild(CardActions);
  protected readonly body = contentChild(CardBody);
  protected readonly expanded = signal(false);
  protected readonly open = computed(() => !this.collapsible() || this.expanded());

  constructor() {
    anchorReveal(
      () => (this.collapsible() ? this.anchor() : undefined),
      () => this.expanded.set(true),
    );
  }
}

/** Everything a card's template needs, for a component's `imports`. */
export const SECTION_CARD = [SectionCard, CardActions, CardBody, CardDescription] as const;
