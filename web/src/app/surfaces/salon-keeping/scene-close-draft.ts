import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import {
  sceneRecordItems,
  type CloseLeftUndone,
  type DraftSlice,
  type EditableItem,
  type StandingProposal,
  type UnfiledHistory,
  type UnreadStanding,
} from '@/lib/ui/salon/scene-closes';

import { DialogService } from '../../ui/dialog.service';
import { ToastService, toastIdFor } from '../../ui/toast.service';
import { injectRefreshCloses } from './scene-closes';

export type CloseStep = 'items' | 'standing' | 'confirm' | 'undone';

const scopeKey = (scope: StandingProposal['scope']) => (scope.kind === 'general' ? 'general' : `${scope.kind}:${scope.id}`);

let itemSeq = 0;
const nextKey = () => `item-${++itemSeq}`;

/** An item with something written in it, but not both its lead and its text. It is not filed. */
const isHalfWritten = ({ lead, text, worldChangeOn, worldChange }: EditableItem) =>
  !(lead.trim() && text.trim()) && !!(lead.trim() || text.trim() || (worldChangeOn && worldChange?.trim()));

/**
 * A stretch of a chat being closed by hand: what the record-keeper drafts of
 * it, slice by slice, what the operator makes of that, and the close itself.
 * The state of the close-a-scene dialog, which provides one for each opening,
 * so a run left behind has nowhere to write.
 *
 * Three things are kept (`v5-0-cutover.md` §9, L7): an item half written is
 * asked about before it is left out, standing facts edited here survive a step
 * back, and a world change taken back takes its standing facts with it.
 */
@Injectable()
export class SceneCloseDraft {
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly refresh = injectRefreshCloses();
  private readonly abort = new AbortController();

  private chatId = '';
  private throughMessageId = '';
  private done: () => void = () => {};

  readonly step = signal<CloseStep>('items');
  readonly title = signal('');
  readonly items = signal<readonly EditableItem[]>([]);
  readonly characters = signal<DraftSlice['characters']>([]);
  readonly scopes = signal<DraftSlice['scopes']>([]);
  readonly sweptLeads = signal<readonly string[]>([]);
  private readonly stretchWitnessIds = signal<readonly string[]>([]);

  readonly drafting = signal(false);
  readonly slicesRemaining = signal(0);
  readonly draftError = signal<string | null>(null);
  private stopAsked = false;
  /** Where a failed draft left off, so Try again picks up there. */
  private resumeAfter: string | null = null;
  /** The line the close runs through: the chosen one, or the last drafted when stopped. */
  readonly closeThrough = signal('');
  readonly stoppedShort = computed(() => this.closeThrough() !== this.throughMessageId);

  readonly proposals = signal<readonly StandingProposal[]>([]);
  /** The histories nothing is proposed for, because they could not be read. */
  readonly unread = signal<readonly UnreadStanding[]>([]);
  /** The items the proposals were drawn from, or are being drawn from, as they were sent. */
  private proposedFor = '';
  /** Numbers the requests for proposals: an answer to any but the latest is not wanted. */
  private proposalRun = 0;
  readonly proposing = signal(false);
  readonly busy = signal(false);
  /** What the stored close could not finish, once it is stored. */
  readonly undone = signal<CloseLeftUndone | null>(null);
  private readonly closeId = signal<string | null>(null);
  private hasRefileToast = false;

  readonly canRefile = computed(() => {
    const left = this.undone();
    return !!left && (left.failed.length > 0 || left.sweepsUntold);
  });
  readonly dirty = computed(() => this.closeId() === null && (this.items().length > 0 || this.title().length > 0));
  private readonly scopeByKey = computed(() => new Map(this.scopes().map((scope) => [scope.key, scope])));
  readonly needsStanding = computed(() =>
    this.items().some((item) => item.worldChangeOn && item.worldChange?.trim() && item.scopeKeys.length > 0),
  );
  /** What will be filed, and where. */
  readonly summary = computed(() => {
    const filed = this.items().filter((item) => item.lead.trim() && item.text.trim());
    const wider = new Map<string, number>();
    for (const item of filed) for (const key of item.scopeKeys) wider.set(key, (wider.get(key) ?? 0) + 1);
    const unreadKeys = new Set(this.unread().map((one) => scopeKey(one.scope)));
    return {
      count: filed.length,
      wider: [...wider].map(([key, count]) => {
        const scope = this.scopeByKey().get(key);
        return { key, count, label: scope?.label ?? key, startsHistory: !scope?.hasHistory, unread: unreadKeys.has(key) };
      }),
    };
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      this.abort.abort();
      this.dismissRefileToast();
    });
  }

  private dismissRefileToast(): void {
    const id = this.closeId();
    if (!this.hasRefileToast || !id) return;
    this.toasts.dismiss(toastIdFor('scene-close-refile', id));
    this.hasRefileToast = false;
  }

  /** Called once by the dialog; `done` closes it. */
  begin(chatId: string, throughMessageId: string, done: () => void): void {
    this.chatId = chatId;
    this.throughMessageId = throughMessageId;
    this.done = done;
    void this.draft(null);
  }

  private post<T>(action: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return apiFetch<T>(`/api/v1/chats/${this.chatId}?action=${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  }

  private async draft(from: string | null): Promise<void> {
    this.stopAsked = false;
    this.drafting.set(true);
    this.draftError.set(null);
    this.closeThrough.set(this.throughMessageId);
    let after = from;
    try {
      for (;;) {
        const slice = await this.post<DraftSlice>(
          'scene-close-draft',
          { throughMessageId: this.throughMessageId, afterMessageId: after },
          this.abort.signal,
        );
        if (this.abort.signal.aborted) return;
        this.take(slice);
        if (!slice.nextAfterMessageId) break;
        after = slice.nextAfterMessageId;
        if (this.stopAsked) {
          this.closeThrough.set(after);
          this.toasts.info('Drafting stopped. The close will run through the last part drafted.');
          break;
        }
      }
    } catch (err) {
      if (this.abort.signal.aborted) return;
      this.draftError.set(apiErrorMessage(err, 'The draft could not be made'));
      this.resumeAfter = after;
      if (after) this.closeThrough.set(after);
    } finally {
      this.drafting.set(false);
    }
  }

  private take(slice: DraftSlice): void {
    this.characters.set(slice.characters);
    this.scopes.set(slice.scopes);
    this.stretchWitnessIds.set(slice.stretchWitnessIds);
    this.sweptLeads.set(slice.sweptLeads);
    this.title.update((title) => title || slice.title);
    this.items.update((items) => items.concat(slice.items.map((item) => ({ ...item, key: nextKey(), scopeKeys: [] }))));
    this.slicesRemaining.set(slice.slicesRemaining);
  }

  /** Keep what is drafted once the part being read comes back. */
  stop(): void {
    this.stopAsked = true;
  }

  tryAgain(): void {
    void this.draft(this.resumeAfter);
  }

  update(key: string, patch: Partial<EditableItem>): void {
    this.items.update((items) => items.map((item) => (item.key === key ? { ...item, ...patch } : item)));
  }

  toggle(item: EditableItem, field: 'witnessCharacterIds' | 'scopeKeys', value: string): void {
    const list = item[field];
    this.update(item.key, { [field]: list.includes(value) ? list.filter((one) => one !== value) : [...list, value] });
  }

  setWorldChange(item: EditableItem, on: boolean): void {
    this.update(item.key, { worldChangeOn: on, worldChange: item.worldChange ?? '' });
  }

  remove(key: string): void {
    this.items.update((items) => items.filter((item) => item.key !== key));
  }

  addItem(): void {
    const item: EditableItem = {
      key: nextKey(),
      lead: '',
      text: '',
      timePhrase: null,
      firstMessageId: null,
      lastMessageId: null,
      witnessCharacterIds: [...this.stretchWitnessIds()],
      suggestedScopes: [],
      worldChange: null,
      worldChangeOn: false,
      fromEstablishedFact: false,
      scopeKeys: [],
    };
    this.items.update((items) => [...items, item]);
  }

  private records() {
    return sceneRecordItems(this.items(), this.scopeByKey());
  }

  /** On from the items: to the standing facts where a world change goes wider, else to the last look. */
  async next(): Promise<void> {
    const half = this.items().filter(isHalfWritten).length;
    if (half > 0) {
      const goOn = await this.dialogs.confirm({
        body:
          half === 1
            ? 'One item wants for its lead or its text, and will not be filed as it stands. Go on without it?'
            : `${half} items want for a lead or a text, and will not be filed as they stand. Go on without them?`,
        confirmLabel: half === 1 ? 'Go on without it' : 'Go on without them',
        cancelLabel: 'Keep editing',
      });
      if (!goOn) return;
    }
    if (this.needsStanding()) {
      await this.toStanding();
      return;
    }
    // A world change taken back leaves no standing facts to amend.
    this.withdrawProposals();
    this.step.set('confirm');
  }

  /** Let go of the proposals, and of any still being drawn. Answers the number of the next request. */
  private withdrawProposals(): number {
    this.proposals.set([]);
    this.unread.set([]);
    this.proposedFor = '';
    this.proposing.set(false);
    return ++this.proposalRun;
  }

  private async toStanding(): Promise<void> {
    this.step.set('standing');
    const items = this.records();
    const drawnFrom = JSON.stringify(items);
    // Come back to with the same items, the proposals stand, and any edit made to them;
    // those still being drawn are waited for.
    if (drawnFrom === this.proposedFor) return;
    const run = this.withdrawProposals();
    this.proposedFor = drawnFrom;
    this.proposing.set(true);
    try {
      const { proposals, unread } = await this.post<{ proposals: StandingProposal[]; unread?: UnreadStanding[] }>(
        'scene-close-standing',
        { items },
        this.abort.signal,
      );
      if (this.abort.signal.aborted || run !== this.proposalRun) return;
      this.proposals.set(this.asOffered(proposals));
      this.unread.set(this.asOffered(unread ?? []));
      // No edit can be lost, so a step back and on again asks anew.
      if (proposals.length === 0 && unread?.length) this.proposedFor = '';
    } catch (err) {
      if (this.abort.signal.aborted || run !== this.proposalRun) return;
      this.proposedFor = '';
      this.toasts.error(apiErrorMessage(err, 'The standing facts could not be proposed'));
    } finally {
      if (run === this.proposalRun) this.proposing.set(false);
    }
  }

  /** Each under the label its scope had when it was ticked: the answer has no name for an owner it could not read. */
  private asOffered<T extends { scope: StandingProposal['scope']; label: string }>(answers: readonly T[]): T[] {
    const idOf = (scope: T['scope']) => (scope.kind === 'general' ? null : scope.id);
    return answers.map((one) => {
      const offered = this.scopes().find(({ scope }) => scope.kind === one.scope.kind && idOf(scope) === idOf(one.scope));
      return offered ? { ...one, label: offered.label } : one;
    });
  }

  editProposal(index: number, proposed: string): void {
    this.proposals.update((all) => all.map((one, i) => (i === index ? { ...one, proposed } : one)));
  }

  async confirm(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try {
      const result = await this.post<{
        close?: { id: string };
        memoryNote: string | null;
        failed?: UnfiledHistory[];
        sweepsUntold?: boolean;
        standingConflicts: string[];
        standingFailed?: UnfiledHistory[];
      }>('scene-close', {
        throughMessageId: this.closeThrough(),
        title: this.title().trim(),
        items: this.records(),
        standing: this.proposals().map((p) => ({ scope: p.scope, text: p.proposed, baseMtime: p.baseMtime })),
      });
      this.refresh();
      if (result.memoryNote) this.toasts.info(result.memoryNote);
      if (result.standingConflicts.length > 0) {
        this.toasts.error('Some standing facts changed meanwhile and were not written; review them on the history card.');
      }
      const failed = this.asOffered(result.failed ?? []);
      const standingFailed = this.asOffered(result.standingFailed ?? []);
      const sweepsUntold = result.sweepsUntold ?? false;
      if (failed.length === 0 && standingFailed.length === 0 && !sweepsUntold) {
        this.toasts.success('The scene is closed and the ledger squared.');
        this.done();
        return;
      }
      this.closeId.set(result.close?.id ?? null);
      this.undone.set({ failed, sweepsUntold, standingFailed });
      this.step.set('undone');
      if (this.abort.signal.aborted) {
        this.toasts.error('The scene is closed, but not everything in it could be filed.');
      }
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'The scene could not be closed'));
    } finally {
      this.busy.set(false);
    }
  }

  /** Try again to file the missing entries and tell the sweeps, for a close already stored. */
  async refile(): Promise<void> {
    const sceneCloseId = this.closeId();
    if (this.busy() || !sceneCloseId) return;
    const toastId = toastIdFor('scene-close-refile', sceneCloseId);
    this.busy.set(true);
    try {
      const result = await this.post<{ entries?: unknown[]; failed?: UnfiledHistory[]; sweepsUntold?: boolean }>(
        'scene-close-refile',
        { sceneCloseId },
      );
      const failed = this.asOffered(result.failed ?? []);
      const sweepsUntold = result.sweepsUntold ?? false;
      const standingFailed = this.undone()?.standingFailed ?? [];
      this.undone.set({ failed, sweepsUntold, standingFailed });
      if (failed.length > 0 || sweepsUntold) {
        this.hasRefileToast = true;
        this.toasts.error(
          this.abort.signal.aborted
            ? 'The scene is closed, but not everything in it could be filed.'
            : 'Not everything would go, even now; what remains is set out in the dialog.',
          { id: toastId },
        );
        return;
      }
      this.toasts.dismiss(toastId);
      this.hasRefileToast = false;
      this.toasts.success('The stragglers are filed and the ledger squared.');
      if (standingFailed.length === 0) this.done();
    } catch (err) {
      this.hasRefileToast = true;
      this.toasts.error(apiErrorMessage(err, 'The filing could not be tried again'), { id: toastId });
    } finally {
      this.busy.set(false);
      this.refresh();
    }
  }

  async dismiss(): Promise<void> {
    this.busy.set(true);
    try {
      await this.post('scene-close', {
        throughMessageId: this.closeThrough(),
        title: this.title().trim(),
        dismiss: true,
        items: [],
      });
      this.refresh();
      this.toasts.success('The stretch is dismissed; nothing from it will be filed.');
      this.done();
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'The stretch could not be dismissed'));
    } finally {
      this.busy.set(false);
    }
  }
}
