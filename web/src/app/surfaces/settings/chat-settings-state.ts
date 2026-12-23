import { Injectable, computed, type Signal } from '@angular/core';

import { apiErrorMessage } from '@/lib/query/fetcher';
import type { ImageProfileRow } from '@/lib/query/entity-lists';

import { injectChatSettings, type ChatSettings } from '../../data/chat-settings';
import { injectConnectionProfiles, injectEmbeddingProfiles, injectImageProfiles } from '../../data/profiles';

/** A connection profile, as far as the page itself reads one. */
export interface SettingsProfileRow {
  id: string;
  name: string;
  provider: string;
  apiKeyId?: string | null;
}

/**
 * What the page and its cards read of the chat-settings row and the three
 * profile lists: the reading half of React's `ChatSettingsProvider` and
 * `useChatSettings` (`components/settings/chat-settings/`), provided once by
 * the Settings page. The setters belong to the cards (lane L23), which write
 * through `injectChatSettingsMutation`; every reader sees a write at once,
 * because all of this is the shared cache.
 *
 * A card that shows the row draws itself inside `qt-with-chat-settings`,
 * which holds the loading and failed branches.
 */
@Injectable()
export class ChatSettingsState {
  private readonly row = injectChatSettings();
  private readonly connection = injectConnectionProfiles<SettingsProfileRow>();
  private readonly image = injectImageProfiles<ImageProfileRow>();
  private readonly embedding = injectEmbeddingProfiles<SettingsProfileRow>();

  readonly settings: Signal<ChatSettings | null> = computed(() => this.row.data() ?? null);
  readonly loading: Signal<boolean> = this.row.isLoading;
  readonly connectionProfiles: Signal<SettingsProfileRow[]> = computed(() => this.connection.data() ?? []);
  readonly imageProfiles: Signal<ImageProfileRow[]> = computed(() => this.image.data() ?? []);
  readonly embeddingProfiles: Signal<SettingsProfileRow[]> = computed(() => this.embedding.data() ?? []);
  /**
   * True until all three profile lists have settled. Pending, not "no data": a
   * list that failed has settled, and must not hold every picker in its
   * loading state forever (#293).
   */
  readonly loadingProfiles: Signal<boolean> = computed(
    () => this.connection.isPending() || this.embedding.isPending() || this.image.isPending(),
  );
  /** What failed, when one of the profile lists could not load (#293). */
  readonly profilesError: Signal<string | null> = computed(() => {
    const failures = [
      this.connection.error() && apiErrorMessage(this.connection.error(), 'Connection profiles could not be loaded'),
      this.embedding.error() && apiErrorMessage(this.embedding.error(), 'Embedding profiles could not be loaded'),
      this.image.error() && apiErrorMessage(this.image.error(), 'Image profiles could not be loaded'),
    ].filter((message): message is string => !!message);
    return failures.length > 0 ? failures.join(' · ') : null;
  });
}
