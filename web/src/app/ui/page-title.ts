import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Directive, computed, input } from '@angular/core';

import { DEFAULT_TAB_META, TITLE_SEPARATOR } from '@/lib/workspace/tab-meta';
import type { TabKind } from '@/lib/workspace/types';

import { HelpTopicButton } from './help-topic-button';

/** Marks what is drawn before the label, inside the heading (an icon): `<qt-icon qtPageTitleLeading … />`. */
@Directive({ selector: '[qtPageTitleLeading]' })
export class PageTitleLeading {}

/**
 * A destination's page heading, read from the label table: the port of
 * `PageTitle` (`components/layout/PageTitle.tsx`).
 *
 * The heading says what the rail row and the tab say: the plain label, then,
 * where the destination is a house feature, its house name in a quieter span
 * ("Settings · The Foundry"). The words live in `DEFAULT_TAB_META`
 * (`lib/workspace/tab-meta.ts`); a page never writes its own.
 *
 * When the row names a help page (`help`), a help button sits beside the
 * heading, not inside it, so the heading's accessible name stays the label.
 *
 * It draws the heading only: the browser's title is the workspace's to write.
 *
 * @example
 * <qt-page-title kind="settings" headingClass="qt-heading-1" />
 */
@Component({
  selector: 'qt-page-title',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HelpTopicButton, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #heading>
      <h1 [class]="headingClass()">
        <ng-content select="[qtPageTitleLeading]" />{{ meta().label }}@if (house(); as houseName) {<ng-container>{{ gap }}</ng-container><span class="qt-page-title-house">{{ houseName }}</span>}
      </h1>
    </ng-template>
    @if (meta().help; as help) {
      <!-- min-w-0 lets a long heading wrap beside the button on a narrow screen
           instead of pushing it past the edge. -->
      <div class="flex items-center gap-2 min-w-0">
        <ng-container [ngTemplateOutlet]="heading" />
        <qt-help-topic-button [slug]="help" [topic]="meta().label" />
      </div>
    } @else {
      <ng-container [ngTemplateOutlet]="heading" />
    }
  `,
})
export class PageTitle {
  /** The destination whose label this heading shows. */
  readonly kind = input.required<TabKind>();
  /** The page's own heading class (`qt-heading-1`, `qt-page-title`, …). */
  readonly headingClass = input('');

  protected readonly meta = computed(() => DEFAULT_TAB_META[this.kind()]);
  /** The house name with its separator ("· The Foundry"), or nothing. */
  protected readonly house = computed(() => {
    const houseName = this.meta().houseName;
    return houseName ? `${TITLE_SEPARATOR.trimStart()}${houseName}` : '';
  });
  /** The one space between the label and the house name. */
  protected readonly gap = ' ';
}
