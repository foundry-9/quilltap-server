import { Directive, computed, input } from '@angular/core';

import { NO_KEYLESS, keylessProviderNames, type ProviderKeyRow } from '@/lib/ui/keyless-providers';

import { injectProviders } from '../data/profiles';

/** The profile fields an option reads. */
export interface ProfileOptionProfile {
  id: string;
  name: string;
  provider: string;
  modelName: string;
  apiKey?: unknown;
}

/**
 * One `<option>` for a profile picker (connection or image profile), with the
 * "⚠️ No API Key" warning when, and only when, the profile has no key and its
 * provider requires one (`providerRequiresApiKey`, the same rule the profile
 * cards use). A provider the list does not know (not loaded yet, or a plugin
 * gone) is treated as requiring one. The port of `ProfileOption`
 * (`components/ui/ProfileOption.tsx`).
 *
 * A `<select>` takes only `<option>` children, so this is a directive on the
 * option itself rather than an element of its own: it writes the option's
 * text, and the option's value is the profile's id.
 *
 * @example
 * <select class="qt-select" aria-label="Profile">
 *   @for (profile of profiles(); track profile.id) {
 *     <option qtProfileOption [profile]="profile"></option>
 *   }
 * </select>
 */
@Directive({
  selector: '[qtProfileOption]',
  host: { '[attr.value]': 'profile().id', '[textContent]': 'text()' },
})
export class ProfileOption {
  readonly profile = input.required<ProfileOptionProfile>();
  /** The visible text before the warning. Default: `Name (PROVIDER • model)`. */
  readonly label = input<string>();

  // The provider list never goes stale on its own, so every option on the
  // page shares the one fetch.
  private readonly keyless = injectProviders<ProviderKeyRow, Set<string>>({
    select: keylessProviderNames,
    staleTime: Infinity,
  });

  private readonly missingKey = computed(() => {
    const profile = this.profile();
    return !profile.apiKey && !(this.keyless.data() ?? NO_KEYLESS).has(profile.provider);
  });

  protected readonly text = computed(() => {
    const profile = this.profile();
    const text = this.label() ?? `${profile.name} (${profile.provider} • ${profile.modelName})`;
    return text + (this.missingKey() ? ' ⚠️ No API Key' : '');
  });
}
