import { Injectable, computed, effect, inject, type Signal } from '@angular/core';

import type { AvatarDisplayStyle } from '@/lib/avatar-styles';
import { ApiFetchError } from '@/lib/query/fetcher';

import { injectChatSettings, injectChatSettingsMutation } from '../data/chat-settings';
import { injectInstanceReady } from '../data/instance-ready';

/**
 * The avatar display style (circular or rectangular) for the whole app: the
 * port of `AvatarDisplayProvider` (`components/providers/avatar-display-provider.tsx`)
 * and `useAvatarDisplay` (`hooks/useAvatarDisplay.ts`).
 *
 * The style is read off the shared chat-settings row (`injectChatSettings`)
 * and written through `injectChatSettingsMutation`. Because it lives in the
 * query cache, a change made anywhere (`updateAvatarDisplayStyle` here, or the
 * settings card) redraws every avatar at once; there is no private copy to
 * keep in step.
 *
 * One for the app, as React mounts one provider at the root. Read it with
 * {@link injectAvatarDisplay}.
 */
@Injectable({ providedIn: 'root' })
export class AvatarDisplay {
  // Alive at the root: on /setup and /unlock the settings route answers 503
  // or 423, so the row is read only once the instance is ready (#649).
  private readonly instanceReady = injectInstanceReady();
  private readonly settings = injectChatSettings(
    (settings) => settings.avatarDisplayStyle,
    () => ({ enabled: this.instanceReady() }),
  );
  private readonly writer = injectChatSettingsMutation();

  /** Current avatar display style. Circular until the row arrives, or when it cannot be read. */
  readonly style: Signal<AvatarDisplayStyle> = computed(() => this.settings.data() ?? 'CIRCULAR');
  /** Whether the style is still being loaded. */
  readonly loading: Signal<boolean> = computed(() => this.settings.isPending() && !this.settings.error());
  /** Error message if the read failed (an unauthenticated read is not an error). */
  readonly error: Signal<string | null> = computed(() => {
    const readError = this.settings.error();
    return readError && !(readError instanceof ApiFetchError && readError.status === 401) ? readError.message : null;
  });

  constructor() {
    // Mirror the style into the CSS variable the avatar frames read.
    effect(() => {
      const style = this.style();
      if (typeof document !== 'undefined') {
        const radius = style === 'RECTANGULAR' ? 'var(--radius-md)' : '9999px';
        document.documentElement.style.setProperty('--qt-avatar-radius', radius);
      }
    });
  }

  /** Update the avatar display style (persists to the API; rolls back on failure). */
  async updateAvatarDisplayStyle(newStyle: AvatarDisplayStyle): Promise<void> {
    await this.writer.save({ avatarDisplayStyle: newStyle }, { failure: 'Failed to update avatar display style' });
  }
}

/**
 * The current avatar display style from the user's preferences, with its
 * loading state, read error and writer. Every reader stays in step with a
 * change made anywhere. Call it in an injection context.
 */
export function injectAvatarDisplay(): AvatarDisplay {
  return inject(AvatarDisplay);
}
