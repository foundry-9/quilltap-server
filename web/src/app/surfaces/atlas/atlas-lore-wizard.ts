import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { GENERAL_ATLAS_CONTAINER, atlasActionUrl, type AtlasContainer } from '@/lib/atlas/container';
import {
  ATLAS_LORE_DETAILS_MAX,
  ATLAS_LORE_REVISION_MAX,
  ATLAS_LORE_SUBJECT_MAX,
  type AtlasLoreDraft,
  type AtlasLoreDraftRequestInput,
} from '@/lib/atlas/lore-draft/request-schema';
import {
  ATLAS_LORE_MESSAGES,
  BRAHMA_AVATAR,
  describeBrahmaActivity,
  readAtlasLoreResult,
  type AtlasLoreResult,
} from '@/lib/ui/atlas/lore-wizard';
import { pickToolProfileId } from '@/lib/ui/agent-stream/pick-tool-profile';

import { injectAgentStreamRun } from '../../data/agent-stream-run';
import { injectConnectionProfiles } from '../../data/profiles';
import { AgentRunProgress } from '../../ui/agent-run-progress';
import { Icon } from '../../ui/icon';
import { MarkdownField } from '../../ui/markdown-field';
import { Modal, ModalFooter } from '../../ui/modal';
import { PreviousDraft, PreviousDraftNotice } from '../../ui/previous-draft';
import { ToastService } from '../../ui/toast.service';
import { injectBrahmaProfileId } from './atlas-data';

/** What the Model select reads of a connection profile's row. */
interface ProfileRow {
  id: string;
  name?: string | null;
  isDefault?: boolean;
  allowToolUse?: boolean;
}

let nextWizardId = 0;

/**
 * The Atlas lore wizard, "Draft from lore": Brahma writes an entry up from what
 * the operator's stores and records already hold.
 *
 * Three panes: Inputs (the subject, whether Brahma may search the stores,
 * further details, the model), Running (Brahma's searches, live) and Review
 * (the draft, with a Revise box). **Nothing is filed here:** "Open in the
 * editor" hands the draft to the entry editor in create mode.
 *
 * Brahma's own profile for the tier is preselected; any profile with tools
 * may be chosen instead.
 */
@Component({
  selector: 'qt-atlas-lore-wizard',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunProgress, Icon, MarkdownField, Modal, ModalFooter, PreviousDraftNotice],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Draft an entry from the lore"
      maxWidth="2xl"
      [dirty]="dirty()"
      [closeOnClickOutside]="false"
      [closeOnEscape]="!running()"
      (closed)="close()"
    >
      <div class="flex items-start gap-3 mb-4">
        <img [src]="avatar" alt="Brahma" class="qt-avatar w-10 h-10 object-cover" />
        <p class="text-sm qt-text-secondary">
          @switch (view()) {
            @case ('inputs') {
              Name the thing, and Brahma will go through your papers and records and write it up for the Atlas — name, aliases, appearance and all that is known of it. The picture is left to you.
            }
            @case ('running') {
              Brahma is going through the papers…
            }
            @case ('review') {
              Here is the draft. Ask for changes below, or open it in the editor to amend it yourself and file it.
            }
          }
        </p>
      </div>

      @if (view() === 'inputs') {
        <div class="space-y-4">
          <p class="qt-text-xs qt-text-secondary">Will be kept in {{ containerLabel() }}</p>

          <div class="space-y-1">
            <label [attr.for]="id + '-subject'" class="qt-label block">What shall Brahma write up?</label>
            <input
              [id]="id + '-subject'"
              type="text"
              [value]="subject()"
              (input)="subject.set($any($event.target).value)"
              [attr.maxlength]="subjectMax"
              placeholder="the Convertible · Blackmoor Hall · the brass contraption in the cellar"
              class="qt-input"
              (keydown.enter)="draftOnEnter($event)"
            />
          </div>

          <div class="space-y-1">
            <label class="flex items-start gap-2 text-sm qt-text">
              <input
                type="checkbox"
                [checked]="searchStores()"
                (change)="searchStores.set($any($event.target).checked)"
                class="mt-0.5"
              />
              <span>Search the document stores and records</span>
            </label>
            <p class="qt-text-xs qt-text-muted">
              @if (searchStores()) {
                Brahma may read every document store and look through characters, memories and conversations. Reading only — nothing is changed.
              } @else {
                Brahma will work from what you write below and nothing else.
              }
            </p>
          </div>

          <div>
            <span class="qt-label mb-1 block">Further details (optional)</span>
            <qt-markdown-field
              ariaLabel="Further details"
              minHeight="4rem"
              [value]="detailsText()"
              (changed)="detailsText.set($event)"
            />
            <p class="mt-1 qt-text-xs qt-text-muted">
              Facts Brahma ought to take as given, where to look, what to leave out, how long you would like it.
            </p>
          </div>

          <div>
            <label [attr.for]="id + '-profile'" class="qt-label mb-1 block">Model</label>
            <select
              [id]="id + '-profile'"
              (change)="chosenProfileId.set($any($event.target).value)"
              [disabled]="allProfiles.isLoading() || profiles().length === 0"
              class="qt-select"
            >
              @for (profile of profiles(); track profile.id) {
                <option [value]="profile.id" [selected]="profile.id === profileId()">{{ profile.name }}{{ markOf(profile) }}</option>
              }
            </select>
            @if ((allProfiles.data()?.length ?? 0) > profiles().length) {
              <p class="mt-1 qt-text-xs qt-text-muted">
                Brahma does not work without tools, so profiles with tool use switched off are not offered.
              </p>
            }
          </div>

          @if (runError(); as message) {
            <p role="alert" class="text-sm qt-text-danger">{{ message }}</p>
          }
        </div>
      }

      @if (view() === 'running') {
        <qt-agent-run-progress
          label="Brahma is drafting…"
          [listLabel]="listLabel"
          [toolCalls]="runner.toolCalls()"
          [reasoning]="runner.reasoning()"
          [describe]="describe"
        />
      }

      @if (view() === 'review' && result(); as done) {
        <div class="space-y-4" data-testid="atlas-lore-draft">
          <qt-previous-draft-notice [previous]="previous" />
          @if (!done.structured) {
            <p role="status" class="qt-alert-warning text-sm">
              Brahma&rsquo;s answer did not come back in proper order, so all of it has been kept as what is known, under
              the name you gave. Set the rest to rights in the editor.
            </p>
          }
          <dl class="space-y-3 text-sm">
            <div>
              <dt class="qt-label">Name</dt>
              <dd class="qt-text">
                @if (done.draft.name) {
                  {{ done.draft.name }}
                } @else {
                  <em class="qt-text-muted">none</em>
                }
              </dd>
            </div>
            <div>
              <dt class="qt-label">Also called</dt>
              <dd class="qt-text">
                @if (done.draft.aliases.length > 0) {
                  {{ done.draft.aliases.join(', ') }}
                } @else {
                  <em class="qt-text-muted">nothing else</em>
                }
              </dd>
            </div>
            <div>
              <dt class="qt-label">Graphic prompt</dt>
              <dd class="qt-text">
                @if (done.draft.graphicPrompt) {
                  {{ done.draft.graphicPrompt }}
                } @else {
                  <em class="qt-text-muted">nothing found of its looks</em>
                }
              </dd>
            </div>
            <div>
              <dt class="qt-label">What is known</dt>
              <!-- Kept on one line: the box keeps its white space. -->
              <dd class="qt-text whitespace-pre-wrap max-h-72 overflow-y-auto qt-bg-muted rounded p-2">@if (done.draft.knowledge) {{{ done.draft.knowledge }}} @else {<em class="qt-text-muted">nothing</em>}</dd>
            </div>
          </dl>

          <div>
            <label [attr.for]="id + '-revision'" class="qt-label mb-1 block">Revise</label>
            <div class="flex gap-2">
              <input
                [id]="id + '-revision'"
                type="text"
                [value]="revision()"
                (input)="revision.set($any($event.target).value)"
                [attr.maxlength]="revisionMax"
                placeholder="shorter, and look for what happened to it after the war"
                class="qt-input flex-1"
                (keydown.enter)="reviseOnEnter($event, done.draft)"
              />
              <button
                type="button"
                (click)="revise(done.draft)"
                [disabled]="!canRevise()"
                class="qt-button-secondary qt-button-sm"
              >Revise</button>
            </div>
          </div>
          @if (runError(); as message) {
            <p role="alert" class="text-sm qt-text-danger">{{ message }} The draft is untouched.</p>
          }
        </div>
      }

      <ng-container qtModalFooter>
        @switch (view()) {
          @case ('inputs') {
            <div class="flex justify-end gap-2">
              <button type="button" (click)="close()" class="qt-button-secondary qt-button-sm">Cancel</button>
              <button type="button" (click)="start()" [disabled]="!canDraft()" class="qt-button-primary qt-button-sm">Draft the entry</button>
            </div>
          }
          @case ('running') {
            <div class="flex justify-end gap-2">
              <button type="button" (click)="runner.stop()" class="qt-button-secondary qt-button-sm">
                <qt-icon name="stop" class="w-4 h-4 mr-1 inline" />
                Stop
              </button>
            </div>
          }
          @case ('review') {
            <div class="flex flex-wrap items-center justify-between gap-2">
              <button type="button" (click)="startOver()" class="qt-button-secondary qt-button-sm">Start over</button>
              <div class="flex gap-2">
                <button type="button" (click)="close()" class="qt-button-secondary qt-button-sm">Cancel</button>
                <button
                  type="button"
                  (click)="handOver()"
                  [disabled]="!result()?.draft?.name?.trim()"
                  class="qt-button-primary qt-button-sm"
                >Open in the editor</button>
              </div>
            </div>
          }
        }
      </ng-container>
    </qt-modal>
  `,
})
export class AtlasLoreWizard {
  /** The tier the entry will be filed in. */
  readonly container = input.required<AtlasContainer>();
  readonly containerLabel = input.required<string>();

  readonly closed = output<void>();
  /** "Open in the editor": the draft goes to the entry editor, which files it. */
  readonly drafted = output<AtlasLoreDraft>();

  private readonly toasts = inject(ToastService);
  protected readonly id = `qt-atlas-lore-${++nextWizardId}`;
  protected readonly avatar = BRAHMA_AVATAR;
  protected readonly describe = describeBrahmaActivity;
  protected readonly listLabel = "Brahma's searches";
  protected readonly subjectMax = ATLAS_LORE_SUBJECT_MAX;
  protected readonly revisionMax = ATLAS_LORE_REVISION_MAX;

  protected readonly runner = injectAgentStreamRun<AtlasLoreDraftRequestInput, AtlasLoreResult>({
    url: atlasActionUrl(GENERAL_ATLAS_CONTAINER, 'draft-from-lore'),
    readDone: readAtlasLoreResult,
    messages: ATLAS_LORE_MESSAGES,
    onWarning: (message) => void this.toasts.warning(message),
  });

  protected readonly allProfiles = injectConnectionProfiles<ProfileRow>({ staleTime: Infinity });
  /** Brahma never runs on a profile with tool use off; the route refuses one. */
  protected readonly profiles = computed(() =>
    (this.allProfiles.data() ?? [])
      .filter((profile) => profile.allowToolUse !== false)
      .map((profile) => ({ ...profile, allowToolUse: true })),
  );
  private readonly brahmaProfileId = injectBrahmaProfileId(() => this.container());

  protected readonly subject = signal('');
  /** The details as written; past the limit they are shown and not sent. */
  protected readonly detailsText = signal('');
  private readonly details = computed(() => this.detailsText().slice(0, ATLAS_LORE_DETAILS_MAX));
  protected readonly searchStores = signal(true);
  protected readonly chosenProfileId = signal<string | null>(null);
  protected readonly result = signal<AtlasLoreResult | null>(null);
  protected readonly previous = new PreviousDraft(this.result);
  protected readonly revision = signal('');

  // Null until the operator picks: Brahma's own profile stands in, else the
  // default, else the first one with tools.
  protected readonly profileId = computed(
    () => this.chosenProfileId() ?? pickToolProfileId(this.profiles(), this.brahmaProfileId()),
  );
  private readonly hasProfile = computed(() => this.profiles().some((profile) => profile.id === this.profileId()));

  protected readonly running = computed(() => this.runner.phase() === 'running');
  protected readonly view = computed<'inputs' | 'running' | 'review'>(() =>
    this.running() ? 'running' : this.result() !== null ? 'review' : 'inputs',
  );
  protected readonly runError = computed(() => (this.runner.phase() === 'error' ? this.runner.error() : null));
  protected readonly canDraft = computed(() => this.subject().trim().length > 0 && this.hasProfile());
  protected readonly canRevise = computed(() => this.revision().trim().length > 0 && this.hasProfile());

  /** A draft is filed nowhere until the editor has it, so it is guarded as the words that asked for it are. */
  protected readonly dirty = computed(
    () => this.result() !== null || this.subject().trim() !== '' || this.detailsText().trim() !== '',
  );

  protected markOf(profile: ProfileRow): string {
    if (profile.id === this.brahmaProfileId()) return " (Brahma's)";
    return profile.isDefault ? ' (Default)' : '';
  }

  protected draftOnEnter(event: Event): void {
    if (!this.canDraft()) return;
    event.preventDefault();
    void this.start();
  }

  protected reviseOnEnter(event: Event, draft: AtlasLoreDraft): void {
    if (!this.canRevise()) return;
    event.preventDefault();
    this.revise(draft);
  }

  protected revise(draft: AtlasLoreDraft): void {
    void this.start({ priorDraft: draft, revision: this.revision().trim() });
  }

  protected async start(revise?: { priorDraft: AtlasLoreDraft; revision: string }): Promise<void> {
    const connectionProfileId = this.profileId();
    if (!connectionProfileId) return;
    const { scope, id } = this.container();
    const done = await this.runner.run({
      subject: this.subject().trim(),
      details: this.details(),
      searchStores: this.searchStores(),
      connectionProfileId,
      target: { scope, id: scope === 'general' ? null : id },
      ...(revise ?? {}),
    });
    if (done === null) return;
    this.previous.take(done, this.runner.endedWithoutReason());
    this.revision.set('');
  }

  protected startOver(): void {
    this.result.set(null);
    this.runner.reset();
  }

  protected handOver(): void {
    const done = this.result();
    if (done) this.drafted.emit(done.draft);
  }

  protected close(): void {
    if (!this.running()) this.closed.emit();
  }
}
