import { InjectionToken, inject } from '@angular/core';

import { QuickHideState } from '../data/quick-hide';

/**
 * Whether quick-hide hides something that carries these tags: the
 * `shouldHideByIds` of React's `useQuickHide`
 * (`components/providers/quick-hide-provider.tsx`). A list asks it for every
 * row, inside a `computed`, so the answer follows the menu.
 *
 * It is `QuickHideState`'s rule (`data/quick-hide.ts`). Nothing is hidden until
 * the quick-hide lane (L7) provides that state at the root.
 */
export type HidesByTags = (tagIds?: ReadonlyArray<string | null | undefined>) => boolean;

export const HIDES_BY_TAGS = new InjectionToken<HidesByTags>('qt quick-hide by tags', {
  providedIn: 'root',
  factory: () => {
    const state = inject(QuickHideState, { optional: true });
    return (tagIds) => state?.shouldHideByIds(tagIds) ?? false;
  },
});
