import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, computed, effect, inject, linkedSignal, signal, viewChild } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { errorSentence } from '@/lib/api/contract/errors';
import type { CastingDefaults } from '@/lib/chat/opening/defaults.types';
import { getErrorMessage } from '@/lib/error-utils';
import { orderProfilesByChatUse, resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { DisguiseSelection } from '@/lib/schemas/disguise.types';
import { disguisesAsBefore } from '@/lib/ui/disguises/ledger-overlay';
import { castingDefaultsUrl } from '@/lib/ui/new-chat/new-chat-form';
import { compareTitles } from '@/lib/utils/title-sort';

import { injectCharactersList } from '../../data/characters-list';
import { injectConnectionProfiles } from '../../data/profiles';
import { postArrival } from '../../data/salon-turn';
import { Avatar } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { MarkdownField } from '../../ui/markdown-field';
import { Modal, ModalFooter, ModalHeaderActions } from '../../ui/modal';
import { ProviderModelBadge } from '../../ui/provider-model-badge';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';
import { SummonFromLoreModal } from '../character-new/summon/summon-from-lore-modal';
import { DisguiseSelector } from '../disguises/disguise-selector';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { OutfitSelector, type OutfitSelection } from '../wardrobe/outfit-selector';
import { CreateNpcDialog } from './create-npc-dialog';
import { RoomSeats } from './room-seats';

/** The "Controlled By" choice that is the operator, not a profile. */
const USER_IMPERSONATION_VALUE = '__user_impersonation__';

interface ProfileRow {
  id: string;
  name: string;
  provider: string;
  modelName: string;
}

/**
 * Brings another character into the chat: the port of `AddCharacterDialog`.
 * Who, who plays them, what they may know of what was said, how they came, what
 * they wear and as whom they arrive. The arrival is told in the Green Room.
 *
 * Opened with `{ asOperator: true }`, a character is the operator's to play
 * unless they say otherwise (the seatless chat's notice).
 */
@Component({
  selector: 'qt-add-character-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    Avatar,
    CreateNpcDialog,
    DisguiseSelector,
    Icon,
    MarkdownField,
    Modal,
    ModalFooter,
    ModalHeaderActions,
    NgTemplateOutlet,
    OutfitSelector,
    ProviderModelBadge,
    Spinner,
    SummonFromLoreModal,
  ],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Add Character to Chat"
      maxWidth="2xl"
      [busy]="adding()"
      [dirty]="joinScenario().trim() !== ''"
      footerClass="qt-dialog-footer-default flex items-center justify-end gap-3"
      (closed)="dialog.close()"
    >
      <ng-container qtModalHeaderActions>
        <button type="button" aria-label="Close" class="qt-button qt-button-ghost p-2" [disabled]="adding()" (click)="dialog.close()">
          <qt-icon name="close" class="w-6 h-6" />
        </button>
      </ng-container>

      @if (roster.isLoading()) {
        <div class="qt-loading-state py-12"><qt-spinner class="h-8 w-8 qt-text-brand" /></div>
      } @else {
        <div class="space-y-6">
          <div>
            <span class="qt-label mb-2">Select Character</span>
            <input
              #search
              type="text"
              aria-label="Search characters"
              placeholder="Search characters..."
              class="qt-input mb-3"
              [value]="term()"
              [disabled]="adding()"
              (input)="term.set(search.value)"
            />
            <div class="grid grid-cols-2 sm:grid-cols-3 gap-3 max-h-64 overflow-y-auto p-1">
              @if (offered().regular.length === 0 && offered().npcs.length === 0) {
                <div class="col-span-full text-center py-8 qt-text-secondary">
                  {{ term() ? 'No matching characters found' : 'All your characters are already in this chat' }}
                </div>
              } @else {
                @for (character of offered().regular; track character.id) {
                  <ng-container [ngTemplateOutlet]="option" [ngTemplateOutletContext]="{ $implicit: character }" />
                }
                @if (offered().npcs.length > 0) {
                  <div class="col-span-full flex items-center gap-2 my-2">
                    <div class="flex-1 border-t qt-border-default"></div>
                    <span class="qt-text-xs qt-text-secondary font-medium">NPCs</span>
                    <div class="flex-1 border-t qt-border-default"></div>
                  </div>
                  @for (character of offered().npcs; track character.id) {
                    <ng-container [ngTemplateOutlet]="option" [ngTemplateOutletContext]="{ $implicit: character }" />
                  }
                }
                <button type="button" [class]="makerClass" [disabled]="adding()" (click)="creating.set(true)">
                  <div class="flex items-center gap-3">
                    <div class="w-10 h-10 flex items-center justify-center rounded qt-bg-primary/10 qt-text-brand flex-shrink-0">
                      <qt-icon name="user-plus" class="w-6 h-6" />
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="font-semibold qt-text-brand truncate">Create New NPC</div>
                      <div class="qt-text-xs qt-text-secondary truncate">Add an ad-hoc character</div>
                    </div>
                  </div>
                </button>
                <button type="button" [class]="makerClass" [disabled]="adding()" (click)="summoning.set(true)">
                  <div class="flex items-center gap-3">
                    <div class="w-10 h-10 flex items-center justify-center rounded qt-bg-primary/10 qt-text-brand flex-shrink-0">
                      <qt-icon name="sparkles" class="w-6 h-6" />
                    </div>
                    <div class="min-w-0 flex-1">
                      <div class="font-semibold qt-text-brand truncate">Summon from Lore</div>
                      <div class="qt-text-xs qt-text-secondary truncate">Conjure a soul from your worldbuilding notes</div>
                    </div>
                  </div>
                </button>
              }
            </div>
          </div>

          @if (selectedId()) {
            <div>
              <label for="qt-add-character-profile" class="qt-label mb-2">Controlled By</label>
              <select #profile id="qt-add-character-profile" class="qt-select" [disabled]="adding()" (change)="picked.set(profile.value || null)">
                <option value="" [selected]="!controlledBy()">Select who controls this character...</option>
                <option [value]="userValue" [selected]="byOperator()">User (you will type for this character)</option>
                <optgroup label="LLM Backends">
                  @for (row of profiles.data() ?? []; track row.id) {
                    <option [value]="row.id" [selected]="row.id === controlledBy()">{{ row.name }} ({{ row.provider }}: {{ row.modelName }})</option>
                  }
                </optgroup>
              </select>
              @if (selectedProfile(); as row) {
                <div class="mt-1"><qt-provider-model-badge [provider]="row.provider" [modelName]="row.modelName" size="sm" /></div>
              }
              @if ((profiles.data() ?? []).length === 0) {
                <p class="text-sm qt-text-warning mt-1">No connection profiles available. Create one in Settings to use LLM control.</p>
              }
            </div>

            <div class="flex items-start gap-3">
              <input #history id="hasHistoryAccess" type="checkbox" class="mt-1 qt-checkbox" [checked]="hasHistoryAccess()" [disabled]="adding()" (change)="hasHistoryAccess.set(history.checked)" />
              <div>
                <label for="hasHistoryAccess" class="text-sm qt-text-primary cursor-pointer">Include chat history in context</label>
                <p class="qt-text-xs mt-0.5">
                  If checked, this character will see messages from before they joined. If unchecked, they will only see messages from their
                  join point onward.
                </p>
              </div>
            </div>

            <div>
              <span class="qt-label mb-2">How did they join? <span class="qt-text-secondary font-normal">(optional)</span></span>
              <p class="qt-text-xs mb-2">
                The Host tells the newcomer how they came to join — but only one who arrives without the chat’s history. Grant history access
                above and this note is set aside.
              </p>
              <qt-markdown-field ariaLabel="Join scenario" minHeight="6rem" [value]="joinScenario()" [disabled]="adding()" (changed)="joinScenario.set($event)" />
            </div>

            <!-- One round each per character, so a choice made for one is not another's. -->
            @for (character of arriving(); track character.id) {
              <qt-outfit-selector
                [characters]="arriving()"
                [disabled]="adding()"
                [chatId]="session.chatId()"
                [defaultModes]="defaults.data()?.outfitModes ?? null"
                (selectionsChanged)="outfit.set($event[0] ?? null)"
              />
              <qt-disguise-selector
                [characters]="arriving()"
                [disabled]="adding()"
                [chatId]="session.chatId()"
                [defaultModes]="disguiseModes()"
                [previousDisguises]="returning()?.previous ?? null"
                (selectionsChanged)="disguise.set($event[0] ?? null)"
              />
            }
          }
        </div>
      }

      <ng-container qtModalFooter>
        <button type="button" class="qt-button qt-button-secondary" [disabled]="adding()" (click)="dialog.close()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="adding() || !selectedId() || !controlledBy()" (click)="add()">
          @if (adding()) {
            <qt-spinner class="h-4 w-4" />
            Adding...
          } @else {
            <qt-icon name="plus" class="w-4 h-4" />
            Add Character
          }
        </button>
      </ng-container>
    </qt-modal>

    <ng-template #option let-character>
      <button
        type="button"
        class="p-3 rounded-lg border text-left transition-all disabled:opacity-50 disabled:cursor-not-allowed"
        [class]="
          selectedId() === character.id
            ? 'qt-border-primary qt-bg-primary/10 ring-2 qt-ring-brand'
            : 'qt-border-default hover:qt-border-primary/50 hover:qt-bg-muted/50'
        "
        [disabled]="adding()"
        (click)="selectedId.set(character.id)"
      >
        <div class="flex items-center gap-3">
          <qt-avatar [name]="character.name" [src]="character" size="md" styleOverride="RECTANGULAR" />
          <div class="min-w-0 flex-1">
            <div class="font-semibold qt-text truncate">{{ character.name }}</div>
            @if (character.title) {
              <div class="qt-text-xs italic truncate">{{ character.title }}</div>
            }
          </div>
          @if (selectedId() === character.id) {
            <qt-icon name="check-circle" class="w-5 h-5 qt-text-brand flex-shrink-0" />
          }
        </div>
      </button>
    </ng-template>

    <!-- Each lies over this one, and has the clicks and the Escape while it is there (#171). -->
    @if (creating()) {
      <qt-create-npc-dialog (created)="choose($event)" (closed)="creating.set(false)" />
    }
    @if (summoning()) {
      <qt-summon-from-lore-modal (summoned)="choose($event)" (closed)="summoning.set(false)" />
    }
  `,
})
export class AddCharacterDialog {
  protected readonly dialog = inject<SalonDialogRef<{ asOperator?: boolean } | undefined>>(SalonDialogRef);
  protected readonly session = inject(SalonSession);
  private readonly seats = inject(RoomSeats);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly search = viewChild<ElementRef<HTMLInputElement>>('search');

  protected readonly userValue = USER_IMPERSONATION_VALUE;
  protected readonly makerClass =
    'p-3 rounded-lg border border-dashed qt-border-default hover:qt-border-primary/50 hover:qt-bg-primary/5 transition-all disabled:opacity-50 disabled:cursor-not-allowed';

  protected readonly roster = injectCharactersList();
  protected readonly profiles = injectConnectionProfiles<ProfileRow>({ select: orderProfilesByChatUse });

  protected readonly term = signal('');
  protected readonly selectedId = signal<string | null>(null);
  protected readonly hasHistoryAccess = signal(false);
  protected readonly joinScenario = signal('');
  protected readonly adding = signal(false);
  protected readonly creating = signal(false);
  protected readonly summoning = signal(false);

  /** Who may be brought in: nobody already here, by name. */
  protected readonly offered = computed(() => {
    const here = new Set(
      (this.session.chat()?.participants ?? []).filter((p) => p.type === 'CHARACTER' && !p.removedAt).map((p) => p.character?.id),
    );
    const term = this.term().toLowerCase();
    const found = (this.roster.data() ?? [])
      .filter((c) => !here.has(c.id) && (!term || c.name.toLowerCase().includes(term) || c.title?.toLowerCase().includes(term)))
      .sort((a, b) => compareTitles(a.name, b.name));
    return { regular: found.filter((c) => c.npc !== true), npcs: found.filter((c) => c.npc === true) };
  });
  protected readonly selected = computed(() => this.roster.data()?.find((c) => c.id === this.selectedId()) ?? null);

  // --- who plays them ---------------------------------------------------------------------

  /** The operator's own choice for this character: kept through a re-read of either list (#274), and not carried to another. */
  protected readonly picked = linkedSignal<string | null, string | null>({ source: this.selectedId, computation: () => null });
  protected readonly controlledBy = computed(() => {
    if (this.picked()) return this.picked();
    if (this.dialog.payload?.asOperator) return USER_IMPERSONATION_VALUE;
    const rows = this.profiles.data() ?? [];
    return resolveDefaultConnectionProfileId(this.selected(), rows) ?? rows[0]?.id ?? null;
  });
  protected readonly byOperator = computed(() => this.controlledBy() === USER_IMPERSONATION_VALUE);
  protected readonly selectedProfile = computed(() => this.profiles.data()?.find((row) => row.id === this.controlledBy() && row.provider));

  // --- how they arrive ------------------------------------------------------------------------

  protected readonly outfit = linkedSignal<string | null, OutfitSelection | null>({ source: this.selectedId, computation: () => null });
  protected readonly disguise = linkedSignal<string | null, DisguiseSelection | null>({ source: this.selectedId, computation: () => null });

  /** The server's own rule for this arrival, shown as where the choices start; nothing is sent unless one is changed. */
  protected readonly defaults = injectQuery(() => {
    const characterIds = this.selectedId() ?? '';
    const filters = {
      characterIds,
      userCharacterIds: this.byOperator() ? characterIds : '',
      projectId: null,
      continuationFromChatId: null,
      chatType: 'salon' as const,
    };
    return {
      queryKey: queryKeys.casting.defaults(filters),
      queryFn: ({ signal: abort }: { signal: AbortSignal }) => apiFetch<{ defaults: CastingDefaults }>(castingDefaultsUrl(filters), { signal: abort }),
      select: (data: { defaults: CastingDefaults }) => data.defaults,
      enabled: characterIds !== '',
    };
  });
  /** A seat given up in disguise comes back in it unless the operator says otherwise. */
  protected readonly returning = computed(() => {
    const id = this.selectedId();
    const before = id ? disguisesAsBefore(this.session.disguises(), id) : null;
    return id && before?.previous[id] ? before : null;
  });
  protected readonly disguiseModes = computed(() => this.returning()?.modes ?? this.defaults.data()?.disguiseModes ?? null);
  protected readonly arriving = computed(() => {
    const character = this.selected();
    return character ? [{ id: character.id, name: character.name, isUserControlled: this.byOperator() }] : [];
  });

  constructor() {
    effect((onCleanup) => {
      const box = this.search()?.nativeElement;
      if (!box) return;
      const timer = setTimeout(() => box.focus(), 100);
      onCleanup(() => clearTimeout(timer));
    });
  }

  /** One just made or summoned, to be added with the usual choices. */
  protected choose(characterId: string): void {
    this.creating.set(false);
    this.summoning.set(false);
    this.selectedId.set(characterId);
  }

  protected async add(): Promise<void> {
    const characterId = this.selectedId();
    const controlledBy = this.controlledBy();
    if (!characterId || !controlledBy) return;
    const name = this.selected()?.name;
    const byOperator = this.byOperator();
    const convertToSalon = byOperator && this.session.isAutonomousRoom();
    if (convertToSalon && !(await this.seats.confirmConversion(name ?? 'this character'))) return;

    this.adding.set(true);
    try {
      const joinScenario = this.joinScenario().trim();
      const outfitSelection = this.outfit();
      const disguiseSelection = this.disguise();
      const response = await this.session.data.changing(
        postArrival(this.session.chatId(), {
          type: 'CHARACTER',
          characterId,
          controlledBy: byOperator ? 'user' : 'llm',
          hasHistoryAccess: this.hasHistoryAccess(),
          ...(convertToSalon ? { convertToSalon } : {}),
          ...(byOperator ? {} : { connectionProfileId: controlledBy }),
          ...(joinScenario ? { joinScenario } : {}),
          ...(outfitSelection ? { outfitSelection } : {}),
          ...(disguiseSelection ? { disguiseSelection } : {}),
          narrate: true,
        }),
      );
      if (!response.ok) throw new Error(errorSentence(await response.json().catch(() => null)) ?? 'Failed to add character');

      this.toasts.success(`${name || 'Character'} has joined the chat`);
      if (convertToSalon) void this.queryClient.invalidateQueries({ queryKey: queryKeys.system.autonomousRooms });
      if (response.headers.get('content-type')?.includes('text/event-stream')) {
        this.session.beginGreenRoom(`${name || 'A newcomer'} arrives`);
        void this.session.streams.readGreenRoom(response);
      }
      void this.session.data.fetchChat();
      this.dialog.close();
    } catch (err) {
      const message = getErrorMessage(err, 'Failed to add character');
      console.error('[AddCharacterDialog] Error adding character', { error: message });
      this.toasts.error(message);
    } finally {
      this.adding.set(false);
    }
  }
}
