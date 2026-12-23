import { Injectable, computed, effect, untracked, type Signal } from '@angular/core';

import {
  QUICK_HIDE_AUTONOMOUS_KEY,
  QUICK_HIDE_DANGER_KEY,
  QUICK_HIDE_SALON_IMAGES_KEY,
  QUICK_HIDE_TAGS_KEY,
  isChatHidden,
  isHiddenByTags,
  pruneHiddenTags,
  tagIdSetCodec,
  toQuickHideTags,
} from '@/lib/ui/quick-hide';

import { injectInstanceReady } from '../data/instance-ready';
import { QuickHideState, type QuickHideChat, type QuickHideTag } from '../data/quick-hide';
import { injectTags } from '../data/tags';
import { booleanCodec, persistentState } from './persistent-state';

const NO_TAGS: readonly QuickHideTag[] = [];

interface TagRow {
  id: string;
  name: string;
  quickHide?: boolean;
}

/**
 * What quick-hide hides: the port of `QuickHideProvider`
 * (`components/providers/quick-hide-provider.tsx`), with its keys in the
 * browser, so either UI finds the choices the other left.
 *
 * There is one for the whole app. `app.config.ts` provides it for each door
 * that asks for a part of it: {@link QuickHideState} (Home, a project's page,
 * the Salon, and every list that asks by tag through `HIDES_BY_TAGS`), the
 * Salon list's `ChatVisibility`, and the rail's `QuickHideDoor`.
 */
@Injectable({ providedIn: 'root' })
export class QuickHide extends QuickHideState {
  private readonly ready = injectInstanceReady();
  private readonly tags = injectTags<TagRow, QuickHideTag[]>(() => ({ enabled: this.ready(), select: toQuickHideTags }));

  private readonly hidden = persistentState<Set<string>>(QUICK_HIDE_TAGS_KEY, new Set(), tagIdSetCodec);
  private readonly dangerous = persistentState(QUICK_HIDE_DANGER_KEY, false, booleanCodec);
  private readonly autonomous = persistentState(QUICK_HIDE_AUTONOMOUS_KEY, false, booleanCodec);
  private readonly images = persistentState(QUICK_HIDE_SALON_IMAGES_KEY, false, booleanCodec);

  readonly quickHideTags = computed<readonly QuickHideTag[]>(() => this.tags.data() ?? NO_TAGS);
  readonly hiddenTagIds: Signal<ReadonlySet<string>> = this.hidden.asReadonly();
  readonly hideDangerousChats = this.dangerous.asReadonly();
  readonly includeAutonomousRooms = this.autonomous.asReadonly();
  readonly hideSalonImages = this.images.asReadonly();
  readonly loading = computed(() => this.tags.isLoading());
  /** Something is hidden now. Showing autonomous rooms adds to a list, so it does not count. */
  readonly hasAnyHidden = computed(() => this.hidden().size > 0 || this.dangerous() || this.images());

  constructor() {
    super();
    effect(() => {
      const error = this.tags.error();
      if (error) console.warn('Unable to load quick-hide tags', { error: error.message });
    });
    // A hidden tag that is no longer a quick-hide tag stops hiding anything.
    effect(() => {
      const menu = this.tags.data();
      if (menu) untracked(() => this.hidden.update((hidden) => pruneHiddenTags(hidden, menu)));
    });
  }

  toggleTag(tagId: string): void {
    this.hidden.update((hidden) => {
      const next = new Set(hidden);
      if (!next.delete(tagId)) next.add(tagId);
      return next;
    });
  }

  toggleHideDangerousChats(): void {
    this.dangerous.update((on) => !on);
  }

  toggleIncludeAutonomousRooms(): void {
    this.autonomous.update((on) => !on);
  }

  toggleHideSalonImages(): void {
    this.images.update((on) => !on);
  }

  shouldHideByIds(tagIds?: readonly (string | null | undefined)[]): boolean {
    return isHiddenByTags(this.hidden(), tagIds);
  }

  shouldHideChat(chat: QuickHideChat): boolean {
    return isChatHidden(chat, { tagIds: this.hidden(), dangerousChats: this.dangerous() });
  }
}
