import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { withArchivedParam } from '@/lib/ui/scenario/archived-query';
import type { SavedScenarioTarget } from '@/lib/ui/scenario/saved-target';
import { HOST_AVATAR } from '@/lib/ui/scenario/scenario-builder';
import {
  scenarioSelectionToPayload,
  type CharacterScenario,
  type GroupScenarioOption,
  type ScenarioOption,
  type ScenarioSelection,
} from '@/lib/ui/scenario/scenario-selection';
import { postChatAction } from '@/lib/ui/salon/chat-actions';

import { IMAGES_HIDDEN } from '../../ui/avatar';
import { ToastService } from '../../ui/toast.service';
import { ScenarioBrowserDialog } from '../scenarios/scenario-browser-dialog';
import { ScenarioBuilderDialog } from '../scenarios/scenario-builder-dialog';
import { injectScenarioRefBody } from '../scenarios/scenario-ref-body';
import { ScenarioSelect } from '../scenarios/scenario-select';
import { SalonSession } from './salon-session';

/** `GET ?action=scenario-source`: where the chat's scene came from. */
interface ScenarioSource {
  source: { mountPointId: string; path: string } | null;
  owner: { scope: 'general' | 'project' | 'group' | 'character'; id: string | null; name: string } | null;
  scenarioName: string | null;
  scenarioId: string | null;
  exists: boolean;
  changed: boolean;
  notes: string | null;
}

interface GroupTier {
  groupId: string;
  groupName: string;
  scenarios: Omit<GroupScenarioOption, 'groupId' | 'groupName'>[];
}

/** A scene as the picker holds it: under Custom the text is the whole scene, under a preset the notes beneath it. */
interface Scene {
  selection: ScenarioSelection;
  text: string;
}

/**
 * The scene a chat runs on, and the picker that changes it: the port of
 * `ChatScenarioControl`, made of the scenario surface's parts (L20). The
 * drawer's Chat section (L4) mounts it, with `enabled` once the section has
 * been opened.
 *
 * What it shows is derived from the chat until a person picks something: the
 * recorded source is the authority; without one, a preset whose words are the
 * scene's; else the scene as custom text. So it settles as the tiers arrive,
 * and never moves a choice already made.
 *
 * @example
 * <qt-chat-scenario-control [enabled]="everOpened()" />
 */
@Component({
  selector: 'qt-chat-scenario-control',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenarioBrowserDialog, ScenarioBuilderDialog, ScenarioSelect],
  host: { class: 'qt-label block' },
  template: `
    <span class="block mb-1">Scenario</span>
    <qt-scenario-select
      selectId="chat-scenario-select"
      label="Scenario"
      selectClass="qt-select text-sm mb-2"
      browsable
      [selection]="scene().selection"
      [projectScenarios]="projectTier()"
      [generalScenarios]="generalTier()"
      [groupScenarios]="groupTier()"
      [characterScenarios]="soleCharacterId() ? characterTier() : null"
      [disabled]="saving()"
      (changed)="pick($event)"
      (browseAsked)="browsing.set(true)"
    />
    @if (source.data(); as from) {
      @if (from.source && from.owner) {
        <div class="mb-2 qt-text-secondary text-xs font-normal">
          From: <em>{{ from.owner.name }}</em> › <em>{{ from.scenarioName ?? from.source.path }}</em>
          @if (!from.exists) {
            — the shelf copy is gone
          } @else if (from.changed) {
            — the shelf copy has been revised
            <button type="button" class="qt-button-secondary qt-button-sm ml-1" [disabled]="saving()" (click)="reload()">Reload from source</button>
          }
        </div>
      }
    }
    <label class="flex items-center gap-2 mb-2 qt-text-secondary text-xs font-normal">
      <input #archived type="checkbox" class="qt-checkbox" [checked]="showArchived()" [disabled]="saving()" (change)="showArchived.set(archived.checked)" />
      Show archived
    </label>
    <button type="button" class="qt-button-secondary qt-button-sm inline-flex items-center gap-1.5 mb-2" [disabled]="saving()" (click)="building.set(true)">
      @if (!imagesHidden()) {
        <img [src]="hostAvatar" alt="" class="h-4 w-4 rounded-full" />
      }
      Ask the Host to set the scene
    </button>
    @if (scene().selection.kind === 'custom') {
      <textarea
        #whole
        rows="6"
        class="qt-textarea text-sm"
        placeholder="Set the scene for this conversation…"
        aria-label="Custom scenario text"
        [value]="scene().text"
        [disabled]="saving()"
        (input)="write(whole.value)"
      ></textarea>
    } @else {
      @if (previewBody(); as body) {
        <div class="max-h-40 overflow-y-auto rounded-lg border qt-border-default qt-bg-muted/40 px-2 py-1.5 text-xs qt-text-secondary whitespace-pre-wrap">{{ body }}</div>
      }
      <span class="block mt-2 mb-1 text-xs">Notes beneath the scene</span>
      <textarea
        #notes
        rows="3"
        class="qt-textarea text-sm"
        placeholder="Anything to add beneath the preset (optional)…"
        aria-label="Notes beneath the scene"
        [value]="scene().text"
        [disabled]="saving()"
        (input)="write(notes.value)"
      ></textarea>
    }
    <button type="button" class="qt-tool-palette-button mt-2" [disabled]="saving()" (click)="save()">
      {{ saving() ? 'Setting the scene…' : 'Change scenario' }}
    </button>
    <span class="block mt-1 qt-text-secondary text-xs">
      Changing the scene rewrites every character’s standing instructions, and the Host announces the revision to the company.
    </span>

    @if (browsing()) {
      <qt-scenario-browser-dialog [hierarchy]="hierarchy()" (picked)="pick($event)" (closed)="browsing.set(false)" />
    }
    @if (building()) {
      <qt-scenario-builder-dialog
        usable
        [cast]="cast()"
        [projectId]="projectId()"
        [projectName]="session.chat()?.projectName ?? null"
        [chatId]="session.chatId()"
        (used)="draft.set({ selection: { kind: 'custom' }, text: $event })"
        (saved)="builtSceneSaved($event)"
        (closed)="building.set(false)"
      />
    }
  `,
})
export class ChatScenarioControl {
  /** Reads nothing until it is wanted: the drawer's section has been opened. */
  readonly enabled = input(true);

  protected readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  protected readonly imagesHidden = inject(IMAGES_HIDDEN);
  protected readonly hostAvatar = HOST_AVATAR;

  protected readonly showArchived = signal(false);
  protected readonly saving = signal(false);
  protected readonly browsing = signal(false);
  protected readonly building = signal(false);
  /** What a person has picked or written in this sitting; null until then. */
  protected readonly draft = this.session.scenarioDraft;

  // --- who is in the room ---------------------------------------------------------

  protected readonly projectId = computed(() => this.session.chat()?.projectId ?? null);
  private readonly voicedIds = computed(() =>
    (this.session.chat()?.participants ?? [])
      .filter((p) => p.controlledBy !== 'user' && p.status !== 'removed' && p.character?.id)
      .map((p) => p.character!.id),
  );
  /** Only a room with one voiced character can offer a character's own scenes. */
  protected readonly soleCharacterId = computed(() => (this.voicedIds().length === 1 ? this.voicedIds()[0] : null));
  private readonly castKey = computed(() => [...this.voicedIds()].sort().join(','));
  protected readonly cast = computed(() =>
    (this.session.chat()?.participants ?? [])
      .filter((p) => p.status !== 'removed' && p.character?.id && !(p.character as { archivedAt?: string | null }).archivedAt)
      .map((p) => ({ id: p.character!.id, name: p.character!.name })),
  );

  // --- the four tiers -----------------------------------------------------------------

  private tier<T>(spec: () => { key: readonly unknown[]; url: string; wanted: boolean }) {
    return injectQuery(() => {
      const { key, url, wanted } = spec();
      return {
        queryKey: key,
        queryFn: ({ signal: abort }: { signal: AbortSignal }) => apiFetch<T>(withArchivedParam(url, this.showArchived()), { signal: abort }),
        enabled: this.enabled() && wanted,
      };
    });
  }
  private readonly general = this.tier<{ scenarios: ScenarioOption[] }>(() => ({
    key: queryKeys.scenarios.general(this.showArchived()),
    url: '/api/v1/scenarios',
    wanted: true,
  }));
  private readonly project = this.tier<{ scenarios: ScenarioOption[] }>(() => ({
    key: queryKeys.scenarios.project(this.projectId() ?? '', this.showArchived()),
    url: `/api/v1/projects/${this.projectId()}/scenarios`,
    wanted: !!this.projectId(),
  }));
  private readonly group = this.tier<{ groupScenarios: GroupTier[] }>(() => ({
    key: queryKeys.scenarios.group(this.castKey(), this.showArchived()),
    url: `/api/v1/groups?action=scenarios&characterIds=${encodeURIComponent(this.castKey())}`,
    wanted: this.castKey() !== '',
  }));
  private readonly character = this.tier<{ scenarios: CharacterScenario[] }>(() => ({
    key: queryKeys.scenarios.character(this.soleCharacterId() ?? '', this.showArchived()),
    url: `/api/v1/characters/${this.soleCharacterId()}/scenarios`,
    wanted: !!this.soleCharacterId(),
  }));
  protected readonly generalTier = computed(() => this.general.data()?.scenarios ?? []);
  protected readonly projectTier = computed(() => (this.projectId() ? (this.project.data()?.scenarios ?? []) : []));
  protected readonly groupTier = computed<GroupScenarioOption[]>(() =>
    (this.group.data()?.groupScenarios ?? []).flatMap(({ groupId, groupName, scenarios }) =>
      scenarios.map((scenario) => ({ ...scenario, groupId, groupName })),
    ),
  );
  protected readonly characterTier = computed(() => (this.soleCharacterId() ? (this.character.data()?.scenarios ?? []) : []));
  private readonly groupIds = computed(() => (this.group.data()?.groupScenarios ?? []).map((group) => group.groupId));
  protected readonly hierarchy = computed(() => ({
    projectId: this.projectId(),
    groupIds: this.groupIds(),
    characterId: this.soleCharacterId(),
  }));

  // --- the scene -----------------------------------------------------------------------

  protected readonly source = injectQuery(() => ({
    queryKey: queryKeys.chats.scenarioSource(this.session.chatId()),
    queryFn: ({ signal: abort }: { signal: AbortSignal }) =>
      apiFetch<ScenarioSource>(`/api/v1/chats/${this.session.chatId()}?action=scenario-source`, { signal: abort }),
    enabled: this.enabled() && !!this.session.chatId(),
  }));

  private readonly current = computed<Scene>(() => this.fromSource(this.source.data()) ?? this.fromText(this.session.chat()?.scenarioText));
  protected readonly scene = computed(() => this.draft() ?? this.current());

  /**
   * The recorded source, while its file is there: a save reads the file again,
   * so one that is gone would leave the chat with the notes alone.
   */
  private fromSource(info: ScenarioSource | undefined): Scene | null {
    if (!info?.source || !info.owner || !info.exists) return null;
    const { source, owner } = info;
    const text = info.notes ?? '';
    const { path } = source;
    if (owner.scope === 'general') return { selection: { kind: 'general', path }, text };
    if (owner.scope === 'project' && owner.id && owner.id === this.projectId()) return { selection: { kind: 'project', path }, text };
    if (owner.scope === 'group' && owner.id && this.groupIds().includes(owner.id)) {
      return { selection: { kind: 'group', groupId: owner.id, path }, text };
    }
    if (owner.scope === 'character' && owner.id && owner.id === this.soleCharacterId() && info.scenarioId) {
      return { selection: { kind: 'character', scenarioId: info.scenarioId }, text };
    }
    const name = info.scenarioName ?? path.replace(/^Scenarios\//, '').replace(/\.md$/i, '');
    return { selection: { kind: 'store', mountPointId: source.mountPointId, path, label: `${owner.name} › ${name}` }, text };
  }

  private fromText(scenarioText: string | null | undefined): Scene {
    const words = (scenarioText ?? '').trim();
    const preset = (selection: ScenarioSelection): Scene => ({ selection, text: '' });
    if (words) {
      const same = (scenario: { body: string }) => scenario.body.trim() === words;
      const project = this.projectTier().find(same);
      if (project) return preset({ kind: 'project', path: project.path });
      const general = this.generalTier().find(same);
      if (general) return preset({ kind: 'general', path: general.path });
      const group = this.groupTier().find(same);
      if (group) return preset({ kind: 'group', groupId: group.groupId, path: group.path });
      const character = this.characterTier().find((scenario) => scenario.content.trim() === words);
      if (character) return preset({ kind: 'character', scenarioId: character.id });
    }
    return { selection: { kind: 'custom' }, text: words ? (scenarioText ?? '') : '' };
  }

  /** A pick from another shelf is in no tier here: its words are read by where it is. */
  private readonly elsewhere = injectScenarioRefBody(() => {
    const { selection } = this.scene();
    return this.enabled() && selection.kind === 'store' ? selection : null;
  });
  protected readonly previewBody = computed<string | null>(() => {
    const { selection } = this.scene();
    switch (selection.kind) {
      case 'project':
        return this.projectTier().find((s) => s.path === selection.path)?.body ?? null;
      case 'general':
        return this.generalTier().find((s) => s.path === selection.path)?.body ?? null;
      case 'group':
        return this.groupTier().find((s) => s.path === selection.path && s.groupId === selection.groupId)?.body ?? null;
      case 'character':
        return this.characterTier().find((s) => s.id === selection.scenarioId)?.content ?? null;
      case 'store':
        return this.elsewhere.data()?.scenario.body ?? null;
      default:
        return null;
    }
  });

  /** Another scene. Leaving Custom, the old scene does not become notes beneath the new one. */
  protected pick(selection: ScenarioSelection): void {
    const now = this.scene();
    this.draft.set({ selection, text: now.selection.kind === 'custom' && selection.kind !== 'custom' ? '' : now.text });
  }

  protected write(text: string): void {
    this.draft.set({ selection: this.scene().selection, text });
  }

  /** The Host's scene was filed: show it, when this picker offers it. The dialog has already had the lists read again. */
  protected builtSceneSaved(target: SavedScenarioTarget): void {
    const archived = this.showArchived();
    const holds = (key: readonly unknown[], path: string) =>
      (this.queryClient.getQueryData<{ scenarios?: Array<{ path: string }> }>(key)?.scenarios ?? []).some((s) => s.path === path);
    let selection: ScenarioSelection | null = null;
    if (target.kind === 'general') {
      if (holds(queryKeys.scenarios.general(archived), target.path)) selection = { kind: 'general', path: target.path };
    } else if (target.kind === 'project') {
      if (target.projectId === this.projectId() && holds(queryKeys.scenarios.project(target.projectId, archived), target.path)) {
        selection = { kind: 'project', path: target.path };
      }
    } else if (target.kind === 'group') {
      const tiers = this.queryClient.getQueryData<{ groupScenarios: GroupTier[] }>(queryKeys.scenarios.group(this.castKey(), archived));
      if (tiers?.groupScenarios.some((g) => g.groupId === target.groupId && g.scenarios.some((s) => s.path === target.path))) {
        selection = { kind: 'group', groupId: target.groupId, path: target.path };
      }
    } else if (target.characterId === this.soleCharacterId()) {
      selection = { kind: 'character', scenarioId: target.scenarioId };
    }
    if (selection) this.draft.set({ selection, text: '' });
  }

  protected save(): Promise<void> {
    const { selection, text } = this.scene();
    return this.post({ ...scenarioSelectionToPayload(selection), scenario: text });
  }

  /** The same file read again, with the same notes beneath it, so nothing is lost. */
  protected async reload(): Promise<void> {
    const info = this.source.data();
    if (!info?.source) return;
    const { mountPointId, path } = info.source;
    await this.post({ scenarioRef: { mountPointId, path }, scenario: info.notes ?? '', reload: true });
  }

  private async post(payload: Record<string, unknown>): Promise<void> {
    const chatId = this.session.chatId();
    this.saving.set(true);
    try {
      const answer = await postChatAction<{ message?: string }>(chatId, 'scenario', payload);
      this.toasts.success(answer?.message || 'Scenario updated');
      // What was saved is what the chat now says; the picker reads it from there.
      this.draft.set(null);
      await this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.scenarioSource(chatId) });
      void this.session.data.fetchChat();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'Failed to update scenario'));
    } finally {
      this.saving.set(false);
    }
  }
}
