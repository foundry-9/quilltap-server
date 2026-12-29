import { Injectable, inject, type Signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import {
  DEFAULT_AGENT_MODE_SETTINGS,
  DEFAULT_ANSWER_CONFIRMATION_SETTINGS,
  DEFAULT_CONCIERGE_SETTINGS,
  DEFAULT_CONTEXT_COMPRESSION_SETTINGS,
  DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS,
  DEFAULT_LLM_LOGGING_SETTINGS,
  DEFAULT_MEMORY_CASCADE_PREFERENCES,
  DEFAULT_SMART_TYPOGRAPHY_SETTINGS,
  DEFAULT_STORY_BACKGROUNDS_SETTINGS,
  DEFAULT_THINKING_DISPLAY_SETTINGS,
  DEFAULT_TOKEN_DISPLAY_SETTINGS,
  DEFAULT_WARDROBE_IMAGE_SETTINGS,
  type ChatSettings,
  type ConciergeSettingsUpdate,
} from '@/lib/ui/settings/chat-settings-options';

import { injectChatSettingsMutation, readChatSettings, type ChatSettingsPatch } from '../../../data/chat-settings';

/** What a card says when a key could not be saved and the server gave no sentence of its own. */
const FAILURES = {
  avatarDisplayMode: 'Failed to update avatar display mode',
  avatarDisplayStyle: 'Failed to update avatar display style',
  cheapLLMSettings: 'Failed to update cheap LLM settings',
  imageDescriptionProfileId: 'Failed to update image description profile',
  memoryCascadePreferences: 'Failed to update memory cascade preferences',
  tokenDisplaySettings: 'Failed to update token display settings',
  contextCompressionSettings: 'Failed to update context compression settings',
  llmLoggingSettings: 'Failed to update LLM logging settings',
  autoDetectRng: 'Failed to update auto-detect RNG setting',
  customTools: 'Failed to update custom tools setting',
  customToolTriggers: 'Failed to update trigger phrase setting',
  customToolIntervention: 'Failed to update roll intervention setting',
  compositionModeDefault: 'Failed to update composition mode default',
  composerSpellcheck: 'Failed to update composer spellcheck setting',
  composerEmoji: 'Failed to update composer emoji setting',
  composerUnicode: 'Failed to update composer unicode setting',
  composerSlashCommands: 'Failed to update composer slash-commands setting',
  composerDocReferences: 'Failed to update composer document-references setting',
  impersonationVoiceMode: 'Failed to update impersonated-line voice setting',
  autoScrollOnResponseComplete: 'Failed to update auto-scroll setting',
  textReplacementsEnabled: 'Failed to update text-replacements setting',
  agentModeSettings: 'Failed to update agent mode settings',
  storyBackgroundsSettings: 'Failed to update story backgrounds settings',
  wardrobeImageSettings: 'Failed to update wardrobe image settings',
  dynamicBackgrounds: 'Failed to update dynamic backgrounds settings',
  timezone: 'Failed to update timezone',
  autonomousRoomSettings: 'Failed to update autonomous-room settings',
  thinkingDisplay: 'Failed to update thinking-display settings',
  answerConfirmationSettings: 'Failed to update answer-confirmation settings',
  smartTypographySettings: 'Failed to update smart typography settings',
} as const satisfies Partial<Record<keyof ChatSettings, string>>;

type EditableKey = keyof typeof FAILURES;
/** The editable keys that hold an object. */
type NestedKey = {
  [K in EditableKey]: NonNullable<ChatSettings[K]> extends object ? K : never;
}[EditableKey];

/** What the page shows beneath a nested object the row does not hold. Never sent. */
const DEFAULTS: { [K in NestedKey]?: NonNullable<ChatSettings[K]> } = {
  memoryCascadePreferences: DEFAULT_MEMORY_CASCADE_PREFERENCES,
  tokenDisplaySettings: DEFAULT_TOKEN_DISPLAY_SETTINGS,
  contextCompressionSettings: DEFAULT_CONTEXT_COMPRESSION_SETTINGS,
  llmLoggingSettings: DEFAULT_LLM_LOGGING_SETTINGS,
  agentModeSettings: DEFAULT_AGENT_MODE_SETTINGS,
  storyBackgroundsSettings: DEFAULT_STORY_BACKGROUNDS_SETTINGS,
  wardrobeImageSettings: DEFAULT_WARDROBE_IMAGE_SETTINGS,
  dynamicBackgrounds: DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS,
  thinkingDisplay: DEFAULT_THINKING_DISPLAY_SETTINGS,
  answerConfirmationSettings: DEFAULT_ANSWER_CONFIRMATION_SETTINGS,
  smartTypographySettings: DEFAULT_SMART_TYPOGRAPHY_SETTINGS,
};

/**
 * The writing half of the chat settings: every card's way of saving to the
 * chat-settings row. `ChatSettingsState` is the reading half.
 *
 * `set` writes one top-level key; `merge` sends the changed fields of a nested
 * object and nothing else of it, so a change made from an old copy, or beside
 * another window's, leaves the other fields alone (S2.P25, L366). The optimistic
 * write, the rollback and the report of a failure are
 * `injectChatSettingsMutation`'s. One writer serves the page, so every card's
 * controls rest while any of them saves.
 */
@Injectable({ providedIn: 'root' })
export class ChatSettingsEdits {
  private readonly queryClient = inject(QueryClient);
  private readonly writer = injectChatSettingsMutation();

  readonly saving: Signal<boolean> = this.writer.saving;

  /** Write one top-level key. */
  async set<K extends EditableKey>(key: K, value: ChatSettings[K]): Promise<void> {
    await this.write({ [key]: value } as ChatSettingsPatch, FAILURES[key]);
  }

  /** Send the changed fields of a nested object. */
  async merge<K extends NestedKey>(key: K, updates: Partial<NonNullable<ChatSettings[K]>>): Promise<boolean> {
    return this.write({ [key]: updates } as ChatSettingsPatch, FAILURES[key], { [key]: DEFAULTS[key] } as ChatSettingsPatch);
  }

  /** The changed fields of the Concierge's settings, in the two objects inside them too. */
  async concierge(updates: ConciergeSettingsUpdate): Promise<void> {
    await this.write({ conciergeSettings: updates }, "Failed to update the Concierge's settings", {
      conciergeSettings: DEFAULT_CONCIERGE_SETTINGS,
    });
  }

  /**
   * Smart typography. Stored messages arrive with the server's rendered HTML,
   * so a cached conversation would keep its old quotes until something else
   * refetched it: turning the quotes on or off drops those cached renders.
   */
  async smartTypography(updates: Partial<NonNullable<ChatSettings['smartTypographySettings']>>): Promise<void> {
    const saved = await this.merge('smartTypographySettings', updates);
    if (saved) await this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.all });
  }

  /** Save a patch once the row has loaded: until then a card has nothing of the person's to change. */
  private async write(patch: ChatSettingsPatch, failure: string, defaults?: ChatSettingsPatch): Promise<boolean> {
    if (!readChatSettings(this.queryClient)) return false;
    return this.writer.save(patch, { failure, defaults });
  }
}
