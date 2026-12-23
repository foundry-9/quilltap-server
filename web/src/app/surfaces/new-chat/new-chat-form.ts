import {
  ChangeDetectionStrategy,
  Component,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { resolveDefaultSystemPromptId } from '@/lib/characters/default-system-prompt';
import { STAFF_AVATARS } from '@/lib/chat/staff-display-names';
import { CONCIERGE_STATES, type ConciergeState } from '@/lib/concierge/chat-override';
import {
  CONCIERGE_STATE_PRESENTATION,
  conciergeToneTextClass,
} from '@/lib/services/dangerous-content/concierge-state-presentation';
import { settingsGroupHref } from '@/lib/settings/hrefs';
import { foldedFieldsInUse, offeredCharacterScenarios, scenarioPresetBody } from '@/lib/ui/new-chat/form-fields';

import { injectUserCharacterNames } from '../../data/user-character-names';
import { RichEditor } from '../../editor/rich-editor';
import { Icon } from '../../ui/icon';
import { ImageProfilePicker } from '../../ui/image-profile-picker';
import { booleanCodec, persistentState } from '../../ui/persistent-state';
import { SubpromptPicker } from '../character/subprompts/subprompt-picker';
import { DisguiseSelector } from '../disguises/disguise-selector';
import { ScenarioBrowserDialog } from '../scenarios/scenario-browser-dialog';
import { ScenarioBuilderDialog } from '../scenarios/scenario-builder-dialog';
import { injectScenarioRefBody } from '../scenarios/scenario-ref-body';
import { ScenarioSelect } from '../scenarios/scenario-select';
import { TimestampConfigCard } from '../settings-cards/chat/timestamp-config-card';
import { OutfitSelector, type OutfitSelectorCharacter } from '../wardrobe/outfit-selector';
import { AutonomousRoomCard } from './autonomous-room-card';
import { NewChatStore } from './new-chat-store';

/** Whether **More options** was left open, remembered per browser (React's key). */
const MORE_OPTIONS_STORAGE_KEY = 'quilltap:new-chat:more-options-open';

/**
 * The New Chat form: the port of `NewChatForm`
 * (`components/new-chat/NewChatForm.tsx`). Every value it shows and every
 * change it makes goes through {@link NewChatStore}: what it shows is the
 * server's casting defaults with the operator's overrides laid over them, and
 * each control writes an override, never a default.
 *
 * The slots of other lanes are marked in the template where React draws the
 * piece, each with what it reads and what it calls: the off-duty hint (L5).
 * The scenario text is the rich editor alone; the Markdown field's toolbar and
 * source view are L8's.
 */
@Component({
  selector: 'qt-new-chat-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AutonomousRoomCard,
    DisguiseSelector,
    Icon,
    ImageProfilePicker,
    OutfitSelector,
    RichEditor,
    ScenarioBrowserDialog,
    ScenarioBuilderDialog,
    ScenarioSelect,
    SubpromptPicker,
    TimestampConfigCard,
  ],
  host: { class: 'block new-chat-form space-y-6' },
  template: `
    <!-- Always shown: the connection profile and, with the picker folded, who
         the operator chats as (the cast picker sits above the form; the
         project picker follows this card). -->
    @if (showEssentials()) {
      <div class="rounded-xl border qt-border-default qt-bg-card p-6 space-y-4">
        @if (store.profiles().length === 0) {
          <div class="rounded-lg border qt-border-warning/50 qt-bg-warning/10 p-3 qt-text-warning">
            <p class="qt-label">No connection profiles available</p>
            <p class="mt-1 qt-body-sm">
              <a [href]="connectionsHref" class="underline hover:no-underline">Add an AI provider</a>
              to start a chat.
            </p>
          </div>
        }

        @if (single(); as sc) {
          <div>
            <label for="new-chat-profile" class="mb-2 qt-label">Connection Profile *</label>
            <select
              #profile
              id="new-chat-profile"
              [disabled]="store.creating()"
              class="qt-select"
              (change)="store.setConnectionProfile(sc.character.id, profile.value)"
            >
              <option value="" [selected]="!sc.connectionProfileId">Select a profile</option>
              @for (row of store.profiles(); track row.id) {
                <option [value]="row.id" [selected]="row.id === sc.connectionProfileId">{{ row.name }}{{ row.modelName ? ' (' + row.modelName + ')' : '' }}</option>
              }
            </select>
          </div>
        }

        @if (showChattingAs()) {
          <div class="flex flex-wrap items-center justify-between gap-2" data-testid="new-chat-chatting-as">
            <p class="qt-body"><span class="qt-label">Chatting as</span> {{ playedNames() }}</p>
            <button
              type="button"
              [disabled]="store.creating()"
              class="qt-button qt-button-ghost qt-button-sm"
              (click)="pickerAsked.emit()"
            >
              Change
            </button>
          </div>
        }
      </div>
    }

    @if (!store.continuationFromChatId() && store.availableProjects().length > 0) {
      <div class="rounded-lg border qt-border-default qt-bg-card/50 p-3 space-y-2">
        <label for="new-chat-project-select" class="qt-text-xs qt-text-muted">File this chat under a project</label>
        <div class="flex items-center gap-3">
          <div
            class="w-6 h-6 rounded flex items-center justify-center flex-shrink-0"
            [style.background-color]="store.project()?.color || 'var(--color-muted)'"
          >
            <qt-icon name="folder" class="w-3 h-3 qt-text-secondary" />
          </div>
          <select
            #projectChoice
            id="new-chat-project-select"
            [disabled]="store.creating()"
            class="qt-select flex-1 min-w-0"
            (change)="store.selectedProjectId.set(projectChoice.value || null)"
          >
            <option value="" [selected]="!store.selectedProjectId()">— None (General) —</option>
            @for (p of store.availableProjects(); track p.id) {
              <option [value]="p.id" [selected]="p.id === store.selectedProjectId()">{{ p.name }}</option>
            }
          </select>
        </div>
      </div>
    } @else if (store.project(); as project) {
      <div class="rounded-lg border qt-border-default qt-bg-card/50 p-3">
        <div class="flex items-center gap-3">
          <div
            class="w-6 h-6 rounded flex items-center justify-center flex-shrink-0"
            [style.background-color]="project.color || 'var(--color-muted)'"
          >
            <qt-icon name="folder" class="w-3 h-3 qt-text-secondary" />
          </div>
          <div class="min-w-0">
            <p class="qt-text-xs qt-text-muted">In project</p>
            <p class="qt-body truncate">{{ project.name }}</p>
          </div>
        </div>
      </div>
    }

    <div>
      <button
        type="button"
        [attr.aria-expanded]="moreOptionsOpen()"
        aria-controls="new-chat-more-options"
        [disabled]="isAutonomous()"
        class="qt-button qt-button-ghost qt-button-sm inline-flex items-center gap-1.5"
        (click)="toggleMoreOptions()"
      >
        <qt-icon [name]="moreOptionsOpen() ? 'chevron-down' : 'chevron-right'" class="w-4 h-4" />
        More options
      </button>
      @if (!moreOptionsOpen() && foldedInUse().length > 0) {
        <p data-testid="new-chat-more-options-in-use" class="mt-1 qt-text-xs qt-text-muted">Set inside: {{ foldedInUse().join(', ') }}</p>
      }
    </div>

    <!-- The fold. "hidden" on a wrapper with no display class of its own, so the
         grid inside cannot override it; closed, it is out of the tab order and
         the accessibility tree but still there, so typed text survives. -->
    <div id="new-chat-more-options" [hidden]="!moreOptionsOpen()">
      <div class="grid grid-cols-1 md:grid-cols-2 gap-6 items-stretch">
        <!-- Left card: Character Customization -->
        <div class="rounded-xl border qt-border-default qt-bg-card p-6 space-y-4">
          <h3 class="qt-section-title">Character Customization</h3>

          @if (single(); as sc) {
            @if ((sc.character.systemPrompts?.length ?? 0) > 1) {
              <div>
                <label for="new-chat-system-prompt" class="mb-2 qt-label">System Prompt</label>
                <select
                  #prompt
                  id="new-chat-system-prompt"
                  [disabled]="store.creating()"
                  class="qt-select"
                  (change)="store.setSystemPrompt(sc.character.id, prompt.value || null)"
                >
                  <option value="" [selected]="!sc.selectedSystemPromptId">Use Default</option>
                  @for (row of sc.character.systemPrompts; track row.id) {
                    <option [value]="row.id" [selected]="row.id === sc.selectedSystemPromptId">{{ row.name }}{{ row.id === defaultPromptId() ? ' (Default)' : '' }}</option>
                  }
                </select>
              </div>
            }
            <div>
              <span class="mb-2 qt-label">Subprompts</span>
              <qt-subprompt-picker
                [characterId]="sc.character.id"
                [characterName]="sc.character.name"
                [selectedIds]="sc.selectedSubpromptIds ?? []"
                [disabled]="store.creating()"
                (changed)="store.setSubprompts(sc.character.id, $event)"
              />
            </div>
          }

          @if (store.roleplayTemplates().length > 0) {
            <div>
              <label for="new-chat-roleplay-template" class="mb-2 qt-label">Roleplay Template</label>
              <select
                #template
                id="new-chat-roleplay-template"
                [disabled]="store.creating()"
                class="qt-select"
                (change)="store.setRoleplayTemplate(template.value || null)"
              >
                <option value="" [selected]="!state().roleplayTemplateId">No Template{{ store.defaultRoleplayTemplateId() === null ? ' (default)' : '' }}</option>
                @for (row of store.roleplayTemplates(); track row.id) {
                  <option [value]="row.id" [selected]="row.id === state().roleplayTemplateId">{{ row.name }}{{ row.isBuiltIn ? ' (Built-in)' : '' }}{{ row.id === store.defaultRoleplayTemplateId() ? ' (default)' : '' }}</option>
                }
              </select>
              <p class="qt-text-xs qt-text-muted mt-1">
                Sets how prose, dialogue, and asides are dressed for this conversation. You may
                change your mind later from the chat’s own sidebar.
              </p>
            </div>
          }

          <div>
            <span class="mb-2 qt-label">Image Generation Profile (Optional)</span>
            @if (store.imageProfiles().length > 0) {
              <qt-image-profile-picker
                [value]="state().imageProfileId || null"
                [characterId]="imageCharacterId()"
                [userCharacterId]="store.playedSeats()[0]?.character?.id"
                (chosen)="store.setImageProfile($event)"
              />
            } @else {
              <p class="qt-text-xs qt-text-muted">No image profiles configured.</p>
            }
          </div>

          <!-- The Concierge: settle the chat's state before the first word is
               spoken, so the opening greeting is generated under it. -->
          <div>
            <label for="new-chat-concierge" class="mb-2 qt-label">
              <span class="flex items-center gap-1.5">
                The Concierge
                <qt-icon [name]="concierge().icon" class="w-3.5 h-3.5" [class]="conciergeTone()" />
              </span>
            </label>
            <select
              #conciergeChoice
              id="new-chat-concierge"
              [disabled]="store.creating() || !store.conciergeOnDuty()"
              class="qt-select"
              (change)="setConciergeState(conciergeChoice.value)"
            >
              @for (value of conciergeStates; track value) {
                <option [value]="value" [selected]="value === state().conciergeState">{{ presentation[value].label }}{{ value === store.conciergeDefaultState() ? ' (default)' : '' }}</option>
              }
            </select>
            @if (store.conciergeOnDuty()) {
              <p class="qt-text-xs qt-text-muted mt-1">{{ concierge().detail }}</p>
            }
            <!-- Slot, when he is off duty: ConciergeOffDutyHint (components/chat, L5), with the
                 classes "block qt-text-xs qt-text-muted mt-1". -->
          </div>

          <div>
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
              <label for="new-chat-scenario-select" class="qt-label">Starting Scenario (Optional)</label>
              <button
                type="button"
                [disabled]="store.creating() || store.profiles().length === 0"
                class="qt-button-secondary qt-button-sm inline-flex items-center gap-1.5"
                (click)="asking.set(true)"
              >
                <img [src]="hostAvatar" alt="" class="h-4 w-4 rounded-full" />
                Ask the Host to set the scene
              </button>
            </div>
            <qt-scenario-select
              selectId="new-chat-scenario-select"
              browsable
              [selection]="state().scenarioSelection"
              [projectScenarios]="store.projectScenarios()"
              [generalScenarios]="store.generalScenarios()"
              [groupScenarios]="store.groupScenarios()"
              [characterScenarios]="characterScenarios()"
              [characterDefaultScenarioId]="store.singleLlm()?.character?.defaultScenarioId ?? null"
              [disabled]="store.creating()"
              (changed)="store.setScenarioSelection($event)"
              (browseAsked)="browsing.set(true)"
            />
            @if (browsing()) {
              <qt-scenario-browser-dialog
                [hierarchy]="hierarchy()"
                (picked)="store.setScenarioSelection($event)"
                (closed)="browsing.set(false)"
              />
            }
            <label class="mb-2 flex items-center gap-2 text-xs qt-text-muted">
              <input
                #archived
                type="checkbox"
                [checked]="store.showArchivedScenarios()"
                [disabled]="store.creating()"
                class="qt-checkbox"
                (change)="store.showArchivedScenarios.set(archived.checked)"
              />
              Show archived
            </label>
            @if (overriddenDefault(); as own) {
              <p class="mb-2 text-xs qt-text-muted">
                Using the project default. Character default:
                <button
                  type="button"
                  class="underline hover:no-underline qt-text-primary"
                  [disabled]="store.creating()"
                  (click)="store.replaceScenario({ kind: 'character', scenarioId: own.id })"
                >{{ own.title }}</button>
                — click to switch.
              </p>
            }
            @if (presetBody(); as body) {
              <div class="rounded-lg border qt-border-default qt-bg-muted/40 px-3 py-2 text-sm qt-text-secondary whitespace-pre-wrap">{{ body }}</div>
            }
            @if (hasPreset()) {
              <p class="mb-1 mt-2 text-xs qt-text-muted">Your notes here are added beneath the scenario above.</p>
            }
            <div
              class="rounded-lg border qt-border-default qt-bg-card qt-shadow-sm overflow-clip focus-within:outline-none focus-within:ring-2 focus-within:ring-ring"
              role="group"
              [attr.aria-label]="notesLabel()"
            >
              <!-- Slot: the Markdown field's toolbar and source view (components/markdown-editor, L8). -->
              <qt-rich-editor
                [value]="openingNotes"
                [disabled]="store.creating()"
                [ariaLabel]="notesLabel()"
                lineHeight="1.6"
                minHeight="6rem"
                (changed)="notesTyped()"
              />
            </div>
            @if (asking()) {
              <!-- Loaded when the Host is asked. -->
              @defer (on immediate) {
                <qt-scenario-builder-dialog
                  usable
                  [cast]="builderCast()"
                  [projectId]="projectId()"
                  [projectName]="store.project()?.name"
                  (used)="store.useBuiltScene($event)"
                  (saved)="store.builtSceneSaved($event)"
                  (closed)="asking.set(false)"
                />
              }
            }
          </div>

          @if (outfitCharacters().length > 0) {
            <qt-outfit-selector
              [characters]="outfitCharacters()"
              [disabled]="store.creating()"
              [sourceChatId]="store.continuationFromChatId()"
              [previousOutfitSummary]="store.defaults()?.previousOutfits"
              [defaultModes]="store.defaults()?.outfitModes"
              [projectId]="store.selectedProjectId()"
              (selectionsChanged)="store.setOutfitSelections($event)"
            />
          }
          @if (outfitCharacters().length > 0) {
            <qt-disguise-selector
              [characters]="outfitCharacters()"
              [defaultModes]="store.defaults()?.disguiseModes"
              [previousDisguises]="store.defaults()?.previousDisguises"
              [disabled]="store.creating()"
              [projectId]="store.selectedProjectId()"
              (selectionsChanged)="store.setDisguiseSelections($event)"
            />
          }

          @if (!isAutonomous()) {
            <div>
              <label class="flex items-center gap-2 cursor-pointer">
                <input
                  #portraits
                  type="checkbox"
                  [checked]="state().avatarGenerationEnabled"
                  [disabled]="store.creating()"
                  class="qt-checkbox"
                  (change)="store.setAvatarGeneration(portraits.checked)"
                />
                <span class="qt-text-small">Auto-generate character avatars</span>
              </label>
              <p class="qt-text-xs qt-text-muted mt-1">Generate new portraits when outfits change (uses image API)</p>
            </div>
          }
        </div>

        <!-- Right card: Date and time (chat) or Autonomous Room (autonomous) -->
        @if (isAutonomous()) {
          <qt-autonomous-room-card
            [value]="state().autonomous"
            [settingsHint]="store.autonomousSettingsHint()"
            [disabled]="store.creating()"
            (changed)="store.updateAutonomous($event)"
          />
        } @else {
          <div class="rounded-xl border qt-border-default qt-bg-card p-6 space-y-4">
            <h3 class="qt-section-title">Date and time</h3>
            <qt-timestamp-config-card
              compact
              [config]="state().timestampConfig"
              [disabled]="store.creating()"
              (changed)="store.setTimestampConfig($event)"
            />
          </div>
        }
      </div>
    </div>
  `,
})
export class NewChatForm {
  /**
   * The cast picker is folded: the form then draws the single LLM character's
   * own controls and names who the operator chats as, with **Change**.
   */
  readonly pickerFolded = input(false, { transform: booleanAttribute });
  /** **Change** was pressed: open the picker. */
  readonly pickerAsked = output<void>();

  protected readonly store = inject(NewChatStore);
  protected readonly state = this.store.state;
  private readonly characterName = injectUserCharacterNames();
  private readonly editor = viewChild.required(RichEditor);

  protected readonly connectionsHref = settingsGroupHref('connections');
  protected readonly hostAvatar = STAFF_AVATARS.host ?? '/images/avatars/host-avatar.webp';
  protected readonly conciergeStates = CONCIERGE_STATES;
  // Label, icon, tone and sentence all come from the table the Salon sidebar's
  // control reads. Its `hint` ("Change it from the Salon sidebar…") is left
  // out: the reader is looking at the control that sets it.
  protected readonly presentation = CONCIERGE_STATE_PRESENTATION;

  protected readonly isAutonomous = computed(() => this.state().autonomous.enabled);
  /** The single LLM character, when the form draws that character's controls. */
  protected readonly single = computed(() => (this.pickerFolded() ? this.store.singleLlm() : null));
  /** Whose tagged image profiles come first: the one LLM character, else the first of the cast. */
  protected readonly imageCharacterId = computed(
    () => this.store.singleLlm()?.character.id || this.store.selectedCharacters()[0]?.character.id || undefined,
  );
  protected readonly defaultPromptId = computed(() => {
    const single = this.single();
    return single ? resolveDefaultSystemPromptId(single.character) : null;
  });
  protected readonly playedNames = computed(() =>
    this.store.playedSeats().map((sc) => this.characterName(sc.character)).join(', '),
  );
  /** The seats to dress: those the AI voices first, then the played ones. */
  protected readonly outfitCharacters = computed<OutfitSelectorCharacter[]>(() =>
    [...this.store.selectedCharacters().filter((sc) => sc.controlledBy === 'llm'), ...this.store.playedSeats()].map(
      ({ character, controlledBy }) => ({
        id: character.id,
        name: character.name,
        isUserControlled: controlledBy === 'user',
      }),
    ),
  );
  protected readonly showChattingAs = computed(
    () => this.pickerFolded() && !this.isAutonomous() && this.store.playedSeats().length > 0,
  );
  protected readonly showEssentials = computed(
    () => this.store.profiles().length === 0 || Boolean(this.single()) || this.showChattingAs(),
  );

  protected readonly concierge = computed(() => CONCIERGE_STATE_PRESENTATION[this.state().conciergeState]);
  protected readonly conciergeTone = computed(() => conciergeToneTextClass(this.concierge().tone));

  // --- The scenario ----------------------------------------------------------

  private readonly ownScenarios = computed(() => this.store.singleLlm()?.character.scenarios ?? []);
  /** The single LLM character's scenarios on offer: archived ones only when asked for, or already picked. */
  protected readonly characterScenarios = computed(() => {
    const selection = this.state().scenarioSelection;
    return offeredCharacterScenarios(
      this.ownScenarios(),
      this.store.showArchivedScenarios(),
      selection.kind === 'character' ? selection.scenarioId : null,
    );
  });
  protected readonly hasPreset = computed(() => this.state().scenarioSelection.kind !== 'custom');
  /**
   * The body behind the selection. Looked up in the whole of the character's
   * list, so one the form points at keeps its preview once archived. A pick
   * from another shelf has no body in these lists; it is read by ref.
   */
  protected readonly presetBody = computed(() => {
    const selection = this.state().scenarioSelection;
    if (selection.kind === 'store') return this.storePreview.data()?.scenario.body ?? null;
    return scenarioPresetBody(selection, {
      projectScenarios: this.store.projectScenarios(),
      generalScenarios: this.store.generalScenarios(),
      groupScenarios: this.store.groupScenarios(),
      characterScenarios: this.ownScenarios(),
    });
  });
  private readonly storePreview = injectScenarioRefBody(() => {
    const selection = this.state().scenarioSelection;
    return selection.kind === 'store' ? selection : null;
  });

  /** The scenario browser is open. */
  protected readonly browsing = signal(false);
  /** The Host's Scenario Builder is open. */
  protected readonly asking = signal(false);
  protected readonly projectId = computed(() => this.store.selectedProjectId() ?? this.store.project()?.id ?? null);
  /** The shelves the dropdown already offers. */
  protected readonly hierarchy = computed(() => ({
    projectId: this.projectId(),
    groupIds: [...new Set(this.store.groupScenarios().map((s) => s.groupId))],
    characterId: this.store.singleLlm()?.character.id ?? null,
  }));
  protected readonly builderCast = computed(() =>
    this.store.selectedCharacters().map(({ character }) => ({ id: character.id, name: character.name })),
  );
  /** The character's own default, when the project's is what is showing. */
  protected readonly overriddenDefault = computed(() => {
    if (this.state().scenarioSelection.kind !== 'project') return null;
    const id = this.store.singleLlm()?.character.defaultScenarioId;
    return (id && this.characterScenarios()?.find((s) => s.id === id)) || null;
  });
  protected readonly notesLabel = computed(() =>
    this.hasPreset() ? 'Additional scenario notes' : 'Starting scenario',
  );
  /** The editor owns its text from here on; see `scenarioRevision`. */
  protected readonly openingNotes = untracked(this.state).scenario;

  // --- More options ----------------------------------------------------------
  // Everything but the cast, the connection profile, the seat and the project
  // folds away. An autonomous room holds its settings in here, so the fold is
  // forced open in that mode without touching the remembered choice.

  private readonly moreOptionsChosen = persistentState(MORE_OPTIONS_STORAGE_KEY, false, booleanCodec);
  protected readonly moreOptionsOpen = computed(() => this.moreOptionsChosen() || this.isAutonomous());

  /** Folded fields that hold something, named under the closed fold so nothing rides along unseen. */
  protected readonly foldedInUse = computed(() =>
    foldedFieldsInUse({
      singleLlm: this.single(),
      state: this.state(),
      overrides: this.store.overrides(),
      hasTemplates: this.store.roleplayTemplates().length > 0,
      hasCast: this.store.selectedCharacters().length > 0,
      conciergeDefaultState: this.store.conciergeDefaultState(),
    }),
  );

  constructor() {
    // The scenario text was replaced from outside the editor: show the new text.
    let shown = untracked(this.store.scenarioRevision);
    effect(() => {
      const revision = this.store.scenarioRevision();
      if (revision === shown) return;
      shown = revision;
      untracked(() => this.editor().setMarkdown(this.state().scenario));
    });
  }

  protected toggleMoreOptions(): void {
    this.moreOptionsChosen.update((open) => !open);
  }

  protected setConciergeState(value: string): void {
    this.store.setConciergeState(value as ConciergeState);
  }

  protected notesTyped(): void {
    this.store.setScenarioNotes(this.editor().getMarkdown());
  }
}
