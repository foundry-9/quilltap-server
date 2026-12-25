import { Injectable, computed, signal, type Signal } from '@angular/core';

import type { ThemeTokensDocument } from '@/lib/themes/engine/client';
import {
  EMPTY_HISTORY,
  analyse,
  recordEdit,
  redoStep,
  undoStep,
  type EditHistory,
  type EditorMode,
  type EditorSnapshot,
} from '@/lib/themes/editor-model';

import { draftOf, jsonEqual, type Draft } from '../../data/draft';

/** An edit: a function from the snapshot to a tokens document. */
export type TokenChange = (snapshot: EditorSnapshot) => ThemeTokensDocument;

/**
 * The editing state around an open draft's tokens: the snapshot rows read, the
 * one `edit` every row calls, and undo and redo. A signal holds what is being
 * edited, so a row that computes its own view from `snapshot` is drawn again
 * only when that view changes.
 *
 * An edit is recorded in the history (successive edits of one key, a colour
 * drag, as one step) and becomes the draft. The draft editor provides one and
 * says what it edits with `follow`.
 */
@Injectable()
export class DraftEditing {
  private draft: Draft<ThemeTokensDocument> | null = null;
  private mode: Signal<EditorMode> = signal<EditorMode>('light');
  private edits: (tokens: ThemeTokensDocument) => void = () => {};
  /** The steps, and the document they lead to. */
  private readonly recorded = signal<{ steps: EditHistory; doc: ThemeTokensDocument | null }>({ steps: EMPTY_HISTORY, doc: null });

  /** The tokens as edited. */
  readonly tokens = computed(() => this.edited().value());
  private readonly analysis = computed(() => analyse(this.tokens()));
  readonly resolved = computed(() => this.analysis().resolved);
  readonly findings = computed(() => this.analysis().findings);
  readonly snapshot = computed<EditorSnapshot>(() => ({
    tokens: this.tokens(),
    resolved: this.resolved(),
    findings: this.findings(),
    mode: this.mode(),
  }));
  /** The steps that still lead to what is shown: none once a version from elsewhere was taken, which undoing would erase. */
  private readonly history = computed(() => {
    const { steps, doc } = this.recorded();
    return doc && jsonEqual(doc, this.tokens()) ? steps : EMPTY_HISTORY;
  });
  readonly canUndo = computed(() => this.history().past.length > 0);
  readonly canRedo = computed(() => this.history().future.length > 0);

  /**
   * Edit the tokens the server holds, in the mode shown. Called once, before anything is read.
   * `edits` is handed the tokens of every edit, undo and redo as it is made: a save that lands
   * before the next render must already find it there.
   */
  follow(serverTokens: () => ThemeTokensDocument, mode: Signal<EditorMode>, edits: (tokens: ThemeTokensDocument) => void = () => {}): void {
    this.draft = draftOf(serverTokens);
    this.mode = mode;
    this.edits = edits;
  }

  /** Make an edit; `key` names what changed (edits of one key in quick succession undo as one). */
  edit(key: string, change: TokenChange): void {
    const before = this.tokens();
    const after = change(this.snapshot());
    if (after === before || jsonEqual(after, before)) return;
    this.apply(after, recordEdit(this.history(), before, key, Date.now()));
  }

  undo(): void {
    const step = undoStep(this.history(), this.tokens());
    if (step) this.apply(step.doc, step.history);
  }

  redo(): void {
    const step = redoStep(this.history(), this.tokens());
    if (step) this.apply(step.doc, step.history);
  }

  /** Take what the server holds in place of what was edited; there is nothing to undo to. */
  reset(): void {
    this.recorded.set({ steps: EMPTY_HISTORY, doc: null });
    this.edited().reset();
  }

  private edited(): Draft<ThemeTokensDocument> {
    if (!this.draft) throw new Error('DraftEditing is read before it follows a draft');
    return this.draft;
  }

  private apply(tokens: ThemeTokensDocument, history: EditHistory): void {
    this.recorded.set({ steps: history, doc: tokens });
    this.edited().set(tokens);
    this.edits(tokens);
  }
}
