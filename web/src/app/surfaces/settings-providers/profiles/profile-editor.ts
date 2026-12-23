import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { ProfileKind } from '@/lib/profiles/kinds';
import { providersLoadErrorMessage, type ApiKeyRow, type ImageProfileRow } from '@/lib/query/entity-lists';
import type { ConnectionProfile, ProviderConfig } from '@/lib/ui/profiles/connection-form';
import type { EmbeddingProfile } from '@/lib/ui/profiles/embedding-form';
import type { ImageProviderRow } from '@/lib/ui/profiles/image-form';

import {
  injectApiKeys,
  injectConnectionProfiles,
  injectEmbeddingProfiles,
  injectImageProfiles,
  injectProviders,
} from '../../../data/profiles';
import { ConnectionProfileEditor } from './connection-profile-editor';
import { EmbeddingProfileEditor } from './embedding-profile-editor';
import { ImageProfileEditor } from './image-profile-editor';

/** A row of each kind's list, as the editors read it. */
export interface ProfileRowOfKind {
  connection: ConnectionProfile;
  image: ImageProfileRow;
  embedding: EmbeddingProfile;
}

/** What the host asks an editor to open. */
export type ProfileEditorRequest = {
  [K in ProfileKind]: {
    kind: K;
    /** The stored profile to edit; null for a new one. */
    profile: ProfileRowOfKind[K] | null;
    /** A new profile's provider (a provider card's Add menu). */
    provider?: string;
  };
}[ProfileKind];

type CatalogueRow = ProviderConfig & ImageProviderRow;

const NO_PROVIDERS: CatalogueRow[] = [];
const NO_KEYS: ApiKeyRow[] = [];
const NO_ROWS: never[] = [];

/**
 * One opening of a profile editor: reads the lists the editor works from (the
 * provider catalogue, read again on every opening; the stored keys; the kind's
 * own profiles), waits until each has answered or failed, and mounts the
 * kind's editor. A providers read that failed reaches the editor as its error
 * with Retry. The port of `ProfileEditor` (`components/profiles/ProfileEditor.tsx`).
 */
@Component({
  selector: 'qt-profile-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConnectionProfileEditor, EmbeddingProfileEditor, ImageProfileEditor],
  host: { class: 'contents' },
  template: `
    @if (ready()) {
      @let asked = request();
      @switch (asked.kind) {
        @case ('connection') {
          <qt-connection-profile-editor
            [profile]="asked.profile"
            [initialProvider]="asked.provider"
            [providers]="providers()"
            [providersLoadError]="loadError()"
            [apiKeys]="apiKeys()"
            [profiles]="connection.data() ?? none"
            (providersRetried)="catalogue.refetch()"
            (saved)="saved.emit()"
            (closed)="closed.emit()"
          />
        }
        @case ('image') {
          <qt-image-profile-editor
            [profile]="asked.profile"
            [initialProvider]="asked.provider"
            [providers]="providers()"
            [providersLoadError]="loadError()"
            [apiKeys]="apiKeys()"
            [profiles]="image.data() ?? none"
            (providersRetried)="catalogue.refetch()"
            (saved)="saved.emit()"
            (closed)="closed.emit()"
          />
        }
        @case ('embedding') {
          <qt-embedding-profile-editor
            [profile]="asked.profile"
            [initialProvider]="asked.provider"
            [providers]="providers()"
            [providersLoadError]="loadError()"
            [apiKeys]="apiKeys()"
            [profiles]="embedding.data() ?? none"
            (providersRetried)="catalogue.refetch()"
            (saved)="saved.emit()"
            (closed)="closed.emit()"
          />
        }
      }
    }
  `,
})
export class ProfileEditor {
  readonly request = input.required<ProfileEditorRequest>();
  /** A profile of `request.kind` was saved. */
  readonly saved = output<void>();
  readonly closed = output<void>();

  protected readonly none = NO_ROWS;
  protected readonly catalogue = injectProviders<CatalogueRow>({ refetchOnMount: 'always' });
  private readonly keys = injectApiKeys<ApiKeyRow>();
  protected readonly connection = injectConnectionProfiles<ConnectionProfile>(() => ({ enabled: this.request().kind === 'connection' }));
  protected readonly image = injectImageProfiles<ImageProfileRow>(() => ({ enabled: this.request().kind === 'image' }));
  protected readonly embedding = injectEmbeddingProfiles<EmbeddingProfile>(() => ({ enabled: this.request().kind === 'embedding' }));

  protected readonly providers = computed(() => this.catalogue.data() ?? NO_PROVIDERS);
  protected readonly apiKeys = computed(() => this.keys.data() ?? NO_KEYS);
  protected readonly loadError = computed(() => providersLoadErrorMessage(this.catalogue.error()));

  /**
   * The editor computes what it opens with from these lists (the card's
   * provider, its only key), so it waits until each has answered or failed.
   */
  protected readonly ready = computed(
    () => !this.catalogue.isPending() && !this.keys.isPending() && !this[this.request().kind].isPending(),
  );
}
