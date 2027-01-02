import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked, viewChild } from '@angular/core';
import { QueryClient, hashKey } from '@tanstack/angular-query';

import type { CharacterListResponse, CharacterListRow } from '@/lib/api/contract/responses/characters';
import { deleteCharacter, deletionSummary, type CharacterDeleteOptions } from '@/lib/characters/delete-character';
import { compareForShelf } from '@/lib/characters/shelf-order';
import { getErrorMessage } from '@/lib/error-utils';
import { deleteGroupQuestion } from '@/lib/groups/group-page';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { AuroraTabPayload } from '@/lib/workspace/types';

import { injectCharactersList, type CharactersListFilters } from '../../data/characters-list';
import { injectConnectionProfiles } from '../../data/profiles';
import { injectSubsystemBackgroundStyle } from '../../theme/subsystem-info';
import { DialogService } from '../../ui/dialog.service';
import { EmptyStatePanel } from '../../ui/empty-state';
import { Icon } from '../../ui/icon';
import { injectLoadFailure } from '../../ui/load-failure';
import { PageTitle } from '../../ui/page-title';
import { HIDES_BY_TAGS } from '../../ui/quick-hide-rule';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceTabRef, inTabDrilldown } from '../../workspace/workspace-tab';
import { CharacterPage } from '../character/character-page';
import { DisguisesDialog } from '../disguises/disguises-dialog';
import { CharacterCard, type CardProfile, type CharacterSwitch } from './character-card';
import { CharacterDeleteDialog } from './character-delete-dialog';
import { CharacterImportDialog } from './character-import-dialog';
import { CreateGroupDialog, type NewGroup } from './groups/create-group-dialog';
import { GroupDetail } from './groups/group-detail';
import { injectAuroraGroups } from './groups/groups-data';
import { GroupsGrid } from './groups/groups-grid';
import { refusalMessage } from './refusal-message';
import { ResetBuiltinsDialog } from './reset-builtins-dialog';
import { SummonFromLoreDialog } from './summon-from-lore-dialog';

/** The field each switch turns, and what is said when it will not. */
const SWITCHES = {
  favorite: { field: 'isFavorite', failure: 'Failed to toggle favorite' },
  'toggle-carina': { field: 'canBeCarina', failure: 'Failed to toggle Carina eligibility' },
  'toggle-controlled-by': { field: 'controlledBy', failure: 'Failed to toggle controlled-by' },
} as const satisfies Record<CharacterSwitch, { field: keyof CharacterListRow; failure: string }>;

const NO_CHARACTERS: CharacterListRow[] = [];
const WITH_ARCHIVED: CharactersListFilters = { archived: 'include' };

/**
 * The Characters tab: the groups, every character as a card, and what is done to
 * them from the shelf.
 *
 * A character or a group opens in place of the list, and Back returns to it.
 * The tab's payload may ask for a group (`/aurora/groups/<id>`); a character's
 * own address opens the `character` tab instead (lane L11).
 */
@Component({
  selector: 'qt-aurora-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CharacterCard,
    CharacterDeleteDialog,
    CharacterImportDialog,
    CharacterPage,
    CreateGroupDialog,
    EmptyStatePanel,
    GroupDetail,
    GroupsGrid,
    Icon,
    PageTitle,
    ResetBuiltinsDialog,
    SummonFromLoreDialog,
  ],
  host: { class: 'contents' },
  template: `
    @if (openCharacter(); as opened) {
      <!-- Tracked by its id, so another character makes a new page and carries no draft across. -->
      @for (id of [opened.id]; track id) {
        @defer (on immediate) {
          <qt-character-page [characterId]="id" [openChat]="opened.chat" (back)="openCharacter.set(null)" />
        } @placeholder {
          <p class="qt-text-muted p-8 text-center">Loading character…</p>
        }
      }
    } @else if (openGroup()) {
      <!-- Tracked by its id, so a deep link to another group makes a new page and carries no draft across. -->
      @for (groupId of [openGroup()]; track groupId) {
        @defer (on immediate) {
          <qt-group-detail #groupPage [groupId]="groupId ?? ''" (closed)="closeGroup()" />
        } @placeholder {
          <p class="qt-text-muted p-8 text-center">Loading group…</p>
        }
      }
    } @else if (list.isLoading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text">Loading characters...</p>
      </div>
    } @else if (loadFailure(); as message) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text-destructive">Error: {{ message }}</p>
      </div>
    } @else {
      <div class="character-page qt-page-container qt-text" [style]="backgroundStyle()">
        <div class="flex flex-wrap items-center justify-between gap-4 border-b qt-border-default/60 pb-6">
          <qt-page-title kind="aurora" headingClass="qt-page-title" />
          <div class="flex flex-wrap gap-3">
            <button
              type="button"
              class="qt-button qt-toolbar-button"
              [class.qt-toolbar-button-active]="showArchived()"
              [title]="showArchived() ? 'Tuck the archived characters back out of sight' : 'Show characters resting in the archive'"
              (click)="showArchived.set(!showArchived())"
            >
              <qt-icon name="folder" class="w-4 h-4" />
              {{ showArchived() ? 'Hide Archived' : 'Show Archived' }}
            </button>
            <button
              type="button"
              class="qt-button qt-toolbar-button"
              title="Reset built-in characters to first-run defaults"
              (click)="openDialog.set('reset')"
            >
              Reset Built-in Characters
            </button>
            <button type="button" class="qt-button qt-toolbar-button" (click)="openDialog.set('import')">
              Import from SillyTavern
            </button>
            <button
              type="button"
              class="qt-button qt-toolbar-button"
              title="AI generation of character from any text source"
              (click)="openDialog.set('summon')"
            >
              Summon From Lore
            </button>
            <button
              type="button"
              class="qt-button qt-toolbar-button"
              title="The library of false faces: General's shelf, and every character's, group's and project's"
              (click)="disguises.open()"
            >
              <qt-icon name="mask" class="w-4 h-4" />
              Disguises
            </button>
            <button
              type="button"
              class="qt-button qt-toolbar-button"
              title="Create a new group"
              (click)="openDialog.set('group')"
            >
              Create Group
            </button>
            <a href="/aurora/new" class="qt-button qt-button-primary">Create Character</a>
          </div>
        </div>

        <!-- Always drawn, so the grid can invite a first group. -->
        <div class="mt-8">
          <h2 class="qt-heading-2 mb-6 qt-text">Groups</h2>
          <qt-groups-grid
            [groups]="groups.groups()"
            (createAsked)="openDialog.set('group')"
            (deleteAsked)="deleteGroup($event)"
            (opened)="showGroup($event)"
          />
        </div>

        @if (shelf().length === 0) {
          <qt-empty-state-panel rootClass="character-empty-state">
            <p class="mb-4 text-lg qt-text-secondary">No characters yet</p>
            <a href="/aurora/new" class="qt-text-primary hover:qt-text-brand/80">Create your first character</a>
          </qt-empty-state-panel>
        } @else {
          <div class="character-card-grid mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
            @for (character of shelf(); track character.id) {
              <qt-character-card
                [character]="character"
                [profile]="profileOf(character)"
                (opened)="openCharacter.set({ id: character.id, chat: false })"
                (chatAsked)="openCharacter.set({ id: character.id, chat: true })"
                (switched)="flip(character.id, $event)"
                (deleteAsked)="deleting.set(character)"
              />
            }
          </div>
        }

        @switch (openDialog()) {
          @case ('import') {
            <qt-character-import-dialog
              [importing]="importing()"
              (submitted)="importCharacter($event)"
              (closed)="openDialog.set(null)"
            />
          }
          @case ('reset') {
            <qt-reset-builtins-dialog
              [resetting]="resetting()"
              (confirmed)="resetBuiltins()"
              (closed)="openDialog.set(null)"
            />
          }
          @case ('summon') {
            <qt-summon-from-lore-dialog (summoned)="refresh()" (closed)="openDialog.set(null)" />
          }
          @case ('group') {
            <qt-create-group-dialog
              [creating]="creatingGroup()"
              (submitted)="createGroup($event)"
              (closed)="openDialog.set(null)"
            />
          }
        }
        @if (deleting(); as character) {
          <qt-character-delete-dialog
            [characterId]="character.id"
            [characterName]="character.name"
            [deleteWith]="deleteChosen"
            (closed)="deleting.set(null)"
          />
        }
      </div>
    }
  `,
})
export class AuroraView {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly hidesByTags = inject(HIDES_BY_TAGS);
  private readonly tab = inject(WorkspaceTabRef, { optional: true });
  protected readonly disguises = inject(DisguisesDialog);
  protected readonly backgroundStyle = injectSubsystemBackgroundStyle('aurora');

  /** Apart from the tab: an open character renames the tab, and a new title is not a link followed again (#1038). */
  private readonly payload = computed(() => this.tab?.tab().payload as AuroraTabPayload | undefined);
  private readonly drilldown = inTabDrilldown(() => this.payload()?.groupId);
  /** The group drawn. It follows the drill-down, once the page it would replace has been asked. */
  protected readonly openGroup = signal(this.drilldown.selectedId());
  /** By its name in the template: by its class, the page would be loaded with the shelf. */
  private readonly groupPage = viewChild<GroupDetail>('groupPage');
  private askingGroupPage = false;
  /** The character shown in place of the shelf, and whether New Chat opens over it. */
  protected readonly openCharacter = signal<{ id: string; chat: boolean } | null>(null);
  protected readonly groups = injectAuroraGroups();

  protected readonly openDialog = signal<'import' | 'reset' | 'summon' | 'group' | null>(null);
  protected readonly deleting = signal<CharacterListRow | null>(null);
  protected readonly resetting = signal(false);
  protected readonly creatingGroup = signal(false);
  protected readonly importing = signal(false);

  // The list leaves archived characters out unless asked; each answer is
  // cached under its own key.
  protected readonly showArchived = signal(false);
  private readonly filters = computed(() => (this.showArchived() ? WITH_ARCHIVED : undefined));
  protected readonly list = injectCharactersList<CharacterListRow>(this.filters);
  protected readonly loadFailure = injectLoadFailure(this.list, 'The list of characters', 'An error occurred');
  protected readonly shelf = computed(() =>
    (this.list.data() ?? NO_CHARACTERS).filter((character) => !this.hidesByTags(character.tags)).sort(compareForShelf),
  );

  private readonly profiles = injectConnectionProfiles<CardProfile & { id: string }>({ staleTime: Infinity });

  constructor() {
    // A deep link has asked this tab for another group.
    effect(() => {
      const asked = this.drilldown.selectedId();
      untracked(() => {
        if (asked !== this.openGroup()) void this.followDrilldown();
      });
    });
  }

  /**
   * Opens a group in place of the shelf, or the shelf again with null. A group
   * takes the place of an open character too: a badge on that character's own
   * page leads here (#1038), and the page saves its fields as it goes.
   */
  protected showGroup(id: string | null): void {
    this.drilldown.selectedId.set(id);
    this.openGroup.set(id);
    if (id !== null) this.openCharacter.set(null);
  }

  /** Back to the shelf, unless a link asked for another group while the question stood: that is where the page goes. */
  protected closeGroup(): void {
    if (!this.askingGroupPage) this.showGroup(null);
  }

  /** Turns to the group asked for, unless the one drawn has unsaved edits the person will not part with (#875). */
  private async followDrilldown(): Promise<void> {
    // One question at a time: its answer goes for whichever group was asked for last.
    if (this.askingGroupPage) return;
    this.askingGroupPage = true;
    try {
      const mayTurn = (await this.groupPage()?.mayLeave()) ?? true;
      this.showGroup(mayTurn ? this.drilldown.selectedId() : this.openGroup());
    } finally {
      this.askingGroupPage = false;
    }
  }

  protected profileOf(character: CharacterListRow): CardProfile | null {
    const id = character.defaultConnectionProfileId;
    return id ? (this.profiles.data()?.find((profile) => profile.id === id) ?? null) : null;
  }

  /** Every reading of the list: both archive filters, and the characters' own reads. */
  protected refresh(): Promise<void> {
    return this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.all });
  }

  /**
   * A switch on a card: the server answers with the row, whose one field goes
   * into the list shown. The other lists (the archived filter's, the partner
   * picker's) and the character's own page read theirs again (#874).
   */
  protected async flip(id: string, action: CharacterSwitch): Promise<void> {
    const { field, failure } = SWITCHES[action];
    const listKey = queryKeys.characters.list(this.filters());
    try {
      const { character } = await apiFetch<{ character: CharacterListRow }>(`/api/v1/characters/${id}?action=${action}`, {
        method: 'POST',
      });
      this.queryClient.setQueryData<CharacterListResponse>(
        listKey,
        (previous) =>
          previous && {
            ...previous,
            characters: previous.characters.map((row) => (row.id === id ? { ...row, [field]: character[field] } : row)),
          },
      );
      const shown = hashKey(listKey);
      void this.queryClient.invalidateQueries({
        queryKey: queryKeys.characters.lists,
        predicate: (query) => query.queryHash !== shown,
      });
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(id) });
    } catch (err) {
      this.toasts.error(refusalMessage(err, failure));
    }
  }

  /** Runs for the delete dialog, which stays busy until it settles. */
  protected readonly deleteChosen = async (options: CharacterDeleteOptions): Promise<void> => {
    const character = this.deleting();
    if (!character) return;
    try {
      const result = await deleteCharacter(character.id, options, 'Failed to delete character');
      await this.refresh();
      // It has left its groups, whose cards count their members.
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.groups.all });
      this.deleting.set(null);
      // Images that were to go and did not are no plain success.
      this.toasts[result.keptImages ? 'warning' : 'success'](deletionSummary(result, 'Character'));
    } catch (err) {
      this.toasts.error(getErrorMessage(err, 'Failed to delete character'));
    }
  };

  protected async createGroup({ name, description }: NewGroup): Promise<void> {
    this.creatingGroup.set(true);
    try {
      const group = await this.groups.createGroup(name, description);
      if (!group) return;
      this.openDialog.set(null);
      this.showGroup(group.id);
    } finally {
      this.creatingGroup.set(false);
    }
  }

  /** The trash on a group's card asks first, naming the group (#272). */
  protected async deleteGroup(id: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: deleteGroupQuestion(id, this.groups.groups()),
      confirmLabel: 'Delete group',
      tone: 'danger',
    });
    if (confirmed) await this.groups.deleteGroup(id);
  }

  protected async importCharacter(form: FormData): Promise<void> {
    // A second press while the first is on its way would make a second character (#877).
    if (this.importing()) return;
    this.importing.set(true);
    try {
      await apiFetch('/api/v1/characters?action=import', { method: 'POST', body: form });
      await this.refresh();
      this.openDialog.set(null);
      this.toasts.success('Character imported successfully!');
    } catch (err) {
      this.toasts.error("Failed to import character. Make sure it's a valid SillyTavern PNG or JSON file.");
      console.error('Failed to import character', { error: getErrorMessage(err) });
    } finally {
      this.importing.set(false);
    }
  }

  protected async resetBuiltins(): Promise<void> {
    this.resetting.set(true);
    try {
      await apiFetch('/api/v1/characters?action=reset-builtins', { method: 'POST' });
      await this.refresh();
      this.openDialog.set(null);
      this.toasts.success('Built-in characters reset successfully.');
    } catch (err) {
      this.toasts.error(refusalMessage(err, 'Failed to reset built-in characters'));
      console.error('Failed to reset built-in characters', { error: getErrorMessage(err) });
    } finally {
      this.resetting.set(false);
    }
  }
}
