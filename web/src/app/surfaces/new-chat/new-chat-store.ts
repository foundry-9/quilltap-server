import { Injectable, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { QueryClient, injectMutation, injectQuery, keepPreviousData } from '@tanstack/angular-query';

import type { CastingDefaults } from '@/lib/chat/opening/defaults.types';
import type { ConciergeState } from '@/lib/concierge/chat-override';
import { getErrorMessage } from '@/lib/error-utils';
import { orderProfilesByChatUse } from '@/lib/llm/profile-usage';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { DisguiseSelection } from '@/lib/schemas/disguise.types';
import type { TimestampConfig } from '@/lib/schemas/settings.types';
import { settingsCardHref } from '@/lib/settings/hrefs';
import { toAutonomousSettingsHint } from '@/lib/ui/new-chat/autonomous-settings-hint';
import { defaultSeatPlan } from '@/lib/ui/new-chat/default-seat';
import { castWithScenario, savedSceneSelection } from '@/lib/ui/new-chat/form-fields';
import { newChatBlocker } from '@/lib/ui/new-chat/new-chat-blocker';
import {
  applyDefaultSeatPlan,
  castForRoom,
  castWithPlayed,
  castWithSeatPlayed,
  castingDefaultsFilters,
  castingDefaultsUrl,
  conciergeStateByDefault,
  createChatRequest,
  defaultSeatKey,
  flattenGroupScenarios,
  hasTypedNewChatWork,
  initialOverridesFrom,
  newChatFormState,
  seat,
  seededCast,
  toPickerProject,
  toScenarioOptions,
  toTemplateOption,
  withoutCharacterScenario,
  type GroupScenariosResponse,
  type RefetchedScenarioTiers,
} from '@/lib/ui/new-chat/new-chat-form';
import type {
  Character,
  ConnectionProfile,
  ImageProfile,
  NewChatAutonomousState,
  NewChatOverrides,
  Project,
  SelectedCharacter,
} from '@/lib/ui/new-chat/types';
import { withArchivedParam } from '@/lib/ui/scenario/archived-query';
import type { SavedScenarioTarget } from '@/lib/ui/scenario/saved-target';
import type { GroupScenarioOption, ScenarioOption, ScenarioSelection } from '@/lib/ui/scenario/scenario-selection';
import type { OutfitSelection } from '@/lib/ui/wardrobe/outfit-selection';

import { injectCharactersList } from '../../data/characters-list';
import { injectChatSettings } from '../../data/chat-settings';
import { injectConnectionProfiles, injectImageProfiles, injectRoleplayTemplates } from '../../data/profiles';
import { injectProjects } from '../../data/projects';
import { RealtimeService } from '../../data/realtime.service';
import { ToastService } from '../../ui/toast.service';
import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { NewChatRequest } from './new-chat-request';

/** One scenario tier's read: its key, its request and what it becomes. */
interface TierRead<T> {
  queryKey: readonly unknown[];
  queryFn: (context: { signal: AbortSignal }) => Promise<T>;
}

/** What a change of the cast or the overrides is written as: a function of the current one. */
type Change<T> = (previous: T) => T;

/**
 * The New Chat dialog's data and form state. The dialog provides one; the form,
 * the cast picker and the mode card read it. The rules are `lib/ui/new-chat/`.
 *
 * Reference data rides the shared query caches. What the chat would get if the
 * operator changed nothing comes from the server's `?action=casting-defaults`,
 * keyed by the cast: the client never works out a precedence chain. The form
 * shows `defaults ⊕ overrides`, and the create request carries the cast plus
 * the overrides alone; an absent key means "use the default", which is exactly
 * what the form showed.
 */
@Injectable()
export class NewChatStore {
  private readonly options = inject(NewChatRequest).options;
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly navigate = injectWorkspaceNavigate();

  readonly continuationFromChatId = computed(() => this.options().continuationFromChatId ?? null);

  // --- Form state ------------------------------------------------------------

  private readonly cast = signal<SelectedCharacter[]>([]);
  private readonly changes = signal<NewChatOverrides>(initialOverridesFrom(untracked(this.options)));
  private readonly autonomous = signal(untracked(this.options).initialAutonomous ?? false);
  private readonly seeded = signal(false);

  readonly selectedCharacters = this.cast.asReadonly();
  /** Only what the operator changed. */
  readonly overrides = this.changes.asReadonly();
  /** True once the cast has been seeded from the roster (the seat it chose is known). */
  readonly castSeeded = this.seeded.asReadonly();
  /** The live project choice; it follows the project the dialog was opened for when that changes. */
  readonly selectedProjectId = linkedSignal<string | null>(() => this.options().projectId ?? null);
  readonly showArchivedScenarios = signal(false);

  // --- Reference data --------------------------------------------------------

  private readonly charactersQuery = injectCharactersList<Character>();
  // Most used for chat first (lib/llm/profile-usage.ts).
  private readonly profilesQuery = injectConnectionProfiles<ConnectionProfile>({ select: orderProfilesByChatUse });
  private readonly imageProfilesQuery = injectImageProfiles<ImageProfile>();
  private readonly projectsQuery = injectProjects<Project>();
  private readonly templatesQuery = injectRoleplayTemplates<Parameters<typeof toTemplateOption>[0]>();
  private readonly settingsQuery = injectChatSettings();

  readonly characters = computed<Character[]>(() => this.charactersQuery.data() ?? []);
  readonly profiles = computed<ConnectionProfile[]>(() => this.profilesQuery.data() ?? []);
  readonly imageProfiles = computed<ImageProfile[]>(() => this.imageProfilesQuery.data() ?? []);
  readonly availableProjects = computed(() => (this.projectsQuery.data() ?? []).map(toPickerProject));
  readonly roleplayTemplates = computed(() => (this.templatesQuery.data() ?? []).map(toTemplateOption));
  readonly project = computed(() => this.availableProjects().find((p) => p.id === this.selectedProjectId()) ?? null);
  /** True until the roster and the connection profiles have loaded. */
  private readonly referencePending = computed(() => this.charactersQuery.isPending() || this.profilesQuery.isPending());
  /**
   * True until the cast has been seeded as well. A roster being re-read can be
   * drawn from the cache, but a cast picked from it before the seed would miss
   * the default seat.
   */
  readonly loading = computed(() => this.referencePending() || !this.seeded());

  // --- Scenario tiers --------------------------------------------------------

  /** The LLM cast, whose groups' scenarios are offered. */
  private readonly groupCharacterIds = computed(() =>
    this.cast()
      .filter((sc) => sc.controlledBy === 'llm')
      .map((sc) => sc.character.id)
      .sort()
      .join(','),
  );

  private readonly generalRead = computed<TierRead<{ scenarios: ScenarioOption[] }>>(() => {
    const archived = this.showArchivedScenarios();
    return {
      queryKey: queryKeys.scenarios.general(archived),
      queryFn: ({ signal }) => apiFetch(withArchivedParam('/api/v1/scenarios', archived), { signal }),
    };
  });
  private readonly projectRead = computed<TierRead<{ scenarios: ScenarioOption[] }>>(() => {
    const archived = this.showArchivedScenarios();
    const projectId = this.selectedProjectId();
    return {
      queryKey: queryKeys.scenarios.project(projectId ?? '', archived),
      queryFn: ({ signal }) =>
        apiFetch(withArchivedParam(`/api/v1/projects/${projectId}/scenarios`, archived), { signal }),
    };
  });
  private readonly groupRead = computed<TierRead<GroupScenariosResponse>>(() => {
    const archived = this.showArchivedScenarios();
    const ids = this.groupCharacterIds();
    return {
      queryKey: queryKeys.scenarios.group(ids, archived),
      queryFn: ({ signal }) =>
        apiFetch(
          withArchivedParam(`/api/v1/groups?action=scenarios&characterIds=${encodeURIComponent(ids)}`, archived),
          { signal },
        ),
    };
  });

  private readonly generalQuery = injectQuery(() => ({ ...this.generalRead(), select: toScenarioOptions }));
  private readonly projectQuery = injectQuery(() => ({
    ...this.projectRead(),
    select: toScenarioOptions,
    enabled: Boolean(this.selectedProjectId()),
  }));
  private readonly groupQuery = injectQuery(() => ({
    ...this.groupRead(),
    select: flattenGroupScenarios,
    enabled: this.groupCharacterIds().length > 0,
  }));

  readonly generalScenarios = computed<ScenarioOption[]>(() => this.generalQuery.data() ?? []);
  readonly projectScenarios = computed<ScenarioOption[]>(
    () => (this.selectedProjectId() ? this.projectQuery.data() : undefined) ?? [],
  );
  readonly groupScenarios = computed<GroupScenarioOption[]>(
    () => (this.groupCharacterIds() ? this.groupQuery.data() : undefined) ?? [],
  );

  // --- The casting defaults --------------------------------------------------

  private readonly castingFilters = computed(() =>
    castingDefaultsFilters({
      selectedCharacters: this.cast(),
      projectId: this.selectedProjectId(),
      continuationFromChatId: this.continuationFromChatId(),
      chatType: this.autonomous() ? 'autonomous' : 'salon',
    }),
  );
  private readonly castingQuery = injectQuery(() => {
    const filters = this.castingFilters();
    return {
      queryKey: queryKeys.casting.defaults(filters),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ defaults: CastingDefaults }>(castingDefaultsUrl(filters), { signal }),
      select: (data: { defaults: CastingDefaults }) => data.defaults,
      enabled: filters.characterIds.length > 0,
      // A cast change keeps the last defaults on screen until the new ones land.
      placeholderData: keepPreviousData,
    };
  });
  /** The server's defaults for this cast; null until the cast has one character. */
  readonly defaults = computed<CastingDefaults | null>(() =>
    this.cast().length > 0 ? (this.castingQuery.data() ?? null) : null,
  );

  // --- What the form shows ---------------------------------------------------

  /** defaults ⊕ overrides. */
  readonly state = computed(() => newChatFormState(this.changes(), this.defaults(), this.autonomous()));
  /** The template the chat would use untouched; labels that option "(default)". */
  readonly defaultRoleplayTemplateId = computed(() => this.defaults()?.roleplayTemplateId ?? null);
  /** The state a chat gets when none is named; labels that option "(default)". */
  readonly conciergeDefaultState = computed<ConciergeState>(() => conciergeStateByDefault(this.defaults()));
  /** False when the Concierge is off duty globally: the select is disabled. */
  readonly conciergeOnDuty = computed(() => this.settingsQuery.data()?.conciergeSettings?.enabled !== false);
  readonly autonomousSettingsHint = computed(() => toAutonomousSettingsHint(this.settingsQuery.data()));
  /** Why the chat cannot start as it stands, or null. */
  readonly blocker = computed(() => newChatBlocker(this.cast(), this.state().autonomous, this.profiles()));
  private readonly refused = signal(0);
  /** How many times starting was refused: the room's card then notes what it cannot read. */
  readonly refusals = this.refused.asReadonly();
  /** Whether closing would throw typed work away: the dialog's `dirty` (#619). */
  readonly hasTypedWork = computed(() =>
    hasTypedNewChatWork(
      this.state(),
      this.options().initialTimestampConfig ?? this.defaults()?.timestampConfig ?? null,
    ),
  );
  /** The one LLM character, when there is exactly one. */
  readonly singleLlm = computed(() => {
    const llm = this.cast().filter((sc) => sc.controlledBy === 'llm');
    return llm.length === 1 ? llm[0] : null;
  });
  /** Every seat the operator plays, in cast order. */
  readonly playedSeats = computed(() => this.cast().filter((sc) => sc.controlledBy === 'user'));

  private readonly creation = injectMutation(() => ({
    mutationFn: (body: Record<string, unknown>) =>
      apiFetch<{ chat: { id: string } }>('/api/v1/chats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
  }));
  readonly creating = this.creation.isPending;

  // Who was ticked when the operator switched to an autonomous room, for the
  // life of the dialog: switching back ticks them again.
  private rememberedPlayedIds: string[] = [];
  // The default seat rule's memory: the last key it answered, the cast it last
  // saw, and everyone the operator removed.
  private seatKey = '';
  private seenCastIds: string[] = [];
  private readonly dismissedIds = new Set<string>();

  constructor() {
    this.followRealtime();

    // The seat is chosen once, from the roster as it stands when the dialog
    // opens. A cached roster with a re-read in flight (a partner or "You play
    // this character" just changed on the character page) is waited out, or the
    // seed would latch the old answer.
    effect(() => {
      if (this.seeded() || this.referencePending() || this.charactersQuery.isFetching()) return;
      untracked(() => this.seedCast());
    });

    // The default seat rule for a cast changed by hand. It answers once per
    // key, so a seat the operator unticked stays unticked until the cast or
    // the mode changes, and it never adds back a character they removed.
    effect(() => {
      if (!this.seeded()) return;
      const cast = this.cast();
      const roster = this.characters();
      const autonomous = this.autonomous();
      untracked(() => this.applyDefaultSeat(cast, roster, autonomous));
    });
  }

  /**
   * A character's, project's or wardrobe's change can move a default (a new
   * default scenario, a changed outfit): re-read rather than poll.
   */
  private followRealtime(): void {
    const realtime = inject(RealtimeService);
    const refreshCasting = () => void this.queryClient.invalidateQueries({ queryKey: queryKeys.casting.all });
    realtime.onTopic('characters', () => {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.list() });
      refreshCasting();
    });
    realtime.onTopic('projects', () => {
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.projects.list() });
      refreshCasting();
    });
    realtime.onTopic('wardrobe', refreshCasting);
  }

  /** A continuation brings its own seats, so the default seat rule stands aside for one. */
  private isContinuationSeed(): boolean {
    const { initialSelectedCharacterIds, initialUserCharacterIds } = this.options();
    return Boolean(initialSelectedCharacterIds?.length || initialUserCharacterIds?.length);
  }

  private seedCast(): void {
    const { initialCharacterId, initialSelectedCharacterIds, initialUserCharacterIds, initialAutonomous } =
      this.options();
    const cast = seededCast({
      characters: this.characters(),
      profiles: this.profiles(),
      selectedIds: initialSelectedCharacterIds ?? [],
      playedIds: initialUserCharacterIds ?? [],
      characterId: initialCharacterId,
      autonomous: initialAutonomous ?? false,
    });
    if (!this.isContinuationSeed() && initialCharacterId && cast.length === 0) {
      console.warn('[NewChatStore] Seed character not in the roster', { initialCharacterId });
    }
    if (cast.length > 0) this.cast.set(cast);
    this.seeded.set(true);
  }

  private applyDefaultSeat(cast: SelectedCharacter[], roster: Character[], autonomous: boolean): void {
    const currentIds = cast.map((sc) => sc.character.id);
    for (const gone of this.seenCastIds) {
      if (!currentIds.includes(gone)) this.dismissedIds.add(gone);
    }
    this.seenCastIds = currentIds;
    const key = defaultSeatKey(cast, roster, autonomous);
    if (key === this.seatKey) return;
    this.seatKey = key;
    if (autonomous || this.isContinuationSeed()) return;
    if (cast.some((sc) => sc.controlledBy === 'user')) return;
    const plan = defaultSeatPlan(cast, roster, this.dismissedIds);
    if (!plan) return;
    console.debug('[NewChatStore] Applying the default seat', {
      kind: plan.kind,
      characterIds: plan.kind === 'tick' ? plan.characterIds : [plan.character.id],
    });
    this.cast.set(applyDefaultSeatPlan(cast, plan, this.profiles()));
  }

  // --- The cast --------------------------------------------------------------

  /** Add a character to the cast, or take them out. */
  toggleCharacter(character: Character): void {
    if (this.cast().some((sc) => sc.character.id === character.id)) {
      this.removeCharacter(character.id);
      return;
    }
    this.changes.update(withoutCharacterScenario);
    // In "Chat as" mode a "You play this character" character arrives ticked,
    // however many seats are already played (#466); everyone else, and
    // everyone in an autonomous room, arrives as an AI seat.
    const played = character.controlledBy === 'user' && !this.autonomous();
    this.cast.update((cast) => [...cast, seat(character, played ? 'user' : 'llm', this.profiles())]);
  }

  /** Take a character out. A character's own scenario leaves with the cast that offered it. */
  removeCharacter(characterId: string): void {
    this.changes.update(withoutCharacterScenario);
    this.cast.update((cast) => cast.filter((sc) => sc.character.id !== characterId));
  }

  /** Tick or untick a cast member as a character the operator plays. */
  setSeatPlayed(characterId: string, played: boolean): void {
    this.cast.update((cast) => castWithSeatPlayed(cast, characterId, played, this.profiles()));
  }

  setConnectionProfile(characterId: string, connectionProfileId: string): void {
    this.changeSeat(characterId, (sc) => ({ ...sc, connectionProfileId }));
  }

  setSystemPrompt(characterId: string, selectedSystemPromptId: string | null): void {
    this.changeSeat(characterId, (sc) => ({ ...sc, selectedSystemPromptId }));
  }

  setSubprompts(characterId: string, selectedSubpromptIds: string[]): void {
    this.changeSeat(characterId, (sc) => ({ ...sc, selectedSubpromptIds }));
  }

  private changeSeat(characterId: string, change: Change<SelectedCharacter>): void {
    this.cast.update((cast) => cast.map((sc) => (sc.character.id === characterId ? change(sc) : sc)));
  }

  /**
   * The mode: an autonomous room (true) or "Chat as" (false). Switching to a
   * room hands every played seat to the AI and remembers who was ticked;
   * switching back ticks them again.
   */
  setAutonomousEnabled(enabled: boolean): void {
    if (enabled === this.autonomous()) return;
    if (enabled) {
      const played = this.playedSeats().map((sc) => sc.character.id);
      if (played.length > 0) this.rememberedPlayedIds = played;
      this.cast.update((cast) => castForRoom(cast, this.profiles()));
    } else {
      this.cast.update((cast) => castWithPlayed(cast, this.rememberedPlayedIds, this.profiles()));
    }
    console.debug('[NewChatStore] Mode switched', { autonomous: enabled });
    this.autonomous.set(enabled);
  }

  // --- The overrides ---------------------------------------------------------

  setRoleplayTemplate(id: string | null): void {
    this.changes.update((prev) => ({ ...prev, roleplayTemplateId: id }));
  }

  /** Null is the operator's "No image generation", which must reach the server. */
  setImageProfile(id: string | null): void {
    this.changes.update((prev) => ({ ...prev, imageProfileId: id || null }));
  }

  setConciergeState(conciergeState: ConciergeState): void {
    this.changes.update((prev) => ({ ...prev, conciergeState }));
  }

  setTimestampConfig(timestampConfig: TimestampConfig): void {
    this.changes.update((prev) => ({ ...prev, timestampConfig }));
  }

  setAvatarGeneration(avatarGenerationEnabled: boolean): void {
    this.changes.update((prev) => ({ ...prev, avatarGenerationEnabled }));
  }

  /** The seats whose outfit the operator changed; the rest take the server's mode. */
  setOutfitSelections(selections: OutfitSelection[]): void {
    this.changes.update((prev) => withList(prev, 'outfitSelections', selections));
  }

  /** "Arrives as": only the rows the operator changed, as with the outfits. */
  setDisguiseSelections(selections: DisguiseSelection[]): void {
    this.changes.update((prev) => withList(prev, 'disguiseSelections', selections));
  }

  /** The room's schedule, caps, visibility and policy. */
  updateAutonomous(patch: Partial<NewChatAutonomousState>): void {
    const { enabled, ...fields } = patch;
    if (enabled !== undefined) this.setAutonomousEnabled(enabled);
    if (Object.keys(fields).length === 0) return;
    this.changes.update((prev) => ({ ...prev, autonomous: { ...prev.autonomous, ...fields } }));
  }

  // --- The scenario: one override, preset and notes together -----------------

  /** Pick a preset (or Custom). The typed notes stay, layered beneath it. */
  setScenarioSelection(selection: ScenarioSelection): void {
    this.changes.update((prev) => ({ ...prev, scenario: { selection, notes: prev.scenario?.notes ?? '' } }));
  }

  /** The notes as typed. Touching them pins the preset that is showing too. */
  setScenarioNotes(notes: string): void {
    const showing = this.state().scenarioSelection;
    this.changes.update((prev) => {
      if (notes === (prev.scenario?.notes ?? '')) return prev;
      return { ...prev, scenario: { selection: prev.scenario?.selection ?? showing, notes } };
    });
  }

  /** Pick a preset and clear the notes it replaces. */
  replaceScenario(selection: ScenarioSelection, notes = ''): void {
    this.changes.update((prev) => ({ ...prev, scenario: { selection, notes } }));
  }

  /** "Use this scene" in the Scenario Builder: the text becomes the custom scenario. */
  useBuiltScene(scene: string): void {
    this.replaceScenario({ kind: 'custom' }, scene);
  }

  /**
   * After the Scenario Builder files a scene: select it when this form now
   * offers it, and clear the custom text it replaces. Otherwise the text stays.
   */
  async builtSceneSaved(target: SavedScenarioTarget): Promise<void> {
    const fresh = await this.refetchScenarioTiers();
    const selection = savedSceneSelection(target, fresh, {
      projectId: this.selectedProjectId() ?? this.project()?.id ?? null,
      characterId: this.singleLlm()?.character.id ?? null,
    });
    if (!selection) return;
    // The character's scenario list rides on the character record, which the
    // form does not re-read; the new entry is added here so it can be selected.
    if (target.kind === 'character') this.cast.update((cast) => castWithScenario(cast, target));
    this.replaceScenario(selection);
  }

  /** Re-read the scenario tiers, and answer with what the picker now offers. */
  private async refetchScenarioTiers(): Promise<RefetchedScenarioTiers> {
    const read = async <T, R>(tier: TierRead<T>, pick: (data: T) => R): Promise<R | null> => {
      try {
        return pick(await this.queryClient.fetchQuery({ ...tier, staleTime: 0 }));
      } catch (error) {
        console.warn('[NewChatStore] Scenario tier refetch failed', {
          queryKey: tier.queryKey,
          error: getErrorMessage(error),
        });
        return null;
      }
    };
    const [general, project, group] = await Promise.all([
      read(this.generalRead(), toScenarioOptions),
      this.selectedProjectId() ? read(this.projectRead(), toScenarioOptions) : null,
      this.groupCharacterIds() ? read(this.groupRead(), flattenGroupScenarios) : null,
    ]);
    return { general, project, group };
  }

  // --- Create ----------------------------------------------------------------

  /** Starting was tried: if it cannot go ahead, the form shows where. */
  noteRefusal(): void {
    if (this.blocker()) this.refused.update((times) => times + 1);
  }

  /** Create the chat and go to it. Resolves whether there is one; a failure is already said. */
  async create(): Promise<boolean> {
    const blocker = this.blocker();
    if (blocker) {
      this.noteRefusal();
      console.warn("[NewChatStore] Start refused by the dialog's rules", { blocker });
      return false;
    }
    const autonomous = this.autonomous();
    const continuationFromChatId = this.continuationFromChatId();
    const body = createChatRequest({
      selectedCharacters: this.cast(),
      projectId: this.selectedProjectId(),
      continuationFromChatId,
      autonomous,
      overrides: this.changes(),
    });
    try {
      const { chat } = await this.creation.mutateAsync(body);
      if (autonomous) {
        this.toasts.success('Autonomous room created!');
        this.navigate(settingsCardHref('autonomous-rooms'));
      } else {
        this.toasts.success(continuationFromChatId ? 'Conversation continued in a new chat!' : 'Chat created!');
        // The new chat opens as a tab in place; the Salon runs the opening
        // when it opens a chat that has not had one.
        this.navigate(`/salon/${chat.id}`);
      }
      return true;
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to create chat');
      this.toasts.error(message);
      console.error('[NewChatStore] Failed to create chat', { error: message });
      return false;
    }
  }
}

/** The overrides with a list set, or left out when nothing in it was changed. */
function withList<K extends 'outfitSelections' | 'disguiseSelections'>(
  prev: NewChatOverrides,
  key: K,
  selections: NonNullable<NewChatOverrides[K]>,
): NewChatOverrides {
  if (selections.length > 0) return { ...prev, [key]: selections };
  if (!prev[key]) return prev;
  const next = { ...prev };
  delete next[key];
  return next;
}
