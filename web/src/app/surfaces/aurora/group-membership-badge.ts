import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { GroupBadge } from '@/lib/groups/group-badge.types';

import { Glyph } from '../../ui/glyph';
import { Tooltip, TooltipContent } from '../../ui/tooltip';

/**
 * The one badge for a character's membership in a group: a pill with the
 * group's glyph on a swatch of its colour, then its name. The port of
 * `GroupMembershipBadge` (`components/characters/GroupMembershipBadge.tsx`).
 * Its tooltip carries the name, an excerpt of the description and an optional
 * note; it never sets a native `title`. The character page's header and
 * Home's portrait card embed it.
 *
 * @example
 * <qt-group-membership-badge [group]="group" [href]="'/aurora/groups/' + group.id" />
 */
@Component({
  selector: 'qt-group-membership-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, NgTemplateOutlet, Tooltip, TooltipContent],
  host: { class: 'contents' },
  template: `
    <ng-template #inner>
      <!-- The swatch reads its colour from one variable, so a theme keeps the lever. -->
      <span class="qt-group-badge-swatch" [style.--qt-group-color]="group().color || null" aria-hidden="true"
        ><qt-glyph [svg]="group().iconSvg" [emoji]="group().icon" size="inherit"
      /></span>
      <span class="qt-group-badge-name">{{ group().name }}</span>
    </ng-template>

    <qt-tooltip>
      @if (href(); as address) {
        <a [href]="address" class="qt-group-badge" [attr.data-group-id]="group().id"
          ><ng-container [ngTemplateOutlet]="inner"
        /></a>
      } @else {
        <span class="qt-group-badge" [attr.data-group-id]="group().id"><ng-container [ngTemplateOutlet]="inner" /></span>
      }
      <ng-template qtTooltipContent>
        <span class="qt-tooltip-body">
          <span class="qt-tooltip-title block">{{ group().name }}</span>
          @if (description(); as words) {
            <span class="block">{{ words }}</span>
          }
          @if (note(); as words) {
            <span class="qt-tooltip-hint block">{{ words }}</span>
          }
        </span>
      </ng-template>
    </qt-tooltip>
  `,
})
export class GroupMembershipBadge {
  readonly group = input.required<GroupBadge>();
  /** Where the badge leads; a plain span without one. */
  readonly href = input<string>();
  /** An optional last line of the tooltip. */
  readonly note = input<string>();

  protected readonly description = computed(() => this.group().description?.trim());
}
