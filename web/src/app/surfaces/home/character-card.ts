import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';

import { characterPageHref } from '@/lib/characters/page-sections';
import type { HomepageCharacter } from '@/lib/services/home-data.types';
import {
  HOVER_OPEN_DELAY_MS,
  MAX_GROUP_BADGES,
  MAX_PROGRESSION_ROWS,
  NO_FIT,
  activeProgressions,
  fitCard,
  isKeyboardFocus,
  profileLabel,
  visibleBounds,
  type CardFit,
} from '@/lib/ui/home/character-card';

import { injectConnectionProfiles } from '../../data/profiles';
import { QuickHideState } from '../../data/quick-hide';
import { Avatar } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { ProviderModelBadge } from '../../ui/provider-model-badge';
import { Tooltip, TooltipContent } from '../../ui/tooltip';
import { injectOpenNewChat } from '../../workspace/workspace-navigate';
import { ProgressionRow } from './progression-row';

/** The connection-profile fields the card's model line reads. */
interface ProfileRow {
  id: string;
  name?: string | null;
  provider?: string | null;
  modelName?: string | null;
}

let nextPopoverId = 0;

/**
 * One portrait on the home page's wall. Clicking it opens the workspace's New
 * Chat dialog seeded with this character. Resting on it, or tabbing to it,
 * opens a small card with the character's title and model, the groups they
 * belong to, the progressions under way, a way back into their latest
 * conversation, and the door to their page. The port of `CharacterCard`
 * (`components/homepage/CharacterCard.tsx`); its limits, its list of
 * progressions and its placing are `lib/ui/home/character-card.ts`, shared
 * with React. Design of record:
 * `docs/developer/features/complete/portrait-card-groups-progressions.md`.
 *
 * The group badges themselves (`components/characters/GroupMembershipBadge.tsx`,
 * lane L10) are not ported yet; their place is marked in the template, and
 * `shownGroups` holds what they draw.
 */
@Component({
  selector: 'qt-home-character',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, ProgressionRow, ProviderModelBadge, Tooltip, TooltipContent],
  host: {
    class: 'contents',
    '(mouseenter)': 'onMouseEnter()',
    '(mouseleave)': 'onMouseLeave()',
    '(focusin)': 'onFocus($event)',
    '(focusout)': 'onBlur($event)',
    '(keydown)': 'onKeydown($event)',
  },
  template: `
    <div
      #wrapper
      class="qt-character-card"
      [attr.data-favorite]="character().isFavorite ? 'true' : null"
    >
      <button
        type="button"
        (click)="startChat()"
        class="qt-character-card-button"
        [attr.aria-label]="'Start a chat with ' + character().name"
        [attr.aria-describedby]="open() ? popoverId : null"
      >
        <span class="qt-character-card-portrait">
          <qt-avatar [name]="character().name" [src]="character()" size="lg" />
          @if (character().isFavorite) {
            <span class="qt-character-card-favorite" title="Favorite">
              <qt-icon name="star" class="w-3 h-3" />
            </span>
          }
        </span>
        <span class="qt-character-card-name">{{ character().name }}</span>
      </button>

      @if (open()) {
        <div
          #popover
          [id]="popoverId"
          class="qt-character-card-popover"
          [attr.data-align]="align()"
          [attr.data-placement]="fit().placement ?? placement()"
          [style.--qt-character-card-nudge]="nudged() ? fit().nudge + 'px' : null"
          [style.--qt-character-card-nudge-y]="nudged() ? fit().nudgeY + 'px' : null"
        >
          <p class="qt-card-title">{{ character().name }}</p>
          @if (character().title; as title) {
            <p class="qt-card-subtitle italic">{{ title }}</p>
          }
          @if (profile(); as info) {
            <qt-provider-model-badge [provider]="info.provider" [modelName]="label(info)" size="sm" wrap>
              <ng-template qtTooltipContent>
                <span class="qt-tooltip-body">
                  <span class="qt-tooltip-title block">{{ info.name || info.modelName }}</span>
                  <span class="block">{{ info.provider }} &middot; {{ info.modelName }}</span>
                </span>
              </ng-template>
            </qt-provider-model-badge>
          }
          @if (groups().length > 0) {
            <div class="qt-character-card-groups">
              <!-- L10's slot: one membership badge for each of shownGroups(), linking to /aurora/groups/<id>. -->
              @if (moreGroups().length > 0) {
                <qt-tooltip>
                  <a
                    [attr.href]="pageHref()"
                    class="qt-group-badge"
                    data-overflow="true"
                    [attr.aria-label]="moreGroupsLabel()"
                  >
                    <span class="qt-group-badge-name">+{{ moreGroups().length }}</span>
                  </a>
                  <ng-template qtTooltipContent>
                    <span class="qt-tooltip-body">
                      @for (group of moreGroups(); track group.id) {
                        <span class="block">{{ group.name }}</span>
                      }
                    </span>
                  </ng-template>
                </qt-tooltip>
              }
            </div>
          }
          @if (shownProgressions().length > 0) {
            <div class="qt-character-card-progressions">
              <p class="qt-character-card-progressions-label">Under way</p>
              <ul>
                @for (entry of shownProgressions(); track entry.id) {
                  <li qtHomeProgression [entry]="entry" [characterName]="character().name"></li>
                }
              </ul>
              @if (moreProgressions() > 0) {
                <a [attr.href]="progressionsHref()" class="qt-character-card-progressions-more">and {{ moreProgressions() }} more under way</a>
              }
            </div>
          }
          <div class="qt-character-card-links">
            @if (latestChat(); as chat) {
              <a [attr.href]="'/salon/' + chat.id" class="qt-character-card-link">
                <qt-icon name="play" class="w-3.5 h-3.5 shrink-0" />
                <span class="min-w-0">Resume <span class="italic">{{ chat.title }}</span></span>
              </a>
            }
            <a [attr.href]="'/aurora/' + character().id" class="qt-character-card-link">
              <qt-icon name="profile" class="w-3.5 h-3.5 shrink-0" />
              <span>Open {{ character().name }}&rsquo;s page</span>
            </a>
          </div>
        </div>
      }
    </div>
  `,
})
export class CharacterCard {
  readonly character = input.required<HomepageCharacter>();
  /** Which edge of the portrait the card lines up with, so it stays on the page. */
  readonly align = input<'start' | 'end'>('start');
  /** Above or below the portrait: chosen so the card never covers the wall. */
  readonly placement = input<'above' | 'below'>('below');

  private readonly openNewChat = injectOpenNewChat();
  private readonly quickHide = inject(QuickHideState, { optional: true });
  private readonly profiles = injectConnectionProfiles<ProfileRow>({ staleTime: Infinity });

  private readonly wrapper = viewChild.required<ElementRef<HTMLElement>>('wrapper');
  private readonly popover = viewChild<ElementRef<HTMLElement>>('popover');

  protected readonly popoverId = `qt-character-card-popover-${++nextPopoverId}`;
  protected readonly open = signal(false);
  /** The clock is read once, when the card opens: the card does not tick. */
  private readonly nowMs = signal(0);
  protected readonly fit = signal<CardFit>(NO_FIT);
  protected readonly nudged = computed(() => this.fit().nudge !== 0 || this.fit().nudgeY !== 0);
  private hoverTimer: ReturnType<typeof setTimeout> | null = null;

  protected readonly profile = computed(() => {
    const id = this.character().defaultConnectionProfileId;
    const row = id ? this.profiles.data()?.find((entry) => entry.id === id) : undefined;
    return row ? { provider: row.provider || '', modelName: row.modelName || '', name: row.name || '' } : null;
  });

  /** The latest chat is offered only when quick-hide would show that chat. */
  protected readonly latestChat = computed(() => {
    const chat = this.character().latestChat;
    if (!chat) return null;
    const hidden = this.quickHide?.shouldHideChat({ characterTags: chat.characterTags, conciergeState: chat.conciergeState });
    return hidden ? null : chat;
  });

  protected readonly groups = computed(() => this.character().groups ?? []);
  /** The groups drawn as badges, for L10's slot. */
  protected readonly shownGroups = computed(() => this.groups().slice(0, MAX_GROUP_BADGES));
  protected readonly moreGroups = computed(() => this.groups().slice(MAX_GROUP_BADGES));
  protected readonly moreGroupsLabel = computed(() => {
    const more = this.moreGroups();
    return `${more.length} more ${more.length === 1 ? 'group' : 'groups'}: ${more.map((group) => group.name).join(', ')}`;
  });

  private readonly underWay = computed(() =>
    this.open() ? activeProgressions(this.character().progressions, this.nowMs()) : [],
  );
  protected readonly shownProgressions = computed(() => this.underWay().slice(0, MAX_PROGRESSION_ROWS));
  protected readonly moreProgressions = computed(() => this.underWay().length - this.shownProgressions().length);

  protected readonly pageHref = computed(() => characterPageHref(this.character().id));
  protected readonly progressionsHref = computed(() =>
    characterPageHref(this.character().id, { section: 'details', anchor: 'progressions' }),
  );
  protected readonly label = profileLabel;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.clearHoverTimer());

    // Measured once per opening: shift the card back inside the viewport, and
    // flip it to the other side of the portrait when its own side has no room.
    // Being readable is worth more than the rule that it never covers the wall.
    afterRenderEffect(() => {
      const popover = this.popover()?.nativeElement;
      const placement = this.placement();
      if (!popover) return;
      const wrapper = this.wrapper().nativeElement;
      const card = popover.getBoundingClientRect();
      // Nothing laid out (a hidden tab, a test's DOM): nothing to measure.
      if (card.width === 0 && card.height === 0) return;
      const next = fitCard(card, wrapper.getBoundingClientRect(), visibleBounds(wrapper), placement);
      if (next) this.fit.set(next);
    });
  }

  protected startChat(): void {
    this.clearHoverTimer();
    this.open.set(false);
    // The name goes too, as React sends it, for the dialog to show at once.
    const seed = { characterId: this.character().id, characterName: this.character().name };
    this.openNewChat(seed);
  }

  protected onMouseEnter(): void {
    this.clearHoverTimer();
    this.hoverTimer = setTimeout(() => this.openCard(), HOVER_OPEN_DELAY_MS);
  }

  protected onMouseLeave(): void {
    this.clearHoverTimer();
    this.open.set(false);
  }

  protected onFocus(event: FocusEvent): void {
    // A click focuses the button too, and so does a dialog handing focus back;
    // neither is a request for the card.
    if (!this.open() && isKeyboardFocus(event.target as Element)) this.openCard();
  }

  protected onBlur(event: FocusEvent): void {
    if (!(event.currentTarget as Node).contains(event.relatedTarget as Node | null)) this.open.set(false);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Escape' || !this.open()) return;
    event.stopPropagation();
    this.clearHoverTimer();
    this.open.set(false);
  }

  private openCard(): void {
    this.nowMs.set(Date.now());
    this.fit.set(NO_FIT);
    this.open.set(true);
  }

  private clearHoverTimer(): void {
    if (!this.hoverTimer) return;
    clearTimeout(this.hoverTimer);
    this.hoverTimer = null;
  }
}
