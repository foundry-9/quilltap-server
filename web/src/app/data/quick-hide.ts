/**
 * What quick-hide is hiding, as every list that must honour it asks: the
 * reading and switching half of React's `useQuickHide`
 * (`components/providers/quick-hide-provider.tsx`).
 *
 * This is a door, not the state itself, which is `QuickHide`
 * (`ui/quick-hide.ts`), provided by `app.config.ts`. A caller injects it with
 * `{ optional: true }`; where nobody provides it (a spec), nothing is hidden.
 *
 * @example
 * private readonly quickHide = inject(QuickHideState, { optional: true });
 * readonly visible = computed(() => this.chats().filter((chat) => !this.quickHide?.shouldHideChat(chat)));
 */

import type { Signal } from '@angular/core';

import type { ConciergeState } from '@/lib/concierge/chat-override';

/** A tag marked for the Quick-hide panel. */
export interface QuickHideTag {
  id: string;
  name: string;
}

/** What quick-hide asks about a chat. */
export interface QuickHideChat {
  /** The tags of every character in it. */
  characterTags?: readonly (string | null | undefined)[];
  conciergeState?: ConciergeState;
}

export abstract class QuickHideState {
  /** The tags marked for the panel. */
  abstract readonly quickHideTags: Signal<readonly QuickHideTag[]>;
  abstract readonly hiddenTagIds: Signal<ReadonlySet<string>>;
  abstract readonly hideDangerousChats: Signal<boolean>;
  abstract readonly includeAutonomousRooms: Signal<boolean>;
  abstract readonly hideSalonImages: Signal<boolean>;
  /** The tag list is still being read. */
  abstract readonly loading: Signal<boolean>;

  abstract toggleTag(tagId: string): void;
  abstract toggleHideDangerousChats(): void;
  abstract toggleIncludeAutonomousRooms(): void;
  abstract toggleHideSalonImages(): void;

  /** Whether any of these tags is hidden. Reads signals, so a `computed` that calls it follows a switch. */
  abstract shouldHideByIds(tagIds?: readonly (string | null | undefined)[]): boolean;
  /** The one quick-hide rule for a chat: its characters' tags, and "Dangerous Chats". Reads signals. */
  abstract shouldHideChat(chat: QuickHideChat): boolean;
}
