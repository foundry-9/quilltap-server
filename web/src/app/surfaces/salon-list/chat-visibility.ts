import type { Signal } from '@angular/core';

import type { ConciergeState } from '@/lib/concierge/chat-override';

/** What quick-hide reads of a chat to decide whether it is hidden. */
export interface HideableChat {
  characterTags?: Array<string | null | undefined>;
  conciergeState?: ConciergeState;
}

/**
 * The part of quick-hide a chat list asks: which chats are hidden now, and
 * whether autonomous rooms were switched on. The two fields of React's
 * `useQuickHide` (`components/providers/quick-hide-provider.tsx`) the Salon
 * list reads. The lane that ports quick-hide (L7) provides it at the root;
 * with no provider nothing is hidden and autonomous rooms follow the
 * visibility default alone, which is React with quick-hide untouched.
 */
export abstract class ChatVisibility {
  /** "Show Autonomous Rooms" is on. */
  abstract readonly includeAutonomousRooms: Signal<boolean>;
  /** Whether a chat is hidden by a tag or by its Concierge state. Reads signals. */
  abstract shouldHideChat(chat: HideableChat): boolean;
}
