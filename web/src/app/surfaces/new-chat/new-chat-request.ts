import type { Signal } from '@angular/core';

import type { ConciergeState } from '@/lib/concierge/chat-override';
import type { TimestampConfig } from '@/lib/schemas/settings.types';
import type { NewChatOptions as NewChatFormOptions } from '@/lib/ui/new-chat/new-chat-form';

/** What the New Chat dialog may be opened with: React's `NewChatModalOptions` (`components/providers/new-chat-provider.tsx`). */
export interface NewChatDialogOptions {
  /** The character to start with. */
  characterId?: string;
  /** Their name, for the title. */
  characterName?: string;
  projectId?: string;
  /** "Change of venue": the new chat continues this one, whose tail the server replays into it. */
  continuationFromChatId?: string;
  /** A continuation's LLM characters. */
  initialSelectedCharacterIds?: string[];
  /** The characters the operator played in the source chat, ticked. */
  initialUserCharacterIds?: string[];
  /** The source chat's choices, carried over as the operator's own. */
  initialImageProfileId?: string | null;
  initialAvatarGenerationEnabled?: boolean;
  initialTimestampConfig?: TimestampConfig | null;
  initialConciergeState?: ConciergeState | null;
  /** Open to make an autonomous room. */
  autonomous?: boolean;
}

/** What the open dialog was asked for, and how it is put away. Provided around the dialog by whoever mounts it. */
export abstract class NewChatRequest {
  /** What the form starts from. */
  abstract readonly options: Signal<NewChatFormOptions>;
  /** The name for the title of a chat with one character. */
  abstract readonly characterName: Signal<string>;
  abstract close(): void;
}

/** The dialog's options as the form reads them. A continuation brings its own cast, so it has no one seed character. */
export function toFormOptions(options: NewChatDialogOptions): NewChatFormOptions {
  const { characterId, characterName: _name, autonomous, ...rest } = options;
  return {
    ...rest,
    initialCharacterId: options.continuationFromChatId ? undefined : characterId || undefined,
    initialAutonomous: autonomous,
  };
}
