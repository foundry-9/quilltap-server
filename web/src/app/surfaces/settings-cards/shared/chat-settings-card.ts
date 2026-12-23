import { Directive, computed, inject, type Signal } from '@angular/core';

import type { ConnectionProfile, ImageProfile } from '@/lib/ui/settings/chat-settings-options';

import { ChatSettingsState } from '../../settings/chat-settings-state';
import { ChatSettingsLoaded, WithChatSettings } from '../../settings/with-chat-settings';
import { ChatSettingsEdits } from './chat-settings-edits';

/**
 * What every card over the chat-settings row is given: its writer, and the
 * profile lists typed as the cards read them. A card draws itself inside
 * `qt-with-chat-settings` ({@link WITH_CHAT_SETTINGS}), which hands its
 * template the loaded row.
 */
@Directive()
export abstract class ChatSettingsCard {
  private readonly state = inject(ChatSettingsState);
  protected readonly edits = inject(ChatSettingsEdits);
  protected readonly saving = this.edits.saving;
  protected readonly loadingProfiles = this.state.loadingProfiles;
  // The rows are the list endpoints' own; the page's state names only the fields the page reads.
  protected readonly connectionProfiles = this.state.connectionProfiles as unknown as Signal<ConnectionProfile[]>;
  protected readonly imageProfiles: Signal<ImageProfile[]> = this.state.imageProfiles;
  /** The row, for what a card works out in its class; null until it has loaded. */
  protected readonly row = computed(() => this.state.settings());
}

/** The loading and failed branches, for a card's `imports`. */
export const WITH_CHAT_SETTINGS = [WithChatSettings, ChatSettingsLoaded] as const;
