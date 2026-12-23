import { Injectable, Injector, inject, runInInjectionContext, untracked, type WritableSignal } from '@angular/core';

import type { LibraryLayout } from '@/lib/library/views';
import type { PersistentStateCodec } from '@/lib/ui/persistent-state';

import { persistentState } from '../../ui/persistent-state';

/** Not chosen yet is stored as nothing, so each view keeps its own default. */
const layoutCodec: PersistentStateCodec<LibraryLayout | null> = {
  parse: (raw) => (raw === 'list' || raw === 'grid' ? raw : undefined),
  serialize: (layout) => layout ?? '',
};

/**
 * The person's list-or-tiles choice for a Library view, kept under the view's
 * `layoutKey`: the port of `components/library/layout-memory.ts`. One signal
 * per key for the whole page, so every open browser on the key follows a
 * change made in any of them. Null until a layout is chosen: the view's
 * default then stands.
 */
@Injectable({ providedIn: 'root' })
export class LayoutMemory {
  private readonly injector = inject(Injector);
  private readonly layouts = new Map<string, WritableSignal<LibraryLayout | null>>();

  for(key: string): WritableSignal<LibraryLayout | null> {
    let layout = this.layouts.get(key);
    if (!layout) {
      // First asked for inside a `computed`, where an effect may not be made.
      layout = untracked(() => runInInjectionContext(this.injector, () => persistentState<LibraryLayout | null>(key, null, layoutCodec)));
      this.layouts.set(key, layout);
    }
    return layout;
  }
}
