import {
  ChangeDetectionStrategy,
  Component,
  OnInit,
  booleanAttribute,
  computed,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { profileCanSearchWeb } from '@/lib/llm/profile-web-reach';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { ScenarioBuildRequestInput } from '@/lib/scenario-builder/request-schema';
import { pickToolProfileId } from '@/lib/ui/agent-stream/pick-tool-profile';
import type { SaveScenarioTargetKey, ScenarioBuilderCastMember } from '@/lib/ui/scenario/save-scene';
import type { SavedScenarioTarget } from '@/lib/ui/scenario/saved-target';
import {
  HOST_AVATAR,
  SCENARIO_BUILDER_MESSAGES,
  defaultSceneName,
  describeHostActivity,
  readScene,
} from '@/lib/ui/scenario/scenario-builder';

import { injectAgentStreamRun } from '../../data/agent-stream-run';
import { injectConnectionProfiles } from '../../data/profiles';
import { AgentRunProgress } from '../../ui/agent-run-progress';
import { Icon } from '../../ui/icon';
import { MarkdownField } from '../../ui/markdown-field';
import { Modal, ModalFooter } from '../../ui/modal';
import { PreviousDraft, PreviousDraftNotice } from '../../ui/previous-draft';
import { ToastService } from '../../ui/toast.service';
import { SaveScenarioDialog } from './save-scenario-dialog';

/** What the dialog reads of a connection profile's row. */
interface ProfileRow {
  id: string;
  name?: string | null;
  isDefault?: boolean;
  allowToolUse?: boolean;
  allowWebSearch?: boolean;
  useNativeWebSearch?: boolean;
}

/**
 * The Scenario Builder, "The Host sets the scene".
 *
 * Three panes: Inputs (real or in-world, location, time, details, model),
 * Running (the Host's enquiries, live) and Review (a draft to amend, a Revise
 * box, Save as scenario…, Use this scene). Mount it while it is wanted
 * (`@if`); closing it ends a run.
 *
 * A surface with a scenario box sets `usable` and takes the scene from `used`;
 * a scenarios shelf has no box, leaves `usable` off, and the dialog offers
 * only Save. `saved` says where a scene was filed, so the surface may select
 * it in its picker or read its shelf again.
 *
 * A failed run never traps a draft: it stays as it was, and Use and Save stay
 * enabled whatever the provider did.
 *
 * @example
 * @if (asking()) {
 *   <qt-scenario-builder-dialog [cast]="cast()" [projectId]="projectId()" [projectName]="projectName()" usable
 *     (used)="useScene($event)" (saved)="sceneSaved($event)" (closed)="asking.set(false)" />
 * }
 */
@Component({
  selector: 'qt-scenario-builder-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunProgress, Icon, MarkdownField, Modal, ModalFooter, PreviousDraftNotice, SaveScenarioDialog],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="The Host sets the scene"
      maxWidth="2xl"
      [dirty]="dirty()"
      [closeOnClickOutside]="false"
      [closeOnEscape]="!running() && !saving()"
      (closed)="close()"
    >
      <div class="flex items-start gap-3 mb-4">
        <img [src]="avatar" alt="The Host" class="qt-avatar w-10 h-10 object-cover" />
        <p class="text-sm qt-text-secondary">
          @switch (view()) {
            @case ('inputs') {
              Tell me where and when, and I shall go and see what the place is like. The scene I bring back will leave the company out of it entirely — you may seat whomever you please.
            }
            @case ('running') {
              Pray bear with me; I am out making enquiries.
            }
            @case ('review') {
              Here is the scene as I found it. Amend it as you like, or tell me what to change and I shall go round again.
            }
          }
        </p>
      </div>

      @if (view() === 'inputs') {
        <div class="space-y-4">
          <fieldset>
            <legend class="qt-label mb-1">Is the place real, or of your own world?</legend>
            <div class="flex gap-4 text-sm">
              <label class="flex items-center gap-2">
                <input
                  type="radio"
                  name="scenario-builder-mode"
                  value="in-world"
                  [checked]="mode() === 'in-world'"
                  (change)="mode.set('in-world')"
                />
                In-world
              </label>
              <label class="flex items-center gap-2">
                <input
                  type="radio"
                  name="scenario-builder-mode"
                  value="real"
                  [checked]="mode() === 'real'"
                  (change)="mode.set('real')"
                />
                Real
              </label>
            </div>
            <p class="mt-1 text-xs qt-text-muted">
              @if (mode() === 'in-world') {
                I shall read only the document stores this company could see — never the wider world.
              } @else {
                I shall consult the wider world, and your document stores besides.
              }
            </p>
          </fieldset>

          <div>
            <label for="scenario-builder-location" class="qt-label mb-1 block">Location</label>
            <input
              #locationField
              id="scenario-builder-location"
              type="text"
              class="qt-input"
              maxlength="500"
              placeholder="the Gare du Nord · the Lantern Inn at Vey's Crossing"
              [value]="location()"
              (input)="location.set(locationField.value)"
            />
          </div>

          <div>
            <label for="scenario-builder-time" class="qt-label mb-1 block">Time</label>
            <input
              #timeField
              id="scenario-builder-time"
              type="text"
              class="qt-input"
              maxlength="200"
              placeholder="an autumn evening, 1927 · now · the third day of the siege"
              [value]="time()"
              (input)="time.set(timeField.value)"
            />
          </div>

          <div>
            <span class="qt-label mb-1 block">Further details (optional)</span>
            <qt-markdown-field
              ariaLabel="Further details"
              minHeight="4rem"
              [value]="details()"
              (changed)="details.set($event)"
            />
            <p class="mt-1 text-xs qt-text-muted">
              Anything else I ought to know — the mood, the weather, what has just happened, how long you would like it.
            </p>
          </div>

          <div>
            <label for="scenario-builder-profile" class="qt-label mb-1 block">Model</label>
            <select
              #profileField
              id="scenario-builder-profile"
              class="qt-select"
              [disabled]="profilesQuery.isLoading() || profiles().length === 0"
              (change)="chosenProfileId.set(profileField.value)"
            >
              @for (profile of profiles(); track profile.id) {
                <option
                  [value]="profile.id"
                  [disabled]="!profile.allowToolUse"
                  [selected]="profile.id === profileId()"
                >{{ profile.name }}{{ profile.isDefault ? ' (Default)' : '' }}{{ profile.allowToolUse ? '' : ' (no tools)' }}</option>
              }
            </select>
            @if (someWithoutTools()) {
              <p class="mt-1 text-xs qt-text-muted">
                Profiles with tool use switched off are listed but cannot be chosen: I cannot make enquiries without tools.
              </p>
            }
          </div>

          @if (webUnreachable()) {
            <p role="status" class="qt-alert-warning text-sm">
              I regret that the wider world is out of reach on this occasion{{ profile()?.allowWebSearch ? ' — no search provider has been engaged' : ' — this profile does not permit web search' }}. I shall make do with what I know and your stores, and keep the particulars general where I am unsure.
            </p>
          }

          @if (runError(); as message) {
            <p role="alert" class="text-sm qt-text-danger">{{ message }}</p>
          }
        </div>
      }

      @if (view() === 'running') {
        <qt-agent-run-progress
          label="The Host is out making enquiries…"
          [listLabel]="listLabel"
          [toolCalls]="runner.toolCalls()"
          [reasoning]="runner.reasoning()"
          [describe]="describe"
        />
      }

      @if (view() === 'review') {
        <div class="space-y-4">
          <qt-previous-draft-notice [previous]="previous" />
          <qt-markdown-field
            ariaLabel="The scene"
            minHeight="12rem"
            [value]="draft() ?? ''"
            (changed)="draft.set($event)"
          />
          <div>
            <label for="scenario-builder-revision" class="qt-label mb-1 block">Revise</label>
            <div class="flex gap-2">
              <input
                #revisionField
                id="scenario-builder-revision"
                type="text"
                class="qt-input flex-1"
                maxlength="2000"
                placeholder="make it raining, and two hours later"
                [value]="revision()"
                (input)="revision.set(revisionField.value)"
                (keydown.enter)="reviseOnEnter($event)"
              />
              <button type="button" class="qt-button-secondary" [disabled]="!canRevise()" (click)="revise()">Revise</button>
            </div>
          </div>
          @if (runError(); as message) {
            <p role="alert" class="text-sm qt-text-danger">{{ message }} Your draft is untouched.</p>
          }
        </div>
      }

      <ng-container qtModalFooter>
        @switch (view()) {
          @case ('inputs') {
            <div class="flex justify-end gap-2">
              <button type="button" class="qt-button-secondary" (click)="close()">Cancel</button>
              <button type="button" class="qt-button-primary" [disabled]="!canSetScene()" (click)="start()">Set the scene</button>
            </div>
          }
          @case ('running') {
            <div class="flex justify-end gap-2">
              <button type="button" class="qt-button-secondary" (click)="runner.stop()">
                <qt-icon name="stop" class="w-4 h-4 mr-1 inline" />
                Stop
              </button>
            </div>
          }
          @case ('review') {
            <div class="flex flex-wrap items-center justify-between gap-2">
              @if (usable()) {
                <button type="button" class="qt-button-secondary" [disabled]="!draft()?.trim()" (click)="openSave()">Save as scenario…</button>
              } @else {
                <span></span>
              }
              <div class="flex gap-2">
                <button type="button" class="qt-button-secondary" (click)="close()">{{ usable() ? 'Cancel' : 'Close' }}</button>
                @if (usable()) {
                  <button type="button" class="qt-button-primary" [disabled]="!draft()?.trim()" (click)="use()">Use this scene</button>
                } @else {
                  <button type="button" class="qt-button-primary" [disabled]="!draft()?.trim()" (click)="openSave()">Save as scenario…</button>
                }
              </div>
            </div>
          }
        }
      </ng-container>
    </qt-modal>

    @if (saving() && draft() !== null) {
      <qt-save-scenario-dialog
        [body]="draft() ?? ''"
        [defaultName]="saveName()"
        [projectId]="projectId()"
        [projectName]="projectName()"
        [cast]="cast()"
        [targets]="saveTargets()"
        [defaultTarget]="defaultSaveTarget()"
        (saved)="filed($event)"
        (closed)="saving.set(false)"
      />
    }
  `,
})
export class ScenarioBuilderDialog implements OnInit {
  /** The cast: scopes which stores the Host may read, and the homes Save offers. */
  readonly cast = input.required<readonly ScenarioBuilderCastMember[]>();
  readonly projectId = input<string | null>();
  readonly projectName = input<string | null>();
  /** Groups named outright (a group's Scenarios card): their stores join the pool. */
  readonly groupIds = input<readonly string[]>([]);
  /** Set when opened from inside a chat: the Host also sees its current scene. */
  readonly chatId = input<string | null>();
  /** The surface has a scenario box: offer "Use this scene" (`used`). */
  readonly usable = input(false, { transform: booleanAttribute });
  /** Which homes Save offers; see `qt-save-scenario-dialog`. */
  readonly saveTargets = input<'cast' | 'everywhere'>('cast');
  /** The home Save preselects. */
  readonly defaultSaveTarget = input<SaveScenarioTargetKey>();

  /** "Use this scene": the text for the surface's custom box. The dialog closes itself after. */
  readonly used = output<string>();
  /** A scene was filed. The dialog stays open. */
  readonly saved = output<SavedScenarioTarget>();
  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly avatar = HOST_AVATAR;
  protected readonly describe = describeHostActivity;
  protected readonly listLabel = "The Host's enquiries";

  protected readonly runner = injectAgentStreamRun<ScenarioBuildRequestInput, string>({
    url: '/api/v1/scenario-builder?action=build',
    readDone: readScene,
    messages: SCENARIO_BUILDER_MESSAGES,
    onWarning: (message) => void this.toasts.warning(message),
  });

  protected readonly profilesQuery = injectConnectionProfiles<ProfileRow>({ staleTime: Infinity });
  protected readonly profiles = computed(() =>
    (this.profilesQuery.data() ?? []).map((profile) => ({
      ...profile,
      allowToolUse: profile.allowToolUse !== false,
    })),
  );
  private readonly capabilities = injectQuery(() => ({
    queryKey: queryKeys.scenarioBuilder.capabilities,
    queryFn: ({ signal: aborted }: { signal: AbortSignal }) =>
      apiFetch<{ webSearchConfigured: boolean; curlConfigured: boolean }>('/api/v1/scenario-builder?action=capabilities', {
        signal: aborted,
      }),
  }));

  protected readonly mode = signal<'real' | 'in-world'>('real');
  protected readonly location = signal('');
  protected readonly time = signal('');
  protected readonly details = signal('');
  /** Null until the operator picks: the default profile, else the first with tools, stands in. */
  protected readonly chosenProfileId = signal<string | null>(null);
  protected readonly draft = signal<string | null>(null);
  protected readonly previous = new PreviousDraft(this.draft);
  protected readonly revision = signal('');
  /** The Save dialog is open. */
  protected readonly saving = signal(false);

  protected readonly profileId = computed(() => this.chosenProfileId() ?? pickToolProfileId(this.profiles()));
  protected readonly profile = computed(() => this.profiles().find((p) => p.id === this.profileId()) ?? null);
  protected readonly someWithoutTools = computed(() => this.profiles().some((p) => !p.allowToolUse));
  // Until the capabilities are read, a search provider is assumed configured.
  protected readonly webUnreachable = computed(() => {
    const profile = this.profile();
    if (this.mode() !== 'real' || !profile) return false;
    return !profileCanSearchWeb(profile, { webSearchConfigured: this.capabilities.data()?.webSearchConfigured !== false });
  });

  protected readonly running = computed(() => this.runner.phase() === 'running');
  protected readonly view = computed<'inputs' | 'running' | 'review'>(() =>
    this.running() ? 'running' : this.draft() !== null ? 'review' : 'inputs',
  );
  /** A failed run is told on whichever pane it lands back on. */
  protected readonly runError = computed(() => (this.runner.phase() === 'error' ? this.runner.error() : null));
  protected readonly canSetScene = computed(
    () => this.location().trim().length > 0 && this.time().trim().length > 0 && this.profile()?.allowToolUse === true,
  );
  protected readonly canRevise = computed(() => this.revision().trim().length > 0 && this.profileId() !== '');
  protected readonly saveName = computed(() => defaultSceneName(this.location(), this.time()));

  /** The scenes as they were filed: what is filed is not lost by closing. */
  private readonly filedScenes = signal<readonly string[]>([]);
  protected readonly dirty = computed(() => {
    const scene = this.draft();
    // A draft kept behind the one on show is lost by closing just the same.
    const words =
      scene === null
        ? [this.location(), this.time(), this.details()]
        : [...[scene, ...this.previous.kept()].filter((one) => !this.filedScenes().includes(one)), this.revision()];
    return words.some((one) => one.trim() !== '');
  });

  ngOnInit(): void {
    // Anything that brings stores of its own (a cast, a project, a group) suggests an invented world.
    if (this.cast().length > 0 || this.projectId() || this.groupIds().length > 0) this.mode.set('in-world');
  }

  protected async start(revise?: { priorDraft: string; revision: string }): Promise<void> {
    const connectionProfileId = this.profileId();
    if (!connectionProfileId) return;
    const scene = await this.runner.run({
      mode: this.mode(),
      location: this.location().trim(),
      time: this.time().trim(),
      details: this.details(),
      connectionProfileId,
      projectId: this.projectId() ?? null,
      characterIds: this.cast().map((c) => c.id),
      groupIds: [...this.groupIds()],
      chatId: this.chatId() ?? null,
      ...(revise ?? {}),
    });
    if (scene === null) return;
    this.previous.take(scene, this.runner.endedWithoutReason());
    this.revision.set('');
  }

  protected revise(): void {
    void this.start({ priorDraft: this.draft() ?? '', revision: this.revision().trim() });
  }

  protected reviseOnEnter(event: Event): void {
    if (!this.canRevise()) return;
    event.preventDefault();
    this.revise();
  }

  protected openSave(): void {
    this.saving.set(true);
  }

  protected filed(target: SavedScenarioTarget): void {
    const scene = this.draft();
    if (scene !== null) this.filedScenes.update((filed) => [...filed, scene]);
    this.saved.emit(target);
  }

  protected use(): void {
    const scene = this.draft();
    if (scene === null) return;
    this.used.emit(scene);
    this.closed.emit();
  }

  protected close(): void {
    if (!this.running()) this.closed.emit();
  }
}
