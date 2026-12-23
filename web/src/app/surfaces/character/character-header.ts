import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  TemplateRef,
  afterNextRender,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';

import { getAvatarClasses } from '@/lib/avatar-styles';
import { characterAvatarSrc } from '@/lib/characters/avatar-src';
import { ageOn, dateStampIn } from '@/lib/characters/birthday';
import { isAssistantCharacter } from '@/lib/characters/kind';
import type { CharacterPageSection } from '@/lib/characters/page-sections';

import { injectAvatarDisplay } from '../../ui/avatar-display';
import { Icon } from '../../ui/icon';
import { GroupMembershipBadge } from '../aurora/group-membership-badge';
import { ItemActionMenu, type MenuEntryLike, type MenuTrigger } from '../item-browser/item-action-menu';
import { CharacterPageContext } from './page-context';
import { SaveStatusChip } from './save-status-chip';

/** What the header can ask of the page. */
export type HeaderAction =
  | 'back'
  | 'chat'
  | 'choose-avatar'
  | 'upload-avatar'
  | 'generate-portrait'
  | 'wardrobe'
  | 'inventory'
  | 'wizard'
  | 'optimize'
  | 'external-prompt'
  | 'export-json'
  | 'export-png'
  | 'npc'
  | 'favorite'
  | 'archive'
  | 'rehydrate'
  | 'delete';

interface Stat {
  key: string;
  value: number | string;
  label: string;
  tip: string;
  href?: string;
  press?: () => void;
}

interface HeaderBadge {
  words: string;
  title?: string;
}

/** Smallest and largest the header avatar may be, in px. */
const AVATAR_MIN_PX = 96;
const AVATAR_MAX_PX = 240;

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

/**
 * The character page's sticky header: the port of `CharacterHeader`
 * (`app/aurora/[id]/CharacterHeader.tsx`).
 *
 * The name; the title, pronouns, age, kind and state badges with the save
 * status at the right; aliases and groups; the stats, every figure a link to
 * where the thing lives. One primary action (Start Chat), one Generate menu,
 * one overflow for the lifecycle, and the favourite star. The avatar is a
 * menu. Settings are not toggled here, only shown.
 */
@Component({
  selector: 'qt-character-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GroupMembershipBadge, Icon, ItemActionMenu, SaveStatusChip],
  // No box of its own: the header sticks within the page, not within a wrapper its own height.
  host: { class: 'contents' },
  template: `
    @let one = page.character();
    <ng-template #portrait>
      @if (avatarSrc(); as source) {
        <img [src]="source" alt="" class="h-full w-full object-cover" />
      } @else {
        <span class="flex h-full w-full items-center justify-center qt-bg-muted">
          <span [class]="fallbackClass()">{{ initial() }}</span>
        </span>
      }
    </ng-template>
    <ng-template #generate>
      <span class="inline-flex items-center gap-1.5">
        <qt-icon name="wand" class="h-4 w-4" />
        Generate
        <span aria-hidden="true">▾</span>
      </span>
    </ng-template>
    <ng-template #more><span aria-hidden="true">⋯</span></ng-template>

    <div class="qt-character-header sticky top-0 z-20 mb-4 border-b qt-border-default qt-bg-card/90 px-1 pb-3 pt-3 backdrop-blur">
      <button type="button" class="mb-2 inline-flex items-center qt-action" (click)="asked.emit('back')">← Back to Characters</button>
      <div class="flex flex-wrap items-start gap-4">
        <!-- As tall as the text beside it, and square. -->
        <div class="qt-character-avatar flex-shrink-0" [style.width.px]="edge()" [style.max-width.%]="100" [style.aspect-ratio]="'1 / 1'">
          <!-- The avatar sits at the left of the header, often narrower than the
               menu: the menu runs rightward from it, clear of the rail (#464). -->
          <qt-item-action-menu
            [label]="avatarLabel()"
            [disabled]="page.readOnly()"
            minWidthClass="min-w-[13rem]"
            align="start"
            containerClass="h-full w-full"
            [trigger]="avatarTrigger()"
            [entries]="avatarEntries"
          />
        </div>

        <div #column class="qt-character-identity min-w-0 flex-1 space-y-1">
          <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 class="qt-heading-1 min-w-0 break-words">{{ one.name }}</h1>
            @if (!page.readOnly()) {
              <button
                type="button"
                class="text-2xl qt-text-favorite transition-transform hover:scale-110 inline-flex min-h-6 min-w-6 items-center justify-center"
                [title]="one.isFavorite ? 'Remove from favorites' : 'Add to favorites'"
                aria-label="Favorite"
                [attr.aria-pressed]="!!one.isFavorite"
                (click)="asked.emit('favorite')"
              >
                <span aria-hidden="true">{{ one.isFavorite ? '⭐' : '☆' }}</span>
              </button>
            }
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2">
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 qt-text-small qt-text-secondary">
              @for (fact of facts(); track fact.words; let first = $first) {
                @if (!first) {
                  <span aria-hidden="true">·</span>
                }
                <span [attr.title]="fact.title ?? null">{{ fact.words }}</span>
              }
              @for (badge of badges(); track badge.words) {
                <span [attr.title]="badge.title ?? null" [class]="badgeClass">{{ badge.words }}</span>
              }
            </div>
            <qt-save-status-chip />
          </div>

          @if ((one.aliases?.length ?? 0) > 0 || page.groups().length > 0) {
            <div class="qt-character-tags flex flex-wrap items-center gap-1.5 pt-1">
              @for (alias of one.aliases ?? []; track $index) {
                <span [class]="badgeClass">{{ alias }}</span>
              }
              @for (group of page.groups(); track group.id) {
                <qt-group-membership-badge
                  [group]="group"
                  [href]="'/aurora/groups/' + group.id"
                  note="Membership is managed on the group's page."
                />
              }
            </div>
          }

          @if (stats().length > 0) {
            <div class="qt-character-stats flex flex-wrap items-center gap-x-2 gap-y-1 pt-1 qt-text-small qt-text-secondary">
              @for (stat of stats(); track stat.key; let first = $first) {
                @if (!first) {
                  <span class="opacity-40" aria-hidden="true">|</span>
                }
                @if (stat.href) {
                  <a [href]="stat.href" [title]="stat.tip" class="hover:underline"><strong class="font-semibold qt-text">{{ stat.value }}</strong> {{ stat.label }}</a>
                } @else if (stat.press) {
                  <button type="button" [title]="stat.tip" class="hover:underline" (click)="stat.press()"><strong class="font-semibold qt-text">{{ stat.value }}</strong> {{ stat.label }}</button>
                } @else {
                  <span [title]="stat.tip"><strong class="font-semibold qt-text">{{ stat.value }}</strong> {{ stat.label }}</span>
                }
              }
            </div>
          }
        </div>

        <div class="qt-character-actions flex min-w-0 flex-wrap items-center gap-2">
          @if (page.readOnly()) {
            <button
              type="button"
              class="qt-button-primary"
              title="Restore this character from their archive bundle and wake them"
              [disabled]="rehydrating()"
              (click)="asked.emit('rehydrate')"
            >
              {{ rehydrating() ? 'Rehydrating…' : 'Rehydrate' }}
            </button>
          } @else {
            <button
              type="button"
              class="inline-flex items-center justify-center rounded-lg qt-bg-success px-4 py-2 text-sm font-semibold qt-text-on-success shadow hover:qt-bg-success/90"
              (click)="asked.emit('chat')"
            >
              Start Chat
            </button>
            <qt-item-action-menu
              label="Generate"
              minWidthClass="min-w-[17rem]"
              [trigger]="{ content: generate, className: 'qt-button-secondary' }"
              [entries]="generateEntries"
            />
          }
          <qt-item-action-menu
            label="More actions"
            minWidthClass="min-w-[14rem]"
            [trigger]="{ content: more, ariaLabel: 'More actions', className: 'qt-button-secondary' }"
            [entries]="moreEntries()"
          />
        </div>
      </div>
    </div>
  `,
})
export class CharacterHeader {
  readonly rehydrating = input(false);
  readonly asked = output<HeaderAction>();

  protected readonly page = inject(CharacterPageContext);
  private readonly avatarStyle = injectAvatarDisplay().style;
  private readonly portrait = viewChild.required<TemplateRef<unknown>>('portrait');
  private readonly column = viewChild.required<ElementRef<HTMLElement>>('column');
  private readonly today = dateStampIn(Date.now());

  protected readonly badgeClass =
    'inline-flex items-center rounded-full border qt-border-default qt-bg-muted px-2 py-0.5 text-xs font-medium qt-text-secondary';

  /**
   * The avatar's edge: the height of the text column beside it, clamped. A
   * square sized by percentage height cannot feed its width back into the flex
   * row, so the column is measured and the avatar follows it as it wraps.
   */
  protected readonly edge = signal(AVATAR_MIN_PX);

  protected readonly avatarSrc = computed(() => characterAvatarSrc(this.page.character(), { cacheBust: true }));
  protected readonly fallbackClass = computed(() => getAvatarClasses(this.avatarStyle(), 'lg').fallbackClass);
  protected readonly initial = computed(() => this.page.name().charAt(0).toUpperCase() || '?');
  protected readonly avatarLabel = computed(() => `Change ${this.page.name()}'s avatar`);
  protected readonly avatarTrigger = computed<MenuTrigger>(() => ({
    ariaLabel: this.avatarLabel(),
    title: 'Change avatar',
    className: `relative block h-full w-full overflow-hidden ${this.avatarStyle() === 'CIRCULAR' ? 'rounded-full' : 'rounded-lg'} focus:outline-none focus:ring-2 qt-focus-ring`,
    content: this.portrait(),
  }));

  protected readonly facts = computed<HeaderBadge[]>(() => {
    const { title, pronouns, birthday } = this.page.character();
    const age = birthday ? ageOn(birthday, this.today) : null;
    return [
      ...(title ? [{ words: title }] : []),
      ...(pronouns ? [{ words: `${pronouns.subject}/${pronouns.object}/${pronouns.possessive}`, title: 'Pronouns' }] : []),
      ...(age !== null ? [{ words: `${age} ${plural(age, 'year', 'years')} old`, title: `Born ${birthday}` }] : []),
    ];
  });

  protected readonly badges = computed<HeaderBadge[]>(() => {
    const one = this.page.character();
    return [
      { words: isAssistantCharacter(one) ? 'Assistant' : 'Roleplay', title: 'Kind of character (Details)' },
      ...(one.npc ? [{ words: 'NPC', title: 'A non-player character (Abilities)' }] : []),
      ...(one.controlledBy === 'user' ? [{ words: 'Played by you', title: 'You play this character (Abilities)' }] : []),
      ...(one.canBeCarina ? [{ words: 'Carina', title: 'Answers @-queries (Abilities)' }] : []),
      ...(one.archivedAt
        ? [{ words: 'Archived', title: `Resting in the archive since ${new Date(one.archivedAt).toLocaleDateString()}` }]
        : []),
    ];
  });

  protected readonly stats = computed<Stat[]>(() => {
    const stats = this.page.stats();
    if (!stats) return [];
    const to = (section: CharacterPageSection, anchor: string) => () => this.page.goToSection(section, anchor);
    const wardrobe = () => this.asked.emit('wardrobe');
    const inventory = () => this.asked.emit('inventory');
    const vault = this.page.vault();
    const vaultHref = vault ? `/scriptorium/${vault.mountPointId}` : undefined;
    return [
      {
        key: 'memories',
        value: stats.memories,
        label: plural(stats.memories, 'memory', 'memories'),
        tip: "Entries in this character's Commonplace Book.",
        press: to('history', 'memories'),
      },
      {
        key: 'conversations',
        value: stats.conversations,
        label: plural(stats.conversations, 'conversation', 'conversations'),
        tip: 'Chats this character has taken part in.',
        press: to('history', 'conversations'),
      },
      {
        key: 'wardrobe',
        value: stats.wardrobeItems,
        label: plural(stats.wardrobeItems, 'wardrobe item', 'wardrobe items'),
        tip: "Garments and accessories in this character's own wardrobe. Opens the wardrobe.",
        press: wardrobe,
      },
      ...(stats.inventory
        ? [
            {
              key: 'inventory-objects',
              value: stats.inventory.objects,
              label: plural(stats.inventory.objects, 'object', 'objects'),
              tip: "Objects (not archetypes or kits) on this character's own Inventory shelf. Opens the inventory.",
              press: inventory,
            },
            {
              key: 'inventory-carried',
              value: stats.inventory.carriedByDefault,
              label: 'carried by default',
              tip: 'Objects and kits flagged to arrive in every chat with this character. Opens the inventory.',
              press: inventory,
            },
            {
              key: 'inventory-archetypes',
              value: stats.inventory.archetypes,
              label: plural(stats.inventory.archetypes, 'archetype', 'archetypes'),
              tip: 'Classes of object on the shelf; never carried themselves, instances derive from them. Opens the inventory.',
              press: inventory,
            },
            {
              key: 'inventory-kits',
              value: stats.inventory.kits,
              label: plural(stats.inventory.kits, 'kit', 'kits'),
              tip: 'Kits on the shelf: lists of objects equipped as one. Opens the inventory.',
              press: inventory,
            },
          ]
        : []),
      {
        key: 'photos',
        value: stats.photos,
        label: plural(stats.photos, 'photo', 'photos'),
        tip: "Portraits saved in this character's gallery.",
        press: to('appearance', 'photos'),
      },
      {
        key: 'scenarios',
        value: stats.scenarios,
        label: plural(stats.scenarios, 'scenario', 'scenarios'),
        tip: 'Scene-setting openers a chat can begin in.',
        press: to('prompts', 'scenarios'),
      },
      {
        key: 'knowledge',
        value: stats.knowledge,
        label: 'knowledge',
        tip: "Documents in the vault's Knowledge folder. Opens the vault in the Scriptorium.",
        href: vaultHref,
      },
      {
        key: 'core',
        value: stats.core,
        label: 'core',
        tip: "Documents in the vault's Core folder. Opens the vault in the Scriptorium.",
        href: vaultHref,
      },
      {
        key: 'characterFiles',
        value: `${stats.characterFiles}/${stats.characterFilesTotal}`,
        label: 'character files',
        tip: 'How many of the canonical managed vault files are present. Shows the Vault card.',
        press: to('details', 'vault'),
      },
    ];
  });

  protected readonly avatarEntries: MenuEntryLike[] = [
    { key: 'choose', label: 'Choose from photos…', onSelect: () => this.asked.emit('choose-avatar') },
    { key: 'upload', label: 'Upload…', onSelect: () => this.asked.emit('upload-avatar') },
    { key: 'generate', label: 'Generate portrait…', onSelect: () => this.asked.emit('generate-portrait') },
  ];
  protected readonly generateEntries: MenuEntryLike[] = [
    { key: 'wizard', label: 'AI Wizard…', onSelect: () => this.asked.emit('wizard') },
    { key: 'optimize', label: 'Refine from memories & instructions…', onSelect: () => this.asked.emit('optimize') },
    { key: 'external', label: 'Non-Quilltap prompt…', onSelect: () => this.asked.emit('external-prompt') },
  ];
  protected readonly moreEntries = computed<MenuEntryLike[]>(() => {
    const awake = !this.page.readOnly();
    return [
      awake && { key: 'export', label: 'Export SillyTavern JSON', onSelect: () => this.asked.emit('export-json') },
      awake && { key: 'export-png', label: 'Export SillyTavern PNG card', onSelect: () => this.asked.emit('export-png') },
      awake && {
        key: 'npc',
        label: this.page.character().npc ? 'Convert to character' : 'Convert to NPC',
        onSelect: () => this.asked.emit('npc'),
      },
      awake && { key: 'archive', label: 'Archive…', onSelect: () => this.asked.emit('archive') },
      { key: 'delete', label: 'Delete…', onSelect: () => this.asked.emit('delete'), destructive: true },
    ];
  });

  constructor() {
    const destroyed = inject(DestroyRef);
    afterNextRender(() => {
      if (typeof ResizeObserver === 'undefined') return;
      const column = this.column().nativeElement;
      const measure = () => this.edge.set(Math.round(Math.min(AVATAR_MAX_PX, Math.max(AVATAR_MIN_PX, column.offsetHeight))));
      measure();
      const observer = new ResizeObserver(measure);
      observer.observe(column);
      destroyed.onDestroy(() => observer.disconnect());
    });
  }
}
