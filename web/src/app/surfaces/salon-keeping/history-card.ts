import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output } from '@angular/core';

import type { HistoryFilingView } from '@/lib/history/view-types';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { dateInputValue, formatWhen, type HistoryOwnerKind } from '@/lib/ui/history/owner-history';
import { standaloneDocKey, type DocumentStandaloneTabPayload } from '@/lib/workspace/types';

import { injectProjects } from '../../data/projects';
import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../ui/collapsible-card';
import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { injectOwnerHistory } from './owner-history';
import { StandingFactsDiff } from './standing-facts-diff';

/** What a box was just set to, with the box put back: it shows what is saved, and the save moves it. */
function takenTick(box: HTMLInputElement): boolean {
  const ticked = box.checked;
  box.checked = !ticked;
  return ticked;
}

/** A proposal's text as edited here, and the proposal it was edited from. */
interface ProposalDraft {
  filingId: string;
  /** What the server proposed. */
  from: string;
  text: string;
  /** Words edited into a proposal that has since been drawn up afresh. */
  setAside: string | null;
}

/**
 * Which projects' chats a group's history reads: every one, or only those
 * ticked. The port of `GroupProjectNarrowing`.
 */
@Component({
  selector: 'qt-history-projects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @if (projects.data(); as list) {
      @if (list.length > 0) {
        <fieldset class="space-y-1">
          <legend class="qt-text-small">Read chats from {{ selected().length === 0 ? 'every project (and none)' : 'only these projects' }}:</legend>
          <div class="flex flex-wrap gap-3">
            @for (project of list; track project.id) {
              <label class="flex items-center gap-1 qt-text-small">
                <input
                  #box
                  type="checkbox"
                  class="qt-checkbox"
                  [checked]="selected().includes(project.id)"
                  [disabled]="disabled()"
                  (change)="choose(project.id, box)"
                />
                {{ project.name }}
              </label>
            }
          </div>
        </fieldset>
      }
    }
  `,
})
export class HistoryProjects {
  readonly selected = input.required<readonly string[]>();
  readonly disabled = input(false);
  readonly chosen = output<string[]>();

  protected readonly projects = injectProjects<{ id: string; name: string }>();

  protected choose(projectId: string, box: HTMLInputElement): void {
    const on = takenTick(box);
    this.chosen.emit([...this.selected().filter((id) => id !== projectId), ...(on ? [projectId] : [])]);
  }
}

/**
 * A project's or a group's running history: the daily sweep, how far back it
 * reads, and what waits for the operator — entries to look over, and a change
 * proposed to the standing facts. The port of `HistoryCard`
 * (`components/history/HistoryCard.tsx`).
 *
 * @example
 * <qt-history-card ownerKind="project" [ownerId]="project.id" [ownerName]="project.name" [expanded]="open.history" (toggled)="cards.toggle('history')" />
 */
@Component({
  selector: 'qt-history-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, HistoryProjects, Icon, StandingFactsDiff],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      [title]="attention() > 0 ? 'History (' + attention() + ' awaiting)' : 'History'"
      [description]="'A running chronicle of what has come to pass in this ' + ownerKind() + '’s conversations'"
      [open]="expanded()"
      helpSlug="histories"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="book" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        @if (query.isLoading()) {
          <p class="qt-text-small qt-text-secondary">Leafing through the ledgers…</p>
        }
        @if (failure(); as reason) {
          <p class="qt-text-small qt-text-destructive">{{ reason }}</p>
        }
        @if (query.data(); as data) {
          @if (data.history; as history) {
            <div class="space-y-4">
              @if (data.storeRefusal; as refusal) {
                <p class="qt-text-small qt-text-warning">The store cannot take a write: {{ refusal }}</p>
              }

              <div class="flex flex-wrap items-center gap-3">
                <label class="flex items-center gap-2 qt-text-small">
                  <input
                    #daily
                    type="checkbox"
                    class="qt-checkbox"
                    [checked]="history.sweepEnabled"
                    [disabled]="saving()"
                    (change)="setSweep(daily)"
                  />
                  Sweep daily
                </label>
                <span class="qt-text-small qt-text-secondary">Last swept: {{ when(history.lastSweptAt) }}</span>
                <button type="button" class="qt-button qt-button-secondary" [disabled]="sweepNow.isPending() || data.sweepInFlight" (click)="sweep()">
                  {{ data.sweepInFlight ? 'Sweeping…' : 'Sweep now' }}
                </button>
              </div>

              <div class="flex flex-wrap items-end gap-2">
                <label class="qt-text-small" [attr.for]="'history-sweep-from-' + ownerId()">Sweep from</label>
                <input
                  #from
                  [id]="'history-sweep-from-' + ownerId()"
                  type="date"
                  class="qt-input w-auto"
                  [value]="sweepFrom()"
                  (input)="sweepFrom.set(from.value)"
                />
                <button
                  type="button"
                  class="qt-button qt-button-secondary"
                  [disabled]="!sweepFrom() || sweepFrom() === savedSweepFrom() || saving()"
                  (click)="run('Moving the start date', update.mutateAsync({ sweepFrom: sweepFrom() }))"
                >
                  Sweep from this date
                </button>
              </div>

              @if (ownerKind() === 'group') {
                <qt-history-projects
                  [selected]="history.sourceProjectIds"
                  [disabled]="saving()"
                  (chosen)="run('Changing the projects read', update.mutateAsync({ sourceProjectIds: $event }))"
                />
              }

              <p class="qt-text-small qt-text-secondary">The rubric is <code>Knowledge/History/instructions.md</code> and the standing facts are <code>Knowledge/History/standing.md</code> in {{ data.storeName ?? 'the owner' }}’s store; edit them in the Scriptorium. Standing facts: {{ data.standingWords }} of {{ data.standingCapWords }} words.</p>
              @if (data.standingWords > data.standingCapWords) {
                <p class="qt-text-small qt-text-warning">
                  The standing facts run past their cap; every character in scope carries them in every prompt.
                </p>
              }

              @if (pending(); as proposal) {
                <div class="qt-card p-3 space-y-2">
                  <div class="qt-label">A proposed change to the standing facts</div>
                  <p class="qt-text-small qt-text-secondary">From: {{ proposal.facts.join(' · ') }}</p>
                  <qt-standing-facts-diff
                    [current]="data.standingText"
                    [proposed]="draft().text"
                    [capWords]="data.standingCapWords"
                    label="Proposed standing facts"
                    (edited)="edit($event)"
                  />
                  @if (draft().setAside; as words) {
                    <div class="space-y-1">
                      <p class="qt-text-small qt-text-warning">The proposal has been drawn up afresh. Your own wording was not lost; it waits here, should you wish to copy from it.</p>
                      <textarea class="qt-textarea w-full font-mono text-xs" rows="4" readonly aria-label="Your earlier wording" [value]="words"></textarea>
                    </div>
                  }
                  <div class="flex gap-2">
                    <button type="button" class="qt-button qt-button-primary" [disabled]="filing.isPending()" (click)="accept(proposal.id)">Accept</button>
                    <button type="button" class="qt-button qt-button-secondary" [disabled]="filing.isPending()" (click)="discard(proposal.id)">Discard</button>
                  </div>
                </div>
              }

              @if (entries().length === 0 && !pending()) {
                <p class="qt-text-small qt-text-secondary">Nothing awaits your review.</p>
              }
              @if (entries().length > 0) {
                <ul class="space-y-2">
                  @for (entry of entries(); track entry.id) {
                    <li class="qt-card p-3">
                      <div class="flex flex-wrap items-center justify-between gap-2">
                        <div class="min-w-0">
                          <div class="qt-label truncate">{{ nameOf(entry) }} · {{ entry.itemCount }} {{ entry.itemCount === 1 ? 'item' : 'items' }}{{ entry.origin === 'close' ? ' · from a closed scene' : '' }}</div>
                          <div class="qt-text-small qt-text-secondary truncate">{{ entry.leads.join(' · ') }}</div>
                          @if (!entry.documentPresent) {
                            <div class="qt-text-small qt-text-warning">The document is gone from the store.</div>
                          }
                        </div>
                        <div class="flex gap-2">
                          @if (entry.documentPresent) {
                            <button type="button" class="qt-button qt-button-secondary" (click)="openEntry(entry)">Open</button>
                            <button
                              type="button"
                              class="qt-button qt-button-secondary"
                              [disabled]="filing.isPending()"
                              (click)="run('Marking reviewed', filing.mutateAsync({ filingId: entry.id, op: 'mark-reviewed' }))"
                            >
                              Mark reviewed
                            </button>
                            <button
                              type="button"
                              class="qt-button qt-button-secondary hover:qt-text-destructive"
                              [disabled]="filing.isPending()"
                              (click)="deleteEntry(entry)"
                            >
                              Delete
                            </button>
                          } @else {
                            <button
                              type="button"
                              class="qt-button qt-button-secondary"
                              [disabled]="filing.isPending()"
                              (click)="run('Clearing the entry', filing.mutateAsync({ filingId: entry.id, op: 'clear' }))"
                            >
                              Clear
                            </button>
                          }
                        </div>
                      </div>
                    </li>
                  }
                </ul>
              }
            </div>
          } @else {
            <div class="space-y-3">
              <p class="qt-text-small">{{ ownerName() }} keeps no history as yet. Once a day, a discreet record-keeper reads what is new in its conversations and files what your rubric calls significant.</p>
              <button
                type="button"
                class="qt-button qt-button-primary"
                [disabled]="saving()"
                (click)="run('Starting the history', update.mutateAsync({ start: true, sweepEnabled: true }))"
              >
                Keep a history
              </button>
            </div>
          }
        }
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class HistoryCard {
  readonly ownerKind = input.required<HistoryOwnerKind>();
  readonly ownerId = input.required<string>();
  readonly ownerName = input.required<string>();
  readonly expanded = input.required<boolean>();
  readonly toggled = output<void>();

  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly workspace = inject(WorkspaceService);
  private readonly history = injectOwnerHistory(() => ({ kind: this.ownerKind(), id: this.ownerId() }));
  protected readonly query = this.history.query;
  protected readonly update = this.history.update;
  protected readonly sweepNow = this.history.sweepNow;
  protected readonly filing = this.history.filing;
  protected readonly saving = computed(() => this.update.isPending());

  protected readonly failure = computed(() => {
    const error = this.query.error();
    return error ? apiErrorMessage(error, 'The history could not be read.') : null;
  });
  protected readonly pending = computed(
    () => this.query.data()?.filings.find((f) => f.kind === 'standing-proposal' && f.status === 'pending') ?? null,
  );
  protected readonly entries = computed(() => this.query.data()?.filings.filter((f) => f.kind === 'entry') ?? []);
  protected readonly attention = computed(() => this.entries().length + (this.pending() ? 1 : 0));

  protected readonly savedSweepFrom = computed(() => dateInputValue(this.query.data()?.history?.sweepFrom));
  protected readonly sweepFrom = linkedSignal(() => this.savedSweepFrom());

  /**
   * The proposal's text. A proposal drawn up afresh (another sweep, or the
   * file edited meanwhile) takes the place of an edit made to the last one,
   * which was to another text; the words edited in are kept beside it.
   */
  protected readonly draft = linkedSignal<HistoryFilingView | null, ProposalDraft>({
    source: this.pending,
    computation: (proposal, previous) => {
      const last = previous?.value;
      const from = proposal?.proposedText ?? '';
      const filingId = proposal?.id ?? '';
      if (last && last.filingId === filingId && last.from === from) return last;
      const edited = !!last && last.text !== last.from;
      const setAside = proposal && last ? (edited ? last.text : last.setAside) : null;
      return { filingId, from, text: from, setAside: setAside === from ? null : setAside };
    },
  });

  protected edit(text: string): void {
    this.draft.update((draft) => ({ ...draft, text }));
  }

  protected readonly when = formatWhen;

  protected nameOf(entry: HistoryFilingView): string {
    return entry.path?.split('/').pop() ?? 'Entry';
  }

  protected async run(what: string, write: Promise<unknown>): Promise<void> {
    try {
      await write;
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, `${what} could not be done`));
    }
  }

  protected async setSweep(box: HTMLInputElement): Promise<void> {
    await this.run('Changing the sweep', this.update.mutateAsync({ sweepEnabled: takenTick(box) }));
  }

  protected async sweep(): Promise<void> {
    await this.run(
      'Sweeping',
      this.sweepNow.mutateAsync().then(({ queued, reason }) =>
        this.toasts.info(
          queued
            ? 'The record-keeper is at work; the entry will appear here when filed.'
            : (reason ?? 'A sweep is already under way.'),
        ),
      ),
    );
  }

  protected openEntry({ mountPointId, path }: HistoryFilingView): void {
    if (!mountPointId || !path) return;
    const payload: DocumentStandaloneTabPayload = {
      docKey: standaloneDocKey('document_store', mountPointId, path),
      scope: 'document_store',
      mountPoint: mountPointId,
      filePath: path,
      displayTitle: path.split('/').pop() ?? path,
    };
    this.workspace.openTab('document-standalone', payload);
  }

  protected async deleteEntry(entry: HistoryFilingView): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Delete the entry ${entry.path ?? ''}? The document goes from the store; characters will no longer recall it.`,
      confirmLabel: 'Delete entry',
      tone: 'danger',
    });
    if (confirmed) await this.run('Deleting the entry', this.filing.mutateAsync({ filingId: entry.id, op: 'delete' }));
  }

  protected async accept(filingId: string): Promise<void> {
    await this.run(
      'Accepting the standing facts',
      this.filing.mutateAsync({ filingId, op: 'accept', text: this.draft().text }).then(({ outcome }) => {
        if (outcome === 'reproposed') {
          this.toasts.info('The standing facts were edited meanwhile; a fresh proposal awaits your eye.');
        } else {
          this.toasts.success('The standing facts are amended.');
        }
      }),
    );
  }

  protected async discard(filingId: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Discard this proposed change to the standing facts? The facts stay in their entries.',
      confirmLabel: 'Discard proposal',
      tone: 'danger',
    });
    if (confirmed) await this.run('Discarding the proposal', this.filing.mutateAsync({ filingId, op: 'discard' }));
  }
}
