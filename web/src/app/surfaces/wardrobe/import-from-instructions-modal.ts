import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { profileCanSearchWeb } from '@/lib/llm/profile-web-reach';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { pickToolProfileId } from '@/lib/ui/agent-stream/pick-tool-profile';
import {
  DEFAULTS_URL,
  DESIGN_MESSAGES,
  DESIGN_URL,
  currentProposal,
  describeAuroraActivity,
  describeWebReach,
  readDesign,
  toDesignReview,
  type DesignDone,
  type DesignReview,
} from '@/lib/ui/wardrobe/instruction-design';
import { importProposal } from '@/lib/ui/wardrobe/proposal-import';
import { summarizeReview } from '@/lib/ui/wardrobe/proposal-review';
import { clientUuid } from '@/lib/utils/client-uuid';
import {
  WARDROBE_DESIGN_INSTRUCTIONS_MAX,
  WARDROBE_DESIGN_REVISION_MAX,
  type WardrobeDesignDefaults,
  type WardrobeDesignRequestInput,
} from '@/lib/wardrobe/instruction-design/request-schema';
import type { WardrobeProposalInput } from '@/lib/wardrobe/proposal/types';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { injectAgentStreamRun } from '../../data/agent-stream-run';
import { injectConnectionProfiles } from '../../data/profiles';
import { AgentRunProgress } from '../../ui/agent-run-progress';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { PreviousDraft, PreviousDraftNotice } from '../../ui/previous-draft';
import { ToastService } from '../../ui/toast.service';
import { ProposalReview } from './proposal-review';

/** What the wizard reads of a connection profile. */
interface DesignProfile {
  id: string;
  name: string;
  isDefault?: boolean;
  allowToolUse?: boolean;
  allowWebSearch: boolean;
  useNativeWebSearch?: boolean;
}

const NO_PROFILES: DesignProfile[] = [];

/**
 * Import from Instructions: Aurora designs wardrobe pieces from a written
 * brief.
 *
 * Three panes: the brief (whether she may read the stores, whether she may
 * consult the web, the model), her enquiries while she works, and the design,
 * with a Revise box. **The run makes nothing:** importing creates the pieces
 * and the outfit by the ordinary creates, in the browsed wardrobe and folder.
 */
@Component({
  selector: 'qt-import-from-instructions-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunProgress, Icon, Modal, ModalFooter, PreviousDraftNotice, ProposalReview],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Import from Instructions"
      maxWidth="wide"
      [dirty]="dirty()"
      [closeOnEscape]="!running() && !importing()"
      [busy]="importing()"
      bodyClass="qt-dialog-body-default space-y-4 flex-1 overflow-y-auto"
      footerClass="qt-dialog-footer-default flex-shrink-0"
      (closed)="close()"
    >
      <div class="flex items-start gap-3">
        <img src="/images/avatars/aurora-avatar.webp" alt="Aurora" class="qt-avatar w-10 h-10 object-cover" />
        <p class="text-sm qt-text-secondary">{{ introduction() }}</p>
      </div>

      @switch (view()) {
        @case ('inputs') {
          <div class="space-y-4">
            @if (containerLabel()) {
              <p class="qt-text-xs qt-text-secondary">Will be hung in {{ containerLabel() }}</p>
            }

            <div class="space-y-1">
              <div class="flex items-center justify-between">
                <label [attr.for]="id + '-instructions'" class="qt-label block">What shall Aurora design?</label>
                <span class="text-xs qt-text-secondary">{{ instructions().length }}/{{ instructionsMax }}</span>
              </div>
              <textarea
                [id]="id + '-instructions'"
                [value]="instructions()"
                (input)="instructions.set($any($event.target).value)"
                rows="4"
                [attr.maxlength]="instructionsMax"
                placeholder="A Pan Am stewardess’s uniform, 1968 · what she would wear to her brother’s funeral · three plain working outfits for a dockhand"
                class="qt-textarea text-sm w-full"
              ></textarea>
            </div>

            <div class="space-y-1">
              <label class="flex items-start gap-2 text-sm qt-text">
                <input
                  type="checkbox"
                  [checked]="searchStores()"
                  (change)="searchStores.set($any($event.target).checked)"
                  class="qt-checkbox mt-0.5"
                />
                <span>Search the stores and records</span>
              </label>
              <p class="qt-text-xs qt-text-muted">{{
                searchStores()
                  ? 'Aurora may read your documents, characters and conversations. She alters nothing.'
                  : 'Aurora will leave your papers alone, and work from the wardrobe and what you write above.'
              }}</p>
            </div>

            <div class="space-y-1">
              <label class="flex items-start gap-2 text-sm qt-text">
                <input
                  type="checkbox"
                  [checked]="searchWeb()"
                  [disabled]="!webReachable()"
                  (change)="wantsWeb.set($any($event.target).checked)"
                  class="qt-checkbox mt-0.5"
                />
                <span>Consult the wider web</span>
              </label>
              <p class="qt-text-xs qt-text-muted">{{
                searchWeb()
                  ? 'Aurora may look up real uniforms, periods and makers. Her enquiries go to your search provider; nothing of your story goes with them.'
                  : webReachable()
                    ? 'Aurora will rely on what she already knows of the world.'
                    : 'Aurora will rely on what she already knows of the world, and say where she is unsure.'
              }}</p>
              @if (webNote()) {
                <p role="status" class="qt-text-xs qt-text-secondary">{{ webNote() }}</p>
              }
            </div>

            <div>
              <label [attr.for]="id + '-profile'" class="qt-label mb-1 block">Model</label>
              <select
                [id]="id + '-profile'"
                (change)="chosenProfileId.set($any($event.target).value)"
                [disabled]="profileList.isLoading() || profiles().length === 0"
                class="qt-select"
              >
                @for (profile of profiles(); track profile.id) {
                  <option
                    [value]="profile.id"
                    [selected]="profile.id === profileId()"
                    [disabled]="needsTools() && !profile.allowToolUse"
                  >{{ profile.name }}{{ profile.isDefault ? ' (Default)' : '' }}{{ profile.allowToolUse ? '' : ' (no tools)' }}</option>
                }
              </select>
              @if (needsTools() && someWithoutTools()) {
                <p class="mt-1 qt-text-xs qt-text-muted">
                  Profiles with tool use switched off can neither search nor look anything up, and are not offered while either is asked for.
                </p>
              }
            </div>

            @if (runError()) {
              <p role="alert" class="text-sm qt-text-danger">{{ runError() }}</p>
            }
          </div>
        }
        @case ('running') {
          <qt-agent-run-progress
            label="Aurora is designing…"
            listLabel="Aurora's enquiries"
            [toolCalls]="runner.toolCalls()"
            [reasoning]="runner.reasoning()"
            [describe]="describe"
          />
        }
        @case ('review') {
          @if (review(); as design) {
            <div class="space-y-4" data-testid="wardrobe-design-review">
              <qt-previous-draft-notice [previous]="previous" [disabled]="importing()" />
              <div class="px-3 py-2 rounded qt-bg-muted space-y-1">
                @if (design.notes) {
                  <p class="text-sm qt-text whitespace-pre-wrap">{{ design.notes }}</p>
                }
                <p class="text-xs qt-text-secondary">{{ design.items.length }} piece{{ design.items.length !== 1 ? 's' : '' }} designed{{
                  design.designedBy ? ' by ' + design.designedBy : ''
                }}. Edit any field before importing; untick what you do not want.</p>
              </div>

              <qt-proposal-review
                [items]="design.items"
                (itemsChanged)="amend({ items: $event })"
                [outfit]="design.outfit"
                (outfitChanged)="amend({ outfit: $event })"
                [reused]="design.reused"
                (reusedChanged)="amend({ reused: $event })"
              />

              <div>
                <label [attr.for]="id + '-revision'" class="qt-label mb-1 block">Revise</label>
                <div class="flex gap-2">
                  <input
                    [id]="id + '-revision'"
                    type="text"
                    [value]="revision()"
                    (input)="revision.set($any($event.target).value)"
                    [attr.maxlength]="revisionMax"
                    placeholder="make the skirt longer, and drop the gloves"
                    class="qt-input flex-1"
                    [disabled]="importing()"
                    (keydown.enter)="$event.preventDefault(); revise()"
                  />
                  <button
                    type="button"
                    (click)="revise()"
                    [disabled]="!revision().trim() || !profileUsable() || importing()"
                    class="qt-button-secondary qt-button-sm"
                  >Revise</button>
                </div>
                <p class="mt-1 qt-text-xs qt-text-muted">Aurora begins from the design as you have amended it, with only the ticked pieces.</p>
              </div>
              @if (runError()) {
                <p role="alert" class="text-sm qt-text-danger">{{ runError() }} The design is untouched.</p>
              }
            </div>
          }
        }
      }

      <ng-container qtModalFooter>
        @switch (view()) {
          @case ('inputs') {
            <div class="flex justify-end gap-2">
              <button type="button" (click)="close()" class="qt-button-secondary qt-button-sm">Cancel</button>
              <button type="button" (click)="start()" [disabled]="!canDesign()" class="qt-button-primary qt-button-sm">Set Aurora to work</button>
            </div>
          }
          @case ('running') {
            <div class="flex justify-end gap-2">
              <button type="button" (click)="runner.stop()" class="qt-button-secondary qt-button-sm"><qt-icon name="stop" class="w-4 h-4 mr-1 inline" />Stop</button>
            </div>
          }
          @case ('review') {
            <div class="flex flex-wrap items-center justify-between gap-2">
              <button type="button" (click)="startOver()" [disabled]="importing()" class="qt-button-secondary qt-button-sm">Start over</button>
              <div class="flex gap-2">
                <button type="button" (click)="close()" [disabled]="importing()" class="qt-button-secondary qt-button-sm">Cancel</button>
                <button type="button" (click)="import()" [disabled]="importing() || !importable()" class="qt-button-primary qt-button-sm">{{
                  importing() ? 'Stitching…' : importLabel()
                }}</button>
              </div>
            </div>
          }
        }
      </ng-container>
    </qt-modal>
  `,
})
export class ImportFromInstructionsModal {
  /** The wardrobe the pieces will be created in. */
  readonly container = input.required<WardrobeContainer>();
  readonly containerLabel = input<string>();
  /** Folder under `Wardrobe/` to file them in; `''` is the root. */
  readonly folder = input('');

  readonly closed = output<void>();
  readonly imported = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly id = clientUuid();
  protected readonly instructionsMax = WARDROBE_DESIGN_INSTRUCTIONS_MAX;
  protected readonly revisionMax = WARDROBE_DESIGN_REVISION_MAX;
  protected readonly describe = describeAuroraActivity;
  protected readonly runner = injectAgentStreamRun<WardrobeDesignRequestInput, DesignDone>({
    url: DESIGN_URL,
    readDone: readDesign,
    messages: DESIGN_MESSAGES,
    onWarning: (message) => void this.toasts.warning(message),
  });

  // ---- the brief -------------------------------------------------------------

  protected readonly instructions = signal('');
  protected readonly searchStores = signal(true);
  protected readonly wantsWeb = signal(true);

  private readonly defaults = injectQuery(() => ({
    queryKey: queryKeys.wardrobe.designDefaults,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<WardrobeDesignDefaults>(DEFAULTS_URL, { signal }),
  }));
  protected readonly profileList = injectConnectionProfiles<DesignProfile>();
  protected readonly profiles = computed(() => this.profileList.data() ?? NO_PROFILES);
  protected readonly someWithoutTools = computed(() => this.profiles().some((profile) => !profile.allowToolUse));
  // Null until the operator picks: the default profile stands in, else the
  // first one with tools, else the first.
  protected readonly chosenProfileId = signal<string | null>(null);
  protected readonly profileId = computed(
    () => this.chosenProfileId() ?? pickToolProfileId(this.profiles(), this.defaults.data()?.defaultProfileId),
  );
  private readonly profile = computed(() => this.profiles().find((profile) => profile.id === this.profileId()));

  protected readonly webReachable = computed(() => {
    const profile = this.profile();
    const reach = this.defaults.data();
    const canSearch =
      !!profile && profileCanSearchWeb(profile, { webSearchConfigured: reach?.webSearchConfigured ?? false });
    return canSearch || (reach?.curlConfigured ?? false);
  });
  protected readonly searchWeb = computed(() => this.wantsWeb() && this.webReachable());
  protected readonly webNote = computed(() => {
    const profile = this.profile();
    const reach = this.defaults.data();
    return profile && reach
      ? describeWebReach({
          searchConfigured: reach.webSearchConfigured,
          profileAllowsSearch: profile.allowWebSearch,
          curlConfigured: reach.curlConfigured,
          profileSearchesNatively: !!profile.useNativeWebSearch,
        })
      : null;
  });
  protected readonly needsTools = computed(() => this.searchStores() || this.searchWeb());
  protected readonly profileUsable = computed(() => {
    const profile = this.profile();
    return !!profile && (!this.needsTools() || !!profile.allowToolUse);
  });
  protected readonly canDesign = computed(() => this.instructions().trim().length > 0 && this.profileUsable());

  // ---- the run and the design ---------------------------------------------------

  protected readonly review = signal<DesignReview | null>(null);
  protected readonly previous = new PreviousDraft(this.review);
  protected readonly revision = signal('');
  /** A brief is written, or a design is waiting to be used. */
  protected readonly dirty = computed(() => this.instructions().trim() !== '' || this.review() !== null);
  protected readonly running = computed(() => this.runner.phase() === 'running');
  protected readonly view = computed(() => (this.running() ? 'running' : this.review() ? 'review' : 'inputs'));
  protected readonly runError = computed(() => (this.runner.phase() === 'error' ? this.runner.error() : null));
  protected readonly introduction = computed(() => {
    switch (this.view()) {
      case 'inputs':
        return 'Tell Aurora what is wanted, and she will consult what the house knows, make her enquiries abroad where the matter calls for it, and lay out a design for your approval. Nothing is stitched until you say so.';
      case 'running':
        return 'Aurora is at her pattern books…';
      default:
        return 'Here is the design. Amend any of it, ask for changes below, or have the pieces stitched as they stand.';
    }
  });

  protected async start(revise?: { priorProposal: WardrobeProposalInput; revision: string }): Promise<void> {
    const profileId = this.profileId();
    if (!profileId) return;
    const { scope, id } = this.container();
    const done = await this.runner.run({
      instructions: this.instructions().trim(),
      searchStores: this.searchStores(),
      searchWeb: this.searchWeb(),
      connectionProfileId: profileId,
      target: { scope, id: scope === 'general' ? null : id },
      ...revise,
    });
    if (done === null) return;
    this.previous.take(toDesignReview(done), this.runner.endedWithoutReason());
    this.revision.set('');
  }

  protected revise(): void {
    const design = this.review();
    const revision = this.revision().trim();
    if (design && revision && this.profileUsable()) {
      void this.start({ priorProposal: currentProposal(design), revision });
    }
  }

  protected amend(changes: Partial<DesignReview>): void {
    this.review.update((design) => (design ? { ...design, ...changes } : design));
  }

  protected startOver(): void {
    this.review.set(null);
    this.runner.reset();
  }

  protected close(): void {
    if (!this.running() && !this.importing()) this.closed.emit();
  }

  // ---- making the pieces ------------------------------------------------------------

  protected readonly importing = signal(false);
  private readonly summary = computed(() => {
    const design = this.review();
    return design ? summarizeReview(design.items, design.outfit, design.reused) : null;
  });
  protected readonly importable = computed(() => {
    const summary = this.summary();
    return summary !== null && summary.selectedCount > 0 && !summary.outfitTitleMissing;
  });
  protected readonly importLabel = computed(() => {
    const summary = this.summary();
    if (!summary) return 'Import';
    const { selectedCount, willCreateOutfit } = summary;
    return `Import ${selectedCount} Item${selectedCount !== 1 ? 's' : ''}${willCreateOutfit ? ' + Outfit' : ''}`;
  });

  protected async import(): Promise<void> {
    const design = this.review();
    const summary = this.summary();
    if (!design || !summary || summary.selectedCount === 0) return;
    this.importing.set(true);
    try {
      const result = await importProposal(
        { container: this.container(), folder: this.folder() || undefined, logLabel: 'ImportFromInstructionsModal' },
        {
          pieces: design.items.filter((item) => item.selected),
          outfit: summary.willCreateOutfit ? design.outfit : null,
          reusedItems: design.reused.filter((piece) => piece.selected),
        },
      );
      const count = result.created.length;
      if (count === 0) {
        this.toasts.error('Not one piece could be stitched. The design is still here; do try again.');
        return;
      }
      this.toasts.success(
        count === 1 ? 'One piece stitched to Aurora’s design' : `${count} pieces stitched to Aurora’s design`,
      );
      const failed = result.failedTitles;
      if (failed.length > 0) {
        this.toasts.warning(
          failed.length === 1
            ? `“${failed[0]}” could not be stitched and was left out.`
            : `${failed.length} pieces could not be stitched and were left out.`,
        );
      }
      if (result.outfitOutcome === 'created') {
        this.toasts.success(`Outfit “${design.outfit.title.trim()}” assembled from ${result.outfitPieceCount} pieces`);
      } else if (result.outfitOutcome === 'failed') {
        this.toasts.error('The pieces were stitched, but the outfit could not be assembled');
      } else if (result.outfitOutcome === 'too-few') {
        this.toasts.error('Too few pieces were stitched to assemble an outfit');
      }
      this.imported.emit();
      this.closed.emit();
    } catch {
      this.toasts.error('The pieces could not be stitched. The design is still here; do try again.');
    } finally {
      this.importing.set(false);
    }
  }
}
