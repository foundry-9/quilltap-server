/**
 * The tags' own styles (emoji, SVG, colours) for every tag badge in the app:
 * the port of `TagStyleProvider` and `useTagStyles`
 * (`components/providers/tag-style-provider.tsx`).
 *
 * It reads the shared tag list (`injectTags`), so a style saved in the Tags
 * settings card redraws every badge at once. One for the app, as React mounts
 * one provider at the root; `qt-tag-badge` (`ui/tag-badge.ts`) reads it.
 */

import { Injectable, computed, type Signal } from '@angular/core';

import type { TagStyleMap, TagVisualStyle } from '@/lib/schemas/types';
import { DEFAULT_TAG_STYLE, mergeWithDefaultTagStyle, toStyleMap, type StyledTag } from '@/lib/tags/styles';

import { injectInstanceReady } from './instance-ready';
import { injectTags } from './tags';

const NO_STYLES: TagStyleMap = {};

@Injectable({ providedIn: 'root' })
export class TagStyles {
  private readonly ready = injectInstanceReady();
  private readonly query = injectTags<StyledTag, TagStyleMap>(() => ({ enabled: this.ready(), select: toStyleMap }));

  /** Every tag that has a style of its own, by id. */
  readonly styles: Signal<TagStyleMap> = computed(() => this.query.data() ?? NO_STYLES);
  readonly loading: Signal<boolean> = this.query.isLoading;

  /** The tag's style over the defaults; the defaults alone for no tag. */
  styleFor(tagId?: string | null): TagVisualStyle {
    if (!tagId) return DEFAULT_TAG_STYLE;
    return mergeWithDefaultTagStyle(this.styles()[tagId]);
  }
}
