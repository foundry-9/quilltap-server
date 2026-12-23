import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';

import { DEFAULT_SUBSYSTEM_DEFINITIONS, type SubsystemId } from '@/lib/foundry/subsystem-defaults';
import type { AttentionChip } from '@/lib/settings/attention';
import {
  countCardsByGroup,
  filterSettingsCards,
  initialOpenCards,
  toggled,
  visibleCardsFor,
  withFocus,
} from '@/lib/settings/page-state';
import {
  DEFAULT_SETTINGS_GROUP,
  SETTINGS_CARDS,
  SETTINGS_GROUPS,
  getSettingsCard,
  getSettingsGroup,
  isSettingsPersona,
  resolveSettingsLink,
  searchTerms,
  type SettingsGroupId,
  type SettingsPersona,
} from '@/lib/settings/registry';
import type { SettingsTabPayload } from '@/lib/workspace/types';

import {
  SUBSYSTEM_BACKDROP_REPORTER,
  injectAllSubsystemInfo,
  injectSubsystemBackgroundStyle,
} from '../../theme/subsystem-info';
import { BrandName } from '../../ui/brand-name';
import { CollapsibleCard, CollapsibleCardBadge, CollapsibleCardBody } from '../../ui/collapsible-card';
import { Icon } from '../../ui/icon';
import { PageTitle } from '../../ui/page-title';
import { shortcut } from '../../workspace/shortcut';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { AttentionStrip, injectAttentionChips } from './attention-strip';
import { ChatSettingsState } from './chat-settings-state';
import { LensBanner } from './lens-banner';
import { PersonaBadge } from './persona-badge';
import { SettingsCardBody } from './settings-card-body';
import { provideSettingsCardMaps } from './settings-card-map';
import { PROVIDERS_CARD_PARTS, SETTINGS_CARD_VIEWS } from './settings-card-views';

const ADDRESS_FIELDS = ['group', 'tab', 'section', 'persona', 'q', 'provider', 'kind'] as const;
type AddressField = (typeof ADDRESS_FIELDS)[number];
/** Where the page was asked to open; null for each part the address does not carry. */
type AddressParams = Record<AddressField, string | null>;

const sameAddress = (a: AddressParams, b: AddressParams) => ADDRESS_FIELDS.every((field) => a[field] === b[field]);

let nextPageId = 0;

/**
 * The Foundry, the instance-wide Settings page (tab `settings`): the port of
 * `SettingsView` (`app/settings/SettingsView.tsx`).
 *
 * It renders entirely from the settings registry
 * (`lib/settings/registry.ts`): a rail of groups (a select on a narrow page),
 * the selected group's cards with an "Advanced" divider, a search field that
 * narrows the page as you type, a persona row whose chips are lenses over the
 * whole page, and the attention strip. Every card wears its persona's badge.
 * What a card draws inside is `SETTINGS_CARD_VIEWS`
 * (`settings-card-views.ts`), the one place a lane fills a card.
 *
 * Addressing: `group`, `section` (a card), `persona`, `q`, and the legacy
 * `tab` and `tab` with `section`, all resolved by `resolveSettingsLink`. The
 * tab's payload carries the address; a deep link that re-opens the tab with
 * another moves the page to it.
 */
@Component({
  selector: 'qt-settings-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AttentionStrip,
    BrandName,
    CollapsibleCard,
    CollapsibleCardBadge,
    CollapsibleCardBody,
    Icon,
    LensBanner,
    PageTitle,
    PersonaBadge,
    SettingsCardBody,
  ],
  providers: [
    ChatSettingsState,
    provideSettingsCardMaps(SETTINGS_CARD_VIEWS, PROVIDERS_CARD_PARTS),
    // The page's picture joins the workspace's one arbitrated backdrop.
    { provide: SUBSYSTEM_BACKDROP_REPORTER, useValue: (url: () => string | null) => reportWorkspaceBackdrop(url, () => false) },
  ],
  host: { class: 'contents' },
  template: `
    <div #root class="qt-page-container" [style]="containerStyle()">
      <div class="qt-settings-header mb-6">
        <qt-page-title kind="settings" headingClass="qt-heading-1" />
        <p class="qt-text-muted mt-2">Settings — configure and manage every aspect of your <qt-brand-name /> workspace</p>
      </div>

      <div class="space-y-4 mb-6">
        <qt-attention-strip [chips]="attention.chips()" (selected)="openChip($event)" />

        <div class="qt-settings-persona-row" role="group" aria-label="Show one member of staff's settings">
          @for (info of subsystems(); track info.id) {
            <button
              type="button"
              class="qt-settings-persona-chip"
              [attr.aria-pressed]="lens() === info.id"
              [attr.title]="info.description"
              (click)="toggleLens(info.id)"
            >
              @if (info.thumbnail; as thumbnail) {
                <img [src]="thumbnail" alt="" />
              }
              <span>{{ info.name }}</span>
            </button>
          }
        </div>

        <div class="qt-settings-search">
          <qt-icon name="search" />
          <input
            #search
            type="search"
            class="qt-input"
            aria-label="Search settings"
            [attr.aria-describedby]="liveId"
            placeholder="Search settings (press / to search)"
            [value]="query()"
            (input)="searchFor($event)"
            (keydown.escape)="clearSearch($event)"
          />
        </div>
        <p [id]="liveId" class="sr-only" aria-live="polite">{{ matchLine() }}</p>

        @if (lens(); as persona) {
          <qt-settings-lens [persona]="persona" (cleared)="chooseLens(null)" />
        }
      </div>

      <div class="qt-settings-layout">
        <div>
          <label [attr.for]="selectId" class="qt-label md:sr-only">Section</label>
          <select [id]="selectId" class="qt-select qt-settings-rail-select" (change)="selectFromMenu($event)">
            @for (item of railGroups(); track item.id) {
              <option [value]="item.id" [selected]="item.id === activeGroup()">{{ item.title }}{{ menuCount(item.id) }}</option>
            }
          </select>
          <nav class="qt-settings-rail" aria-label="Settings sections">
            @for (item of railGroups(); track item.id) {
              <button
                type="button"
                class="qt-settings-rail-item"
                [attr.data-group]="item.id"
                [attr.aria-current]="item.id === activeGroup() ? 'page' : null"
                (click)="selectGroup(item.id)"
              >
                <qt-icon [name]="item.icon" class="w-4 h-4 flex-shrink-0" />
                <span>{{ item.title }}</span>
                @if (visible()) {
                  <span class="qt-settings-rail-count">{{ countIn(item.id) }}</span>
                }
              </button>
            }
          </nav>
        </div>

        <section class="qt-settings-panel min-w-0" [attr.aria-labelledby]="headingId()">
          <h2 [id]="headingId()" class="qt-heading-2">{{ group().title }}</h2>
          <p class="qt-text-small qt-text-muted italic mt-1 mb-6">{{ group().description }}</p>

          @if (visible() && groupCards().length === 0) {
            <p class="qt-text-muted">
              Nothing here answers to that description. Try another word — “password”, “dice”, “censor”.
            </p>
          } @else {
            @for (run of runs(); track run.advanced) {
              @if (run.advanced) {
                <div class="qt-settings-advanced-divider" role="separator">Advanced</div>
              }
              <div class="space-y-4">
                @for (card of run.cards; track card.id) {
                  <!-- The card has no box of its own to take a margin; this div takes the spacing of the list. -->
                  <div>
                    <qt-collapsible-card
                      [title]="card.title"
                      [description]="card.description"
                      [sectionId]="card.id"
                      [helpSlug]="card.help"
                      [highlight]="terms()"
                      [forceOpen]="isForced(card.id)"
                      [open]="isCardOpen(card.id)"
                      (openChange)="setCardOpen(card.id, $event)"
                    >
                      <qt-persona-badge qtCollapsibleCardBadge [persona]="card.persona" />
                      <ng-template qtCollapsibleCardBody>
                        <qt-settings-card-body
                          [card]="card"
                          [focusCard]="hostsFocus(card.id) ? focusCard() : null"
                          [focusProvider]="focusCard() === card.id ? focusProvider() : null"
                          [focusKind]="focusCard() === card.id ? focusKind() : null"
                          [highlight]="terms()"
                        />
                      </ng-template>
                    </qt-collapsible-card>
                  </div>
                }
              </div>
            }
          }
        </section>
      </div>
    </div>
  `,
})
export class SettingsView {
  private readonly tab = inject(WorkspaceTabRef, { optional: true });
  private readonly root = viewChild.required<ElementRef<HTMLElement>>('root');
  private readonly searchInput = viewChild.required<ElementRef<HTMLInputElement>>('search');

  private readonly uid = `qt-settings-${++nextPageId}`;
  protected readonly selectId = `${this.uid}-section`;
  protected readonly liveId = `${this.uid}-matches`;

  // --- The address, and the state it resets whenever a new one arrives -------
  private readonly address = computed<AddressParams>(
    () => {
      const payload = (this.tab?.tab().payload ?? {}) as SettingsTabPayload;
      return Object.fromEntries(ADDRESS_FIELDS.map((field) => [field, payload[field] ?? null])) as AddressParams;
    },
    { equal: sameAddress },
  );
  private readonly link = computed(() => {
    const address = this.address();
    return resolveSettingsLink({ get: (key: string) => address[key as AddressField] ?? null });
  });

  private readonly chosenGroup = linkedSignal<SettingsGroupId | null>(() => this.link()?.group ?? null);
  protected readonly focusCard = linkedSignal<string | null>(() => this.link()?.card ?? null);
  protected readonly focusProvider = linkedSignal<string | null>(() => this.address().provider);
  protected readonly focusKind = linkedSignal<string | null>(() => this.address().kind);
  protected readonly lens = linkedSignal<SettingsPersona | null>(() => {
    const { persona } = this.address();
    return isSettingsPersona(persona) ? persona : null;
  });
  protected readonly query = linkedSignal<string>(() => this.address().q ?? '');
  private readonly searchGroup = linkedSignal<AddressParams, SettingsGroupId | null>({
    source: this.address,
    computation: () => null,
  });
  // Page-level, so it survives group switches and a search.
  private readonly openCards = linkedSignal<AddressParams, Set<string>>({
    source: this.address,
    computation: (_address, previous) => {
      const card = this.link()?.card ?? null;
      return previous ? withFocus(previous.value, card) : initialOpenCards(card);
    },
  });
  private readonly closedInSearch = signal<Set<string>>(new Set());

  // --- Attention strip and default group -------------------------------------
  protected readonly attention = injectAttentionChips();
  /**
   * The group of an address that names none, latched when the chips are first
   * ready, so a chip that lights or goes dark later never moves the page under
   * the reader (#286).
   */
  private readonly latchedDefault = linkedSignal<{ ready: boolean; first?: SettingsGroupId }, SettingsGroupId | null>({
    source: () => ({ ready: this.attention.ready(), first: this.attention.chips()[0]?.group }),
    computation: ({ ready, first }, previous) => previous?.value ?? (ready ? (first ?? DEFAULT_SETTINGS_GROUP) : null),
  });

  // --- Filters -----------------------------------------------------------------
  protected readonly subsystems = injectAllSubsystemInfo();
  protected readonly terms = computed(() => searchTerms(this.query()));
  private readonly searching = computed(() => this.terms().length > 0);
  protected readonly visible = computed(() => {
    const subsystems = this.subsystems();
    const personaName = (persona: SettingsPersona) =>
      subsystems.find((info) => info.id === persona)?.name ?? DEFAULT_SUBSYSTEM_DEFINITIONS[persona].name;
    return visibleCardsFor(filterSettingsCards(this.query(), this.lens(), personaName));
  });
  private readonly counts = computed(() => countCardsByGroup(this.visible()));
  protected readonly railGroups = computed(() =>
    this.visible() ? SETTINGS_GROUPS.filter((item) => this.counts().has(item.id)) : SETTINGS_GROUPS,
  );
  protected readonly activeGroup = computed<SettingsGroupId>(() => {
    const base = this.chosenGroup() ?? this.latchedDefault() ?? DEFAULT_SETTINGS_GROUP;
    if (!this.visible()) return base;
    const preferred = this.searching() ? (this.searchGroup() ?? base) : base;
    return this.counts().has(preferred) ? preferred : (this.railGroups()[0]?.id ?? base);
  });
  protected readonly group = computed(() => getSettingsGroup(this.activeGroup())!);
  protected readonly headingId = computed(() => `settings-group-${this.group().id}`);
  protected readonly matchLine = computed(() => {
    if (!this.searching()) return '';
    const count = this.visible()?.length ?? 0;
    return `${count} ${count === 1 ? 'setting matches' : 'settings match'}`;
  });

  // --- Backdrop ------------------------------------------------------------------
  protected readonly containerStyle = injectSubsystemBackgroundStyle((): SubsystemId => this.lens() ?? this.group().persona);

  // --- Column --------------------------------------------------------------------
  protected readonly groupCards = computed(() => {
    const active = this.activeGroup();
    const visible = this.visible();
    return visible
      ? visible.filter((card) => card.group === active)
      : SETTINGS_CARDS.filter((card) => card.group === active && !card.hostedBy);
  });
  /** The group's cards, then, under the divider, its advanced ones. */
  protected readonly runs = computed(() => {
    const cards = this.groupCards();
    const advanced = cards.filter((card) => card.advanced);
    const main = { advanced: false, cards: cards.filter((card) => !card.advanced) };
    return advanced.length > 0 ? [main, { advanced: true, cards: advanced }] : [main];
  });

  constructor() {
    // Kept warm: the default latches when the chips are ready, whether or not
    // the page is showing it.
    effect(() => void this.latchedDefault());

    // `/` focuses the search. A kept-alive workspace tab stays mounted while
    // hidden; only the visible page answers.
    shortcut('settings.search', () => this.searchInput().nativeElement.focus(), {
      enabled: () => {
        const root = this.root().nativeElement;
        return typeof root.checkVisibility !== 'function' || root.checkVisibility();
      },
    });
  }

  protected countIn(id: SettingsGroupId): number {
    return this.counts().get(id) ?? 0;
  }

  /** The narrow page's menu carries the count in its words. */
  protected menuCount(id: SettingsGroupId): string {
    return this.visible() ? ` (${this.countIn(id)})` : '';
  }

  protected selectGroup(id: SettingsGroupId): void {
    this.focusCard.set(null);
    if (this.searching()) this.searchGroup.set(id);
    else this.chosenGroup.set(id);
  }

  protected selectFromMenu(event: Event): void {
    this.selectGroup((event.target as HTMLSelectElement).value as SettingsGroupId);
  }

  protected toggleLens(id: SubsystemId): void {
    this.chooseLens(this.lens() === id ? null : id);
  }

  protected chooseLens(persona: SettingsPersona | null): void {
    this.lens.set(persona);
    this.focusCard.set(null);
  }

  protected openChip(chip: AttentionChip): void {
    this.query.set('');
    this.lens.set(null);
    this.chosenGroup.set(chip.group);
    this.focusCard.set(chip.card);
    this.focusProvider.set(chip.provider ?? null);
    this.focusKind.set(null);
    this.openCards.update((open) => withFocus(open, chip.card));
  }

  protected searchFor(event: Event): void {
    this.query.set((event.target as HTMLInputElement).value);
    this.searchGroup.set(null);
    this.closedInSearch.set(new Set());
  }

  protected clearSearch(event: Event): void {
    if (!this.query()) return;
    event.preventDefault();
    this.query.set('');
  }

  /** Whether the focused card is one this card hosts. */
  protected hostsFocus(id: string): boolean {
    const focus = this.focusCard();
    return !!focus && getSettingsCard(focus)?.hostedBy === id;
  }

  protected isForced(id: string): boolean {
    return this.focusCard() === id || this.hostsFocus(id);
  }

  protected isCardOpen(id: string): boolean {
    return this.searching() ? !this.closedInSearch().has(id) : this.openCards().has(id);
  }

  protected setCardOpen(id: string, open: boolean): void {
    if (this.searching()) this.closedInSearch.update((closed) => toggled(closed, id, !open));
    else this.openCards.update((cards) => toggled(cards, id, open));
  }
}
