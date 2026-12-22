import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, booleanAttribute, computed, contentChild, input } from '@angular/core';

import { ProviderIcon } from './provider-icon';
import { Tooltip, TooltipContent } from './tooltip';

const SIZE_CONFIG = {
  xs: { icon: 'h-3 w-3', text: 'text-[10px]' },
  sm: { icon: 'h-3.5 w-3.5', text: 'text-xs' },
} as const;

/**
 * Reusable badge showing a provider icon and model name: the port of
 * `ProviderModelBadge` (`components/ui/ProviderModelBadge.tsx`).
 * Draws nothing when `provider` is empty (old messages, the user's own
 * messages).
 *
 * By default the badge carries a native `title` ("provider: model", or the
 * `title` given). Give it a Quilltap tooltip instead with `tooltip` (plain
 * words) or an `<ng-template qtTooltipContent>` inside it (a structured one);
 * the badge then sets no native `title`.
 *
 * @example
 * <qt-provider-model-badge [provider]="profile.provider" [modelName]="profile.modelName" />
 * <qt-provider-model-badge [provider]="profile.provider" [modelName]="profile.modelName" size="sm" wrap>
 *   <ng-template qtTooltipContent>
 *     <span class="qt-tooltip-body">…</span>
 *   </ng-template>
 * </qt-provider-model-badge>
 */
@Component({
  selector: 'qt-provider-model-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, ProviderIcon, Tooltip, TooltipContent],
  // `title` is an input here and belongs on the badge inside, so a caller's
  // plain attribute must not stay on the host as a second native tooltip.
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    <ng-template #badge>
      @if (provider(); as name) {
        @if (wrap()) {
          <span class="qt-model-badge-wrap qt-text-secondary" [class]="sizes().text" [attr.title]="nativeTitle()">
            <qt-provider-icon [provider]="name" [markClass]="sizes().icon + ' shrink-0'" />
            @if (modelName(); as model) {
              <span class="qt-model-badge-wrap-name">{{ model }}</span>
            }
          </span>
        } @else {
          <span class="inline-flex items-center gap-1 qt-text-secondary" [class]="sizes().text" [attr.title]="nativeTitle()">
            <qt-provider-icon [provider]="name" [markClass]="sizes().icon" />
            @if (modelName(); as model) {
              <span class="truncate max-w-[8rem]">{{ model }}</span>
            }
          </span>
        }
      }
    </ng-template>

    @if (provider()) {
      @if (hasTooltip()) {
        <qt-tooltip [content]="tooltip()" [class.qt-model-badge-wrap-anchor]="wrap()">
          <ng-container [ngTemplateOutlet]="badge" />
          @if (tooltipContent(); as structured) {
            <ng-template qtTooltipContent><ng-container [ngTemplateOutlet]="structured.template" /></ng-template>
          }
        </qt-tooltip>
      } @else {
        <ng-container [ngTemplateOutlet]="badge" />
      }
    }
  `,
})
export class ProviderModelBadge {
  /** Provider name (e.g. 'openai', 'anthropic'). */
  readonly provider = input<string | null>();
  /** Model name to display (e.g. 'gpt-4o', 'claude-sonnet-4-20250514'). */
  readonly modelName = input<string | null>();
  /** Badge size: 'xs' for under chat avatars, 'sm' for sidebar/cards. */
  readonly size = input<'xs' | 'sm'>('xs');
  /** Optional native-tooltip override (defaults to "provider: modelName"); ignored with a Quilltap tooltip. */
  readonly title = input<string>();
  /**
   * A full-width row whose name wraps (at most two lines) instead of being cut
   * off at a fixed width: for a card with room to read it in full.
   */
  readonly wrap = input(false, { transform: booleanAttribute });
  /**
   * Plain words for a Quilltap tooltip on the badge. A structured one is an
   * `<ng-template qtTooltipContent>` inside the badge. With either, the badge
   * sets no native `title`; with neither, the native one is kept.
   */
  readonly tooltip = input<string>();

  protected readonly tooltipContent = contentChild(TooltipContent);
  protected readonly hasTooltip = computed(() => !!this.tooltip() || this.tooltipContent() !== undefined);
  protected readonly sizes = computed(() => SIZE_CONFIG[this.size()]);
  protected readonly nativeTitle = computed(() =>
    this.hasTooltip() ? null : this.title() || `${this.provider()}: ${this.modelName() || 'unknown'}`,
  );
}
