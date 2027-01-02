import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Injector,
  afterNextRender,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { CharacterArchivedResponse, CharacterRehydratedResponse } from '@/lib/api/contract/responses/characters';
import { deleteCharacter, deletionSummary, type CharacterDeleteOptions } from '@/lib/characters/delete-character';
import { DEFAULT_CHARACTER_PAGE_SECTION, isCharacterPageSection, type CharacterPageSection } from '@/lib/characters/page-sections';
import { triggerUrlDownload } from '@/lib/download-utils';
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { buildWizardCurrentData } from '@/lib/ui/character/generated-fields';
import type { Character } from '@/lib/ui/character/types';
import { entityTabTitle } from '@/lib/workspace/tab-meta';

import { injectCharacter } from '../../data/character';
import { revealAnchor } from '../../ui/anchor-reveal';
import { HIDES_BY_TAGS } from '../../ui/quick-hide-rule';
import { ToastService } from '../../ui/toast.service';
import { EntityTabs, type EntityTab } from '../../workspace/entity-tabs';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { onTabActivated, tabTitle } from '../../workspace/workspace-tab';
import { CharacterDeleteDialog } from '../aurora/character-delete-dialog';
import { CharacterOptimizerModal } from '../character-new/optimizer/character-optimizer-modal';
import { AiWizardModal } from '../character-new/wizard/ai-wizard-modal';
import { injectDynamicBackground } from '../home/dynamic-background';
import { InventoryDialog } from '../inventory/inventory-dialog';
import { WardrobeDialog } from '../wardrobe/wardrobe-dialog';
import { AvatarPicker, fileForAvatarPicker } from '../library/avatar-picker';
import { ImageUploadDialog } from '../library/image-upload-dialog';
import { injectNewChatDialog } from '../new-chat/new-chat-dialogs';
import { HiddenPlaceholder } from '../salon-keeping/hidden-placeholder';
import { injectApplyWizard } from './apply-wizard';
import { ArchiveCharacterDialog } from './archive-character-dialog';
import { CharacterHeader, type HeaderAction } from './character-header';
import { characterRequest } from './character-request';
import { ExternalPromptDialog } from './external-prompt-dialog';
import { ExternalPromptResultDialog } from './external-prompt-result-dialog';
import { CharacterPageContext } from './page-context';
import { RehydrateBundleDialog } from './rehydrate-bundle-dialog';
import { AbilitiesSection } from './sections/abilities-section';
import { AppearanceSection } from './sections/appearance-section';
import { ChatDefaultsSection } from './sections/chat-defaults-section';
import { DetailsSection } from './sections/details-section';
import { HistorySection } from './sections/history-section';
import { PromptsSection } from './sections/prompts-section';
import { VaultRepairCard } from './vault-repair-card';

/** The page's six sections, each a question about the character. */
export const CHARACTER_PAGE_TABS: readonly EntityTab[] = [
  { id: 'details', label: 'Details', icon: 'user' },
  { id: 'prompts', label: 'Prompts', icon: 'code' },
  { id: 'appearance', label: 'Appearance', icon: 'photos' },
  { id: 'abilities', label: 'Abilities', icon: 'wand' },
  { id: 'chat-defaults', label: 'Chat Defaults', icon: 'settings' },
  { id: 'history', label: 'History', icon: 'book' },
];

/** The dialogs the page opens, one at a time. */
type PageDialog = 'avatar' | 'upload' | 'wizard' | 'optimize' | 'external-prompt' | 'archive' | 'delete';

/** The page of a character that could be read. {@link CharacterPage} makes one for each character. */
@Component({
  selector: 'qt-loaded-character-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AbilitiesSection,
    AiWizardModal,
    AppearanceSection,
    ArchiveCharacterDialog,
    AvatarPicker,
    CharacterDeleteDialog,
    CharacterHeader,
    CharacterOptimizerModal,
    ChatDefaultsSection,
    DetailsSection,
    EntityTabs,
    ExternalPromptDialog,
    ExternalPromptResultDialog,
    HistorySection,
    ImageUploadDialog,
    NgTemplateOutlet,
    PromptsSection,
    RehydrateBundleDialog,
  ],
  providers: [CharacterPageContext],
  host: { class: 'contents' },
  template: `
    @let name = page.name();
    <ng-template #body let-active>
      @switch (active) {
        @case ('prompts') {
          <qt-character-prompts-section />
        }
        @case ('appearance') {
          <qt-character-appearance-section />
        }
        @case ('abilities') {
          <qt-character-abilities-section />
        }
        @case ('chat-defaults') {
          <qt-character-chat-defaults-section />
        }
        @case ('history') {
          <qt-character-history-section />
        }
        @default {
          <qt-character-details-section />
        }
      }
    </ng-template>

    <!-- Marked with the dynamic background's address, the theme's page background stands aside; the workspace
         backdrop paints the picture. -->
    <div class="character-page qt-character-page qt-page-container min-h-screen qt-text" [style.--story-background-url]="backgroundUrl()">
      <qt-character-header [rehydrating]="rehydrating()" (asked)="act($event)" />

      @if (page.readOnly()) {
        <div class="qt-character-archived-banner mb-6 flex items-start gap-3 rounded-2xl border qt-border-default qt-bg-muted/60 p-4">
          <span class="text-2xl" aria-hidden="true">🗄️</span>
          <div class="flex-1">
            <p class="qt-text-label qt-text">{{ name }} rests in the archive.</p>
            <p class="qt-text-small qt-text-secondary mt-1">
              Their effects — memories, correspondence, photographs, summaries — are packed into a sealed bundle on the shelf. What you see below is kept for the record and may be read but not altered; rehydrate them to pick up the pen again. Old conversations keep their words and their face throughout.
            </p>
          </div>
        </div>
      }

      <qt-entity-tabs [tabs]="tabs" [activeTab]="section()" ariaLabel="Character sections" (tabChange)="onTabChange($event)">
        <ng-template let-active>
          <!-- An archived character is a tombstone: every control is inert, the page
               still readable. The server's write guard is the real lock. -->
          @if (page.readOnly()) {
            <fieldset disabled class="min-w-0"><ng-container [ngTemplateOutlet]="body" [ngTemplateOutletContext]="{ $implicit: active }" /></fieldset>
          } @else {
            <ng-container [ngTemplateOutlet]="body" [ngTemplateOutletContext]="{ $implicit: active }" />
          }
        </ng-template>
      </qt-entity-tabs>
    </div>

    <qt-avatar-picker
      [open]="dialog() === 'avatar'"
      [characterId]="characterId()"
      [canClear]="!!character().defaultImageId"
      (picked)="setAvatar($event || null)"
      (avatarChanged)="onAvatarChanged()"
      (closed)="dialog.set(null)"
    />
    <qt-image-upload-dialog
      [open]="dialog() === 'upload'"
      contextType="CHARACTER"
      [contextId]="characterId()"
      generateOrientation="portrait"
      (succeeded)="fileUpload($event)"
      (closed)="dialog.set(null)"
    />

    @switch (dialog()) {
      @case ('wizard') {
        <qt-ai-wizard-modal
          [characterId]="characterId()"
          [characterName]="name"
          [currentData]="wizardData()"
          [(profileId)]="wizardProfileId"
          (applied)="applyWizard($event)"
          (closed)="dialog.set(null)"
        />
      }
      @case ('optimize') {
        <qt-character-optimizer-modal
          [characterId]="characterId()"
          [characterName]="name"
          [profiles]="page.profiles()"
          [defaultConnectionProfileId]="character().defaultConnectionProfileId ?? undefined"
          [vaultAvailable]="!!character().characterDocumentMountPointId"
          (applied)="onRefined()"
          (closed)="dialog.set(null)"
        />
      }
      @case ('external-prompt') {
        <qt-external-prompt-dialog
          [characterId]="characterId()"
          [characterName]="name"
          [systemPrompts]="character().systemPrompts ?? []"
          [scenarios]="character().scenarios ?? []"
          (generated)="showExternalPrompt($event)"
          (closed)="dialog.set(null)"
        />
      }
      @case ('archive') {
        <qt-archive-character-dialog [characterName]="name" [archive]="archive" (closed)="dialog.set(null)" />
      }
      @case ('delete') {
        <qt-character-delete-dialog [characterId]="characterId()" [characterName]="name" [deleteWith]="remove" (closed)="dialog.set(null)" />
      }
    }
    @if (externalPrompt(); as prompt) {
      <qt-external-prompt-result-dialog [characterName]="name" [prompt]="prompt" (closed)="externalPrompt.set(null)" />
    }
    @if (leftoverBundleId(); as bundleId) {
      <qt-rehydrate-bundle-dialog
        [characterName]="name"
        [bundleFileId]="bundleId"
        [warnings]="wakeWarnings()"
        (discarded)="onBundleDiscarded()"
        (closed)="leftoverBundleId.set(null)"
      />
    }
  `,
})
export class LoadedCharacterPage {
  readonly characterId = input.required<string>();
  readonly character = input.required<Character>();
  readonly initialSection = input<CharacterPageSection>();
  readonly initialAnchor = input<string>();
  readonly openChat = input(false);
  readonly back = output<void>();

  protected readonly page = inject(CharacterPageContext);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly injector = inject(Injector);
  private readonly inventory = inject(InventoryDialog);
  private readonly wardrobe = inject(WardrobeDialog);
  private readonly openNewChat = injectNewChatDialog();

  private readonly dynamicUrl = injectDynamicBackground('character', () => this.characterId());
  protected readonly backgroundUrl = computed(() => {
    const url = this.dynamicUrl();
    return url ? `url('${url}')` : null;
  });

  protected readonly tabs = CHARACTER_PAGE_TABS;
  /** The section showing; a deep link that arrives while the page is open moves to its own. */
  protected readonly section = linkedSignal<CharacterPageSection | undefined, CharacterPageSection>({
    source: this.initialSection,
    computation: (asked, previous) => asked ?? previous?.value ?? DEFAULT_CHARACTER_PAGE_SECTION,
  });

  protected readonly dialog = signal<PageDialog | null>(null);
  protected readonly externalPrompt = signal<string | null>(null);
  /** The model picked in the AI Wizard, kept from one opening to the next. */
  protected readonly wizardProfileId = signal('');
  protected readonly wizardData = computed(() => {
    const character = this.character();
    return {
      ...buildWizardCurrentData({
        title: character.title ?? '',
        identity: character.identity ?? '',
        description: character.description ?? '',
        manifesto: character.manifesto ?? '',
        personality: character.personality ?? '',
        firstMessage: character.firstMessage ?? '',
        exampleDialogues: character.exampleDialogues ?? '',
        // The default named prompt, so the wizard offers a System Prompt only
        // to a character that has none.
        systemPrompt: character.systemPrompts?.find((prompt) => prompt.isDefault)?.content ?? '',
        pronouns: character.pronouns ?? null,
        aliases: character.aliases ?? [],
      }),
      scenarios: character.scenarios,
    };
  });
  protected readonly applyWizard = injectApplyWizard(() => this.invalidateLists());
  protected readonly rehydrating = signal(false);
  protected readonly leftoverBundleId = signal<string | null>(null);
  protected readonly wakeWarnings = signal<readonly string[]>([]);

  constructor() {
    this.page.connect({
      characterId: this.characterId,
      character: this.character,
      goToSection: (section, anchor) => {
        this.section.set(section);
        if (anchor) this.scrollTo(anchor);
      },
    });
    reportWorkspaceBackdrop(this.dynamicUrl, () => false);
    tabTitle(() => entityTabTitle('character', this.character().name));
    // Coming back to the tab reads the counts again; the tab itself has the row re-read.
    onTabActivated(() => void this.page.refetchStats());

    effect(() => {
      const anchor = this.initialAnchor();
      if (anchor) untracked(() => this.scrollTo(anchor));
    });

    let chatOpened = false;
    effect(() => {
      if (!this.openChat() || chatOpened) return;
      chatOpened = true;
      untracked(() => this.startChat());
    });
  }

  protected onTabChange(id: string): void {
    if (isCharacterPageSection(id)) this.section.set(id);
  }

  /** Bring a card into view, once its section is drawn; one that starts shut opens itself first. */
  private scrollTo(anchor: string): void {
    afterNextRender(
      () => {
        revealAnchor(anchor);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ behavior: 'smooth', block: 'start' })),
        );
      },
      { injector: this.injector },
    );
  }

  private startChat(): void {
    this.openNewChat({ characterId: this.characterId(), characterName: this.page.name() });
  }

  protected act(action: HeaderAction): void {
    const characterId = this.characterId();
    switch (action) {
      case 'back':
        return this.back.emit();
      case 'chat':
        return this.startChat();
      case 'choose-avatar':
        return this.dialog.set('avatar');
      case 'upload-avatar':
        return this.dialog.set('upload');
      // A portrait is made in the wardrobe, over what is worn.
      case 'generate-portrait':
      case 'wardrobe':
        return this.wardrobe.open({ characterId });
      case 'inventory':
        return this.inventory.open({ characterId });
      case 'wizard':
      case 'optimize':
      case 'external-prompt':
      case 'archive':
      case 'delete':
        return this.dialog.set(action);
      case 'export-json':
        return this.exportCard('json');
      case 'export-png':
        return this.exportCard('png');
      case 'npc':
        return void this.toggleNpc();
      case 'favorite':
        return void this.toggleFavorite();
      case 'rehydrate':
        return void this.rehydrate();
    }
  }

  private exportCard(format: 'json' | 'png'): void {
    void triggerUrlDownload(
      `/api/v1/characters/${this.characterId()}?action=export&format=${format}`,
      `${this.character().name.replace(/[^\w.-]+/g, '_') || 'character'}.${format}`,
    );
  }

  private invalidateLists(): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.all, predicate: (query) => query.queryKey[1] === 'list' });
  }

  private async toggleNpc(): Promise<void> {
    const { npc } = this.character();
    if (await this.page.autosave.saveNow({ npc: !npc }, 'The NPC setting could not be saved.')) {
      this.toasts.success(npc ? 'Converted to character' : 'Converted to NPC');
    }
  }

  private async toggleFavorite(): Promise<void> {
    const failure = 'The favourite could not be saved.';
    const { autosave } = this.page;
    const answer = await autosave.run(
      () =>
        characterRequest<{ character?: { isFavorite?: boolean } }>(
          `/api/v1/characters/${this.characterId()}?action=favorite`,
          { method: 'POST' },
          'The favorite request failed.',
        ),
      failure,
    );
    const isFavorite = answer?.character?.isFavorite;
    if (isFavorite === undefined) return;
    autosave.patchCache({ isFavorite });
    autosave.refreshListsFor({ isFavorite });
  }

  protected async setAvatar(imageId: string | null): Promise<void> {
    const saved = await this.page.autosave.run(
      () =>
        characterRequest(
          `/api/v1/characters/${this.characterId()}?action=avatar`,
          { method: 'POST', body: { imageId } },
          'The avatar request failed.',
        ).then(() => true),
      'The avatar could not be set.',
    );
    if (saved) this.onAvatarChanged();
  }

  protected onAvatarChanged(): void {
    this.dialog.set(null);
    void this.page.reload();
    this.invalidateLists();
  }

  /** An upload is filed in the character's photo album, where the avatar picker shows it; choosing it is the next step. */
  protected async fileUpload(linkIds: string[]): Promise<void> {
    this.dialog.set(null);
    try {
      await fileForAvatarPicker(this.characterId(), linkIds);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The picture was added but could not be filed in the photo album'));
    }
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.all });
    void this.page.reload();
    this.dialog.set('avatar');
  }

  /** The optimizer may have written to the character: read it again. */
  protected async onRefined(): Promise<void> {
    this.dialog.set(null);
    await this.page.autosave.flush();
    await this.page.reload();
  }

  protected showExternalPrompt(prompt: string): void {
    this.dialog.set(null);
    this.externalPrompt.set(prompt);
  }

  protected readonly archive = async (): Promise<void> => {
    const { name } = this.character();
    const answer = await this.page.autosave.run(
      () =>
        characterRequest<CharacterArchivedResponse>(
          `/api/v1/characters/${this.characterId()}?action=archive`,
          { method: 'POST' },
          'The archive request failed.',
        ),
      'The character could not be archived.',
    );
    if (!answer) return;
    this.dialog.set(null);
    await this.page.reload();
    this.invalidateLists();
    this.toasts.success(
      answer.pruneComplete === false
        ? `${name} is archived, but some effects resisted packing — archive them again to finish the sweep.`
        : `${name} rests in the archive, bundle sealed and shelved.`,
    );
  };

  private async rehydrate(): Promise<void> {
    const { name } = this.character();
    this.rehydrating.set(true);
    try {
      const answer = await this.page.autosave.run(
        () =>
          characterRequest<CharacterRehydratedResponse>(
            `/api/v1/characters/${this.characterId()}?action=rehydrate`,
            { method: 'POST' },
            'The rehydrate request failed.',
          ),
        'The character could not be rehydrated.',
      );
      if (!answer) return;
      await this.page.reload();
      this.invalidateLists();
      const { restored } = answer;
      this.toasts.success(
        restored
          ? `${name} is awake again — ${restored.memories} memories, ${restored.documents} papers and ${restored.blobs} photographs unpacked.`
          : `${name} is awake again.`,
      );
      // The dialog says them, and stays until it is read; without a bundle there is no dialog.
      this.wakeWarnings.set(answer.warnings ?? []);
      if (answer.archiveBundleFileId) this.leftoverBundleId.set(answer.archiveBundleFileId);
      else for (const warning of answer.warnings ?? []) this.toasts.warning(warning);
    } finally {
      this.rehydrating.set(false);
    }
  }

  protected onBundleDiscarded(): void {
    this.toasts.success('The bundle is off the shelf.');
  }

  protected readonly remove = async (options: CharacterDeleteOptions): Promise<void> => {
    const failure = 'The character could not be deleted.';
    const { name } = this.character();
    const id = this.characterId();
    await this.page.autosave.flush();
    const result = await this.page.autosave.run(() => deleteCharacter(id, options, failure), failure);
    if (!result) return;
    this.dialog.set(null);
    // Images that were to go and did not are no plain success.
    this.toasts[result.keptImages ? 'warning' : 'success'](deletionSummary(result, name));
    this.invalidateLists();
    // It has left its groups, whose cards count their members.
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.groups.all });
    // The page goes first: while it is up it would only read the character again.
    this.back.emit();
    this.queryClient.removeQueries({ queryKey: queryKeys.characters.detail(id) });
  };
}

/**
 * The one character page (`/aurora/<id>`): what a character is, editable where
 * it sits, in six sections under a sticky header with the one save status.
 * Every control saves itself; a dialog is the only place with a Save button.
 *
 * The Characters tab draws it in place of the shelf; the `character` tab kind
 * draws it alone (`character-tab-view.ts`). A vault that cannot be read
 * answers 503, and its report and repair are shown instead.
 *
 * @example
 * <qt-character-page [characterId]="id" [openChat]="true" (back)="close()" />
 */
@Component({
  selector: 'qt-character-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HiddenPlaceholder, LoadedCharacterPage, VaultRepairCard],
  host: { class: 'contents' },
  template: `
    @if (character(); as one) {
      @if (hidden()) {
        <div class="flex min-h-screen items-center justify-center qt-bg-muted"><qt-hidden-placeholder /></div>
      } @else {
        @for (id of [characterId()]; track id) {
          <qt-loaded-character-page
            [characterId]="id"
            [character]="one"
            [initialSection]="initialSection()"
            [initialAnchor]="initialAnchor()"
            [openChat]="openChat()"
            (back)="back.emit()"
          />
        }
      }
    } @else if (query.isLoading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text">Loading character…</p>
      </div>
    } @else if (vaultBroken()) {
      <qt-vault-repair-card [characterId]="characterId()" (back)="back.emit()" />
    } @else {
      <div class="flex min-h-screen items-center justify-center">
        <div class="text-center">
          <p class="mb-4 text-lg qt-text-destructive">{{ query.error() ? 'This character could not be loaded.' : 'This character could not be found.' }}</p>
          <button type="button" class="qt-action" (click)="back.emit()">← Back to Characters</button>
        </div>
      </div>
    }
  `,
})
export class CharacterPage {
  readonly characterId = input.required<string>();
  /** The section to open on (a deep link's, already checked). */
  readonly initialSection = input<CharacterPageSection>();
  /** A card to open and scroll to (a deep link's, already checked). */
  readonly initialAnchor = input<string>();
  /** Open the New Chat dialog once the character is read. */
  readonly openChat = input(false);
  readonly back = output<void>();

  private readonly hidesByTags = inject(HIDES_BY_TAGS);
  protected readonly query = injectCharacter(this.characterId);
  protected readonly character = computed(() => (this.query.data() as Character | undefined) ?? null);
  protected readonly hidden = computed(() => this.hidesByTags(this.character()?.tags ?? []));
  protected readonly vaultBroken = computed(() => {
    const error = this.query.error();
    return error instanceof ApiFetchError && error.status === 503;
  });
}
