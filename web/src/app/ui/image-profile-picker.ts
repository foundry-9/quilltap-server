import { ChangeDetectionStrategy, Component, booleanAttribute, computed, effect, input, output, untracked } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { isProfileUsable } from '@/lib/profiles/usability';
import { pickProfileId } from '@/lib/profiles/pick';
import type { ImageProfileRow } from '@/lib/query/entity-lists';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { findProvider } from '@/lib/ui/find-provider';
import type { ProviderKeyRow } from '@/lib/ui/keyless-providers';

import { injectProviders } from '../data/profiles';
import { ProfileOption } from './profile-option';
import { ProviderIcon } from './provider-icon';

const NO_PROFILES: ImageProfileRow[] = [];
const NO_PROVIDERS: ProviderKeyRow[] = [];

/** The list as the picker reads it: the profiles, those tagged for the given characters first. */
interface SortedImageProfiles {
  profiles?: ImageProfileRow[];
}

/**
 * Choose an image profile, or none: the port of `ImageProfilePicker`
 * (`components/image-profiles/ImageProfilePicker.tsx`), for the image
 * generator, New Chat and a character's chat defaults.
 *
 * It holds no choice of its own: `value` is the caller's, and `chosen` carries
 * the profile's id, or null for "No image generation". Below the list it shows
 * the chosen profile's provider, name and model.
 *
 * @example
 * <qt-image-profile-picker [value]="profileId()" (chosen)="profileId.set($event)" preselectDefault />
 */
@Component({
  selector: 'qt-image-profile-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProfileOption, ProviderIcon],
  host: { class: 'block' },
  template: `
    @if (loading()) {
      <div class="flex items-center gap-2 qt-text-secondary">
        <div class="h-4 w-4 animate-spin rounded-full border-2 border-ring border-r-transparent"></div>
        Loading profiles...
      </div>
    } @else {
      <div class="space-y-2">
        <select
          #choice
          aria-label="Image profile"
          class="qt-select disabled:opacity-50"
          [disabled]="disabled()"
          (change)="chosen.emit(choice.value || null)"
        >
          <option value="" [selected]="!value()">No image generation</option>
          @for (profile of profiles(); track profile.id) {
            <option
              qtProfileOption
              [profile]="profile"
              [label]="profile.name + ' (' + profile.modelName + ')' + (profile.isDefault ? ' [Default]' : '')"
              [selected]="profile.id === value()"
            ></option>
          }
        </select>

        @if (error(); as message) {
          <p class="qt-text-destructive text-sm">{{ message }}</p>
        } @else if (profiles().length === 0) {
          <p class="text-sm qt-text-secondary">No image profiles available. Create one in Settings first.</p>
        }

        @if (value() && profiles().length > 0) {
          <div class="mt-3 p-3 rounded-md border qt-bg-info/10 qt-border-info">
            @if (selected(); as profile) {
              <div class="space-y-2">
                <div class="flex items-center gap-2">
                  <qt-provider-icon [provider]="profile.provider" />
                  <div>
                    <p class="font-medium text-sm qt-text">{{ profile.name }}</p>
                    <p class="text-xs qt-text-secondary">{{ profile.modelName }}</p>
                  </div>
                </div>
              </div>
            }
          </div>
        }
      </div>
    }
  `,
})
export class ImageProfilePicker {
  /** The chosen profile's id, or null for none. */
  readonly value = input<string | null | undefined>(null);
  /** Characters whose tagged profiles the server lists first. */
  readonly characterId = input<string>();
  readonly userCharacterId = input<string>();
  readonly disabled = input(false, { transform: booleanAttribute });
  /**
   * When nothing is selected yet, select the instance's default profile once
   * the list loads (a one-off image generator). Leave off where an empty
   * value means something: "use the fallback chain" or "none".
   */
  readonly preselectDefault = input(false, { transform: booleanAttribute });

  /** A profile was chosen; null is "No image generation". */
  readonly chosen = output<string | null>();

  // The server orders the list by tag match for the given characters, so the
  // fetch is keyed on them; the key sits under `imageProfiles.all`, so a
  // profile created or deleted anywhere refreshes this picker.
  private readonly query = injectQuery(() => {
    const characterId = this.characterId();
    const userCharacterId = this.userCharacterId();
    return {
      queryKey: queryKeys.imageProfiles.sorted(characterId, userCharacterId),
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        const params = new URLSearchParams();
        if (characterId) params.set('sortByCharacter', characterId);
        if (userCharacterId) params.set('sortByUserCharacter', userCharacterId);
        const query = params.toString();
        return apiFetch<SortedImageProfiles>(`/api/v1/image-profiles${query ? `?${query}` : ''}`, { signal });
      },
    };
  });
  protected readonly profiles = computed(() => this.query.data()?.profiles ?? NO_PROFILES);
  protected readonly loading = computed(() => this.query.isLoading());
  protected readonly error = computed(() => {
    const error = this.query.error();
    return error ? error.message || 'Failed to fetch profiles' : null;
  });
  protected readonly selected = computed(() => this.profiles().find((profile) => profile.id === this.value()) ?? null);

  // Provider facts for "does this profile need a key"; until they load, every
  // provider is taken to need one.
  private readonly providers = injectProviders<ProviderKeyRow>({ staleTime: Infinity });
  private preselected = false;

  constructor() {
    effect(() => {
      if (!this.preselectDefault() || this.preselected || this.loading() || this.value()) return;
      const providers = this.providers.data() ?? NO_PROVIDERS;
      // Usable: the key the list resolved (`apiKey`, present only while its
      // row exists), or a provider that needs none.
      const fallbackId = pickProfileId(this.profiles(), {
        usable: (profile) => isProfileUsable({ apiKeyId: profile.apiKey?.id ?? null }, findProvider(providers, profile.provider)),
        lastResort: 'none',
      });
      if (!fallbackId) return;
      this.preselected = true;
      untracked(() => this.chosen.emit(fallbackId));
    });
  }
}
