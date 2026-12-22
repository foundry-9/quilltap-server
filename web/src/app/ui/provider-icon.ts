import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { DomSanitizer } from '@angular/platform-browser';

import { findProvider } from '@/lib/ui/find-provider';
import { EMPTY_PROVIDERS, isDrawable, mapProviders, type ProviderInfo, type ProviderMark } from '@/lib/ui/provider-mark';

import { injectProviders } from '../data/profiles';

export type { PluginIconData } from '@/lib/ui/provider-mark';

/**
 * The catalogue's facts for one provider name, a legacy name resolved to its
 * plugin (`GOOGLE_IMAGEN` → Google). A name no plugin serves (a removed
 * plugin, the list still loading) keeps the raw name as its label and the
 * first three letters as its abbreviation.
 *
 * The list is a narrowing `select` over the shared providers list
 * (`injectProviders`); it never goes stale on its own, so it is fetched once
 * and shared everywhere. Call it in an injection context.
 */
function injectProviderMark(provider: () => string) {
  const providers = injectProviders<Record<string, unknown>, ProviderInfo[]>({
    select: mapProviders,
    staleTime: Infinity,
  });
  return computed<ProviderMark>(() => {
    const name = provider();
    const entry = findProvider(providers.data() ?? EMPTY_PROVIDERS, name);
    if (!entry) {
      return { label: name, abbreviation: name.slice(0, 3).toUpperCase(), icon: null };
    }
    return {
      label: entry.displayName || name,
      abbreviation: entry.abbreviation || name.slice(0, 3).toUpperCase(),
      icon: isDrawable(entry.icon) ? entry.icon : null,
    };
  });
}

/**
 * The provider's mark: the plugin's icon, or, without one, the plugin's
 * abbreviation on a neutral `qt-badge-secondary` tile. The port of
 * `ProviderIcon` (`components/providers/ProviderIcon.tsx`), the one provider
 * badge (profile-kernel spec §5.6).
 *
 * It takes a provider name and reads everything else from the plugin
 * catalogue (`GET /api/v1/providers`): the plugin's `icon`, its
 * `abbreviation` and its `displayName`. The host keeps no per-provider table
 * of colours, labels or abbreviations.
 *
 * The mark is an image named with the provider's display name, unless it is
 * `decorative`: hidden because the name is already written beside it.
 *
 * @example
 * <qt-provider-icon provider="OPENAI" markClass="h-4 w-4" />
 */
@Component({
  selector: 'qt-provider-icon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @let drawn = mark();
    @if (drawn.icon; as icon) {
      @if (icon.svg) {
        <!-- The plugin's own SVG markup, from an installed plugin's code. -->
        <span
          class="qt-provider-icon"
          [class]="markClass()"
          [attr.data-provider-icon]="provider()"
          [attr.role]="decorative() ? null : 'img'"
          [attr.aria-label]="decorative() ? null : drawn.label"
          [attr.aria-hidden]="decorative() ? 'true' : null"
          [innerHTML]="pluginSvg()"
        ></span>
      } @else {
        <svg
          class="qt-provider-icon"
          [class]="markClass()"
          [attr.data-provider-icon]="provider()"
          [attr.viewBox]="icon.viewBox"
          fill="currentColor"
          xmlns="http://www.w3.org/2000/svg"
          focusable="false"
          [attr.role]="decorative() ? null : 'img'"
          [attr.aria-label]="decorative() ? null : drawn.label"
          [attr.aria-hidden]="decorative() ? 'true' : null"
        >
          @for (circle of icon.circles; track $index) {
            <circle
              [attr.cx]="circle.cx"
              [attr.cy]="circle.cy"
              [attr.r]="circle.r"
              [attr.fill]="circle.fill"
              [attr.stroke]="circle.stroke"
              [attr.stroke-width]="circle.strokeWidth"
              [attr.opacity]="circle.opacity"
            />
          }
          @for (path of icon.paths; track $index) {
            <path
              [attr.d]="path.d"
              [attr.fill]="path.fill"
              [attr.stroke]="path.stroke"
              [attr.stroke-width]="path.strokeWidth"
              [attr.opacity]="path.opacity"
              [attr.fill-rule]="path.fillRule"
            />
          }
          @if (icon.text; as text) {
            <text
              [attr.x]="text.x || '50%'"
              [attr.y]="text.y || '50%'"
              text-anchor="middle"
              dominant-baseline="middle"
              [attr.fill]="text.fill || 'white'"
              [attr.font-size]="text.fontSize || '10'"
              [attr.font-weight]="text.fontWeight || 'bold'"
              font-family="system-ui, -apple-system, sans-serif"
            >
              {{ text.content }}
            </text>
          }
        </svg>
      }
    } @else {
      <span
        class="qt-badge-secondary qt-provider-icon qt-provider-icon-tile"
        [class]="markClass()"
        [attr.data-provider-icon]="provider()"
        [attr.title]="decorative() ? null : drawn.label"
        [attr.role]="decorative() ? null : 'img'"
        [attr.aria-label]="decorative() ? null : drawn.label"
        [attr.aria-hidden]="decorative() ? 'true' : null"
      >
        <svg class="qt-provider-icon-tile-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
          <text
            x="50%"
            y="50%"
            text-anchor="middle"
            dominant-baseline="central"
            fill="currentColor"
            [attr.font-size]="drawn.abbreviation.length > 3 ? '8' : '10'"
            font-weight="bold"
            font-family="system-ui, -apple-system, sans-serif"
          >
            {{ drawn.abbreviation }}
          </text>
        </svg>
      </span>
    }
  `,
})
export class ProviderIcon {
  /** The provider name a profile or key stores (e.g. `OPENAI`). */
  readonly provider = input.required<string>();
  /** Size classes for the mark; the default is `qt-provider-icon`'s own 1.25rem square. */
  readonly markClass = input('');
  /**
   * Hide the mark from assistive technology because the provider's name is
   * already written beside it. Otherwise the mark is an image named with the
   * provider's display name.
   */
  readonly decorative = input(false);

  protected readonly mark = injectProviderMark(() => this.provider());

  private readonly sanitizer = inject(DomSanitizer);

  /**
   * A plugin's raw `<svg>` markup, drawn as it is. It comes from an installed
   * plugin's code, which already runs with the app's trust, and Angular's
   * sanitiser would otherwise strip the whole element.
   */
  protected readonly pluginSvg = computed(() => {
    const svg = this.mark().icon?.svg;
    return svg ? this.sanitizer.bypassSecurityTrustHtml(svg) : null;
  });
}

/**
 * The provider pill: the mark and the plugin's display name on a neutral
 * badge. Its accessible name is the display name it shows. The port of
 * `ProviderBadge` (`components/providers/ProviderIcon.tsx`).
 *
 * @example
 * <qt-provider-badge provider="OPENAI" />
 */
@Component({
  selector: 'qt-provider-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProviderIcon],
  host: { class: 'contents' },
  template: `<span class="qt-badge-secondary qt-provider-badge" [attr.data-provider-badge]="provider()"
    ><qt-provider-icon [provider]="provider()" markClass="qt-provider-badge-icon" [decorative]="true" />{{ mark().label }}</span
  >`,
})
export class ProviderBadge {
  /** The provider name a profile or key stores (e.g. `OPENAI`). */
  readonly provider = input.required<string>();

  protected readonly mark = injectProviderMark(() => this.provider());
}
