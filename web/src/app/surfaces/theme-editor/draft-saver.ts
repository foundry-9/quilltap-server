import { DestroyRef, Injectable, inject, signal, untracked } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { jsonEqual } from '@/lib/query/draft';
import { ApiFetchError, apiErrorMessage, isStoreShutAnswer } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { ThemeTokensDocument } from '@/lib/themes/engine/client';
import { fetchThemeDraft, saveThemeDraft, type DraftDetail, type ThemeDraftSave } from '@/lib/ui/theme-editor/drafts-client';
import { toastIdFor } from '@/lib/ui/toast-store';
import { CHANGED_ELSEWHERE, describeFailure, isStale, type OperationResult } from '@/lib/ui/theme-editor/operations';

import { ToastService } from '../../ui/toast.service';

const SAVE_DELAY_MS = 700;
/** The first retry of a failed save, and the longest the wait grows to. */
const RETRY_DELAY_MS = 5_000;
const RETRY_DELAY_MAX_MS = 60_000;
/** The toast that says a save failed: shown once until one succeeds. */
const SAVE_TOAST = toastIdFor('atelier-save');

type Revision = 'revision' | 'manifestRevision' | 'stylesRevision';
type Pending = Omit<ThemeDraftSave, Revision>;
/** One of the things a draft is edited in. */
export type DraftField = keyof Pending;

type Part = { fields: ReadonlyArray<DraftField>; revision: Revision };
/** A save that failed, so may or may not have been written: what it sent, and the draft it was sent over. */
type Attempt = { base: DraftDetail; sent: Pending };
/** How the save of one part went: written, met a change made elsewhere, or failed and queued again. */
type Outcome = { kind: 'saved' | 'conflict' } | { kind: 'failed'; error: unknown };

/** What is saved together, in the order it is sent, and the revision each part answers to. */
const PARTS: ReadonlyArray<Part> = [
  { fields: ['name', 'description'], revision: 'manifestRevision' },
  { fields: ['tokens'], revision: 'revision' },
  { fields: ['css'], revision: 'stylesRevision' },
];

const pick = (body: Pending, fields: ReadonlyArray<DraftField>): Pending =>
  Object.fromEntries(fields.filter((field) => body[field] !== undefined).map((field) => [field, body[field]]));

const without = (body: Pending, fields: ReadonlyArray<DraftField>): Pending =>
  Object.fromEntries(Object.entries(body).filter(([field]) => !fields.includes(field as DraftField)));

const isEmpty = (body: Pending): boolean => Object.keys(body).length === 0;

const partOf = (field: DraftField) => PARTS.find(({ fields }) => fields.includes(field))!;

const EMPTY_TOKENS: ThemeTokensDocument = { primitives: {}, tokens: {}, choices: {} };

/** Each field as a read of the draft holds it. */
export const nameOf = (detail: DraftDetail): string => (typeof detail.manifest?.['name'] === 'string' ? detail.manifest['name'] : detail.id);
export const descriptionOf = (detail: DraftDetail): string =>
  typeof detail.manifest?.['description'] === 'string' ? detail.manifest['description'] : '';
export const tokensOf = (detail: DraftDetail): ThemeTokensDocument => detail.tokens ?? EMPTY_TOKENS;
export const cssOf = (detail: DraftDetail): string => detail.styles?.text ?? '';

const FIELD_OF: { [F in DraftField]: (detail: DraftDetail) => NonNullable<Pending[F]> } = {
  name: nameOf,
  description: descriptionOf,
  tokens: tokensOf,
  css: cssOf,
};

const sameIn = (field: DraftField, a: DraftDetail, b: DraftDetail): boolean => jsonEqual(FIELD_OF[field](a), FIELD_OF[field](b));

/** `field` of `body` as the server writes it: a name or description trimmed, a tokens document with all its records. */
function asWritten(body: Pending, field: DraftField): unknown {
  if (field === 'tokens') return { ...EMPTY_TOKENS, ...body.tokens };
  return field === 'css' ? body.css : body[field]?.trim();
}

/** Whether `detail` has `field` in a form it could be read from, and not an empty value standing in for it. */
function readable(field: DraftField, detail: DraftDetail): boolean {
  if (field === 'tokens') return detail.tokens !== null;
  if (field === 'css') return detail.styles !== null && detail.styles.revision !== 'missing';
  return detail.manifest !== null;
}

/** Whether `fresh` holds of `fields` exactly what `attempt` would have left there. */
const hasLanded = ({ base, sent }: Attempt, fresh: DraftDetail, fields: ReadonlyArray<DraftField>): boolean =>
  fields.every((field) =>
    sent[field] === undefined ? sameIn(field, base, fresh) : readable(field, fresh) && jsonEqual(asWritten(sent, field), FIELD_OF[field](fresh)),
  );

/**
 * The save queue for one draft: edits merge into one pending body, a timer sends it,
 * and one save is in flight at a time.
 *
 * Each part is saved under the revision of the draft its edit was *begun* on
 * (`basedOn`), never merely the newest seen, so a change made elsewhere in the
 * meantime is found out and not written over. A stale revision reads the draft
 * again, sets aside every edit not yet saved, and hands the draft to the editor.
 *
 * An edit is measured against what the server will hold without it (`given`): the
 * value in flight, or else the one the edit began from. Putting a field back to that
 * drops what waits of it; undoing a value already on its way queues the old one.
 *
 * A part whose save fails goes back in the queue, under whatever was edited since, and
 * is sent again: by itself after a pause that grows, with the next edit, or on
 * `flush()`.
 *
 * A save that failed may have been written all the same, its answer lost on the way
 * back, and then the next one is refused as stale. So what each failed save sent is
 * kept (`unanswered`), and a refused part whose fresh draft holds exactly that is our
 * own save, not a change made elsewhere: the part moves to the fresh revision, and
 * what was edited since is sent under it.
 */
@Injectable()
export class DraftSaver {
  private readonly queryClient = inject(QueryClient);
  private readonly toast = inject(ToastService);

  private readonly latest = signal<DraftDetail | null>(null);
  /** Edited, and waiting to be sent. */
  private readonly pending = signal<Pending>({});
  /** On its way to the server: a part leaves as it is answered for. */
  private readonly sending = signal<Pending>({});
  /** Being typed, and not handed over yet. */
  private readonly begun = signal<ReadonlySet<DraftField>>(new Set());
  /** The draft each part's unsaved edits were made on. */
  private readonly basedOn = new Map<Revision, DraftDetail>();
  /**
   * The saves of each part that failed since one was last answered for. All of them, as
   * any may be the one that was written; and kept when the edit is undone, as the next
   * edit is still made on the draft they were sent over.
   */
  private readonly unanswered = new Map<Revision, Attempt[]>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<boolean> | null = null;
  private retryDelay = RETRY_DELAY_MS;
  private gone = false;
  private readonly savingState = signal(false);
  private readonly failedState = signal(false);

  /** The newest draft seen, ahead of the query's own delivery of it. Null before the first. */
  readonly newest = this.latest.asReadonly();
  readonly saving = this.savingState.asReadonly();
  /** The last save failed, and what it held is still waiting. */
  readonly failed = this.failedState.asReadonly();
  /** Takes the draft read again after a stale revision. The editor sets it. */
  onConflict: (fresh: DraftDetail) => void = () => {};

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.gone = true));
  }

  /** A read of the draft arrived: a newer one (a realtime refresh, our own save) carries the newer revision. */
  see(detail: DraftDetail): void {
    this.latest.set(detail);
    // A manifest save writes only its own fields, so a manifest changed in others (a font
    // added, a version raised by an install) is still the one the name was edited on.
    const base = this.basedOn.get('manifestRevision');
    if (base && nameOf(base) === nameOf(detail) && descriptionOf(base) === descriptionOf(detail)) this.basedOn.set('manifestRevision', detail);
  }

  /** The newest draft seen: what an operation reads its manifest revision from. */
  current(): DraftDetail {
    const latest = untracked(this.latest);
    if (!latest) throw new Error('DraftSaver is asked for a draft before it has seen one');
    return latest;
  }

  /** Take a draft a save or an operation returned as the newest, ahead of the render that shows it. */
  adopt(fresh: DraftDetail): void {
    this.see(fresh);
    this.queryClient.setQueryData(queryKeys.themeDrafts.detail(fresh.id), fresh);
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.themeDrafts.list });
  }

  /** Whether `field` holds an edit the server has not answered for, so what the server holds is not to be shown over it. */
  holds(field: DraftField): boolean {
    return this.pending()[field] !== undefined || this.sending()[field] !== undefined || this.begun().has(field);
  }

  /** What the server will hold of `field` if nothing more is sent. */
  given<F extends DraftField>(field: F): NonNullable<Pending[F]> {
    const sent = untracked(this.sending)[field];
    if (sent !== undefined) return sent as NonNullable<Pending[F]>;
    return FIELD_OF[field](this.basedOn.get(partOf(field).revision) ?? this.current());
  }

  /** `field` is being typed in, to be handed to `change` later: the draft it is typed over is the one shown now. */
  begin(field: DraftField): void {
    this.base(field);
    this.begun.update((begun) => (begun.has(field) ? begun : new Set(begun).add(field)));
  }

  /** The person made `field` this: save it after a pause, with whatever else is waiting, or drop what waits of it when it is back as it was. */
  change<F extends DraftField>(field: F, value: NonNullable<Pending[F]>): void {
    this.begun.update((begun) => (begun.has(field) ? new Set([...begun].filter((other) => other !== field)) : begun));
    if (jsonEqual(value, this.given(field))) {
      this.drop(field);
      return;
    }
    this.base(field);
    this.pending.update((pending) => ({ ...pending, [field]: value }));
    this.sendAfter(SAVE_DELAY_MS);
  }

  /** Record the draft an edit of `field` begins on, unless its part already has one. */
  private base(field: DraftField): void {
    const { revision } = partOf(field);
    if (!this.basedOn.has(revision)) this.basedOn.set(revision, this.current());
  }

  /** Forget the draft `field`'s part was edited on, once nothing of the part is unsaved. */
  private unbase(field: DraftField): void {
    const { fields, revision } = partOf(field);
    if (!untracked(() => fields.some((each) => this.holds(each)))) this.basedOn.delete(revision);
  }

  /** What waits to be saved of `field` is not wanted. */
  private drop(field: DraftField): void {
    const waiting = untracked(this.pending)[field] !== undefined;
    if (waiting) this.pending.update((pending) => without(pending, [field]));
    this.unbase(field);
    if (!waiting || !isEmpty(untracked(this.pending))) return;
    this.cancelTimer();
    this.settled();
  }

  /**
   * Send what is waiting now; `keepalive` lets the request outlive the page.
   * Answers whether the server now holds everything edited: false when a save
   * failed (`failed()`), or met a change made elsewhere.
   */
  flush(keepalive = false): Promise<boolean> {
    this.cancelTimer();
    return this.send(keepalive);
  }

  /**
   * On a stale revision: read the draft again, take it as the newest, set aside
   * every edit made on the old one, hand it to the editor, and say so. False when
   * it could not be read, and then the edits still wait on the old revision.
   */
  async reloadAfterConflict(id: string): Promise<boolean> {
    const fresh = await this.readAgain(id);
    if (fresh) this.setAside(fresh);
    return fresh !== null;
  }

  /** The draft as the server holds it now, or null when it could not be read, which is said unless `quiet`. */
  private async readAgain(id: string, quiet = false): Promise<DraftDetail | null> {
    try {
      return await fetchThemeDraft(id);
    } catch (error) {
      if (!quiet) this.toast.error(apiErrorMessage(error, 'The draft changed elsewhere, and could not be fetched again.'));
      return null;
    }
  }

  /** Take `fresh`, changed elsewhere, in place of every edit not yet saved, and say so. */
  private setAside(fresh: DraftDetail): void {
    // In one step, so no edit of the old draft is left to go out under the new revision.
    this.cancelTimer();
    this.pending.set({});
    this.sending.set({});
    this.begun.set(new Set());
    this.basedOn.clear();
    this.unanswered.clear();
    this.adopt(fresh);
    this.onConflict(fresh);
    this.toast.warning(CHANGED_ELSEWHERE);
  }

  private sendAfter(ms: number): void {
    this.cancelTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.send(false);
    }, ms);
  }

  private cancelTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Nothing waits on a retry any more. */
  private settled(): void {
    this.retryDelay = RETRY_DELAY_MS;
    if (!untracked(this.failedState)) return;
    this.failedState.set(false);
    this.toast.dismiss(SAVE_TOAST);
  }

  private async send(keepalive: boolean): Promise<boolean> {
    let landed = true;
    while (this.inFlight) landed = await this.inFlight;
    let body = this.pending();
    // A stylesheet removed since the edit was queued has nothing to save it to.
    if (body.css !== undefined && !this.current().styles) body = without(body, ['css']);
    this.pending.set({});
    this.sending.set(body);
    this.unbase('css');
    if (isEmpty(body)) {
      this.settled();
      return landed;
    }
    const run = this.put(keepalive);
    this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) this.inFlight = null;
    }
  }

  /** Save each part of what is being sent by itself, so one that fails holds back no other and is all that is sent again. */
  private async put(keepalive: boolean): Promise<boolean> {
    const failed: DraftField[] = [];
    let failure: unknown = null;
    this.savingState.set(true);
    try {
      for (const part of PARTS) {
        const outcome = await this.putPart(part, keepalive);
        if (outcome.kind === 'conflict') {
          // The editor holds the newer draft now, and none of what this save was for.
          this.settled();
          return false;
        }
        if (outcome.kind === 'failed') {
          failed.push(...part.fields);
          failure ??= outcome.error;
        }
      }
    } finally {
      this.savingState.set(false);
    }
    // A part undone since it failed waits on nothing.
    if (isEmpty(pick(this.pending(), failed))) {
      this.settled();
      return true;
    }
    if (!this.failedState()) this.toast.error(apiErrorMessage(failure, 'The atelier could not save the draft.'), { id: SAVE_TOAST });
    this.failedState.set(true);
    if (!this.gone) {
      this.sendAfter(this.retryDelay);
      this.retryDelay = Math.min(this.retryDelay * 2, RETRY_DELAY_MAX_MS);
    }
    return false;
  }

  /** Save what is being sent of one part, under the revision its edits were begun on. */
  private async putPart(part: Part, keepalive: boolean): Promise<Outcome> {
    const { fields, revision } = part;
    const sent = pick(this.sending(), fields);
    if (isEmpty(sent)) return { kind: 'saved' };
    const base = this.basedOn.get(revision) ?? this.current();
    const revisions = { revision: base.revision, manifestRevision: base.manifestRevision, stylesRevision: base.styles?.revision };
    // An operation that met a change made elsewhere may set the part aside while it is on its way.
    const wanted = () => !isEmpty(pick(this.sending(), fields));
    try {
      const fresh = await saveThemeDraft(base.id, { ...sent, ...revisions }, { keepalive });
      this.unanswered.delete(revision);
      if (wanted()) this.partSaved(part, fresh);
      this.adopt(fresh);
      return { kind: 'saved' };
    } catch (error) {
      const attempts = this.unanswered.get(revision) ?? [];
      if (error instanceof ApiFetchError && error.status === 409 && !isStoreShutAnswer(error)) {
        // With an answer outstanding it is not known that anyone else changed the draft, so that is not said.
        const fresh = await this.readAgain(base.id, attempts.length > 0);
        if (fresh) {
          if (!wanted()) return { kind: 'saved' };
          const ours = attempts.some(
            (attempt) => fields.every((field) => sameIn(field, attempt.base, base)) && hasLanded(attempt, fresh, fields),
          );
          if (!ours) {
            this.setAside(fresh);
            return { kind: 'conflict' };
          }
          // No attempt is left to be found again, so a second refusal is a change made elsewhere.
          this.unanswered.delete(revision);
          const rest = this.editedSince(part, base, fresh);
          this.partSaved(part, fresh, rest);
          this.adopt(fresh);
          return await this.putPart(part, keepalive);
        }
      } else if (wanted() && !attempts.some((attempt) => attempt.base === base && jsonEqual(attempt.sent, sent))) {
        this.unanswered.set(revision, [...attempts, { base, sent }]);
      }
      if (!wanted()) return { kind: 'saved' };
      this.pending.update((pending) => ({ ...sent, ...pending }));
      this.sending.update((sending) => without(sending, fields));
      return { kind: 'failed', error };
    }
  }

  /** The server holds `fresh`, and of `part` only `rest` is still on its way. */
  private partSaved({ fields, revision }: Part, fresh: DraftDetail, rest: Pending = {}): void {
    this.sending.update((sending) => ({ ...without(sending, fields), ...rest }));
    // What was edited since was edited over what has just been saved.
    if (fields.some((field) => this.holds(field))) this.basedOn.set(revision, fresh);
    else this.basedOn.delete(revision);
  }

  /** What is being sent of `part` that `fresh`, written by an earlier save of ours over `base`, does not hold. */
  private editedSince({ fields }: Part, base: DraftDetail, fresh: DraftDetail): Pending {
    const sending = this.sending();
    const rest: Pending = {};
    const keep = <F extends DraftField>(field: F, value: Pending[F]) => (rest[field] = value);
    for (const field of fields) {
      if (sending[field] !== undefined) {
        if (!jsonEqual(asWritten(sending, field), FIELD_OF[field](fresh))) keep(field, sending[field]);
      } else if (!this.holds(field) && !sameIn(field, base, fresh)) {
        // Undone while the answer was awaited, when it was not known to have been saved.
        keep(field, FIELD_OF[field](base));
      }
    }
    return rest;
  }
}

/** Said when something that reads the saved draft is asked for while edits cannot be saved. */
export const UNSAVED = 'Your latest changes have not been saved, so this must wait. They are kept, and will be sent again shortly.';

export interface RunOptions {
  /** Say a failure in a toast (the default); off when the caller shows it in place. */
  toast?: boolean;
}

/**
 * Running a manifest or file operation on the open draft.
 *
 * Every asset section changes the draft through one of the draft's named
 * operations (`?action=add-font`, `remove-file`, `set-manifest` …). Each
 * carries the manifest revision it was read at and returns the fresh draft.
 * `run` does the parts every caller shares, in order: flush the unsaved edits
 * (so they are not lost behind the operation) and go no further if that fails, call with the newest manifest
 * revision, adopt the returned draft, and, on a stale revision, read the
 * draft again and say who else may have changed it.
 */
@Injectable()
export class DraftOperations {
  private readonly saver = inject(DraftSaver);
  private readonly toast = inject(ToastService);
  private readonly count = signal(0);

  /** Sends everything unsaved, and answers as the saver's. The editor sets it, so the stylesheet's pending keystrokes go too. */
  flush: () => Promise<boolean> = () => this.saver.flush();

  /** An operation is under way. */
  busy(): boolean {
    return this.count() > 0;
  }

  async run<T extends { draft: DraftDetail }>(
    call: (manifestRevision: string, id: string) => Promise<T>,
    options?: RunOptions,
  ): Promise<OperationResult<T>> {
    this.count.update((n) => n + 1);
    try {
      if (!(await this.flush())) {
        // Met a change made elsewhere: the saver has read the draft again and said so.
        if (!this.saver.failed()) return { ok: false, message: CHANGED_ELSEWHERE, conflict: true };
        if (options?.toast ?? true) this.toast.error(UNSAVED);
        return { ok: false, message: UNSAVED };
      }
      const before = this.saver.current();
      try {
        const value = await call(before.manifestRevision, before.id);
        this.saver.adopt(value.draft);
        return { ok: true, value };
      } catch (error) {
        if (isStale(error)) {
          await this.saver.reloadAfterConflict(before.id);
          return { ok: false, message: CHANGED_ELSEWHERE, conflict: true };
        }
        const failure = describeFailure(error);
        if (options?.toast ?? true) {
          this.toast.error(failure.usedBy ? `${failure.message} — used by ${failure.usedBy.join(', ')}` : failure.message);
        }
        return failure;
      }
    } finally {
      this.count.update((n) => n - 1);
    }
  }
}
