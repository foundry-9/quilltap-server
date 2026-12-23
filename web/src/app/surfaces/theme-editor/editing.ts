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
 * The editing state around an open draft's tokens: the snapshot rows read,
 * the one `edit` every row calls, and undo and redo. The port of `useEditing`
 * (`components/theme-editor/use-editing.ts`) and of the store its rows
 * subscribed to (`editor-store.ts`): a signal is that store, so a row that
 * computes its own view from `snapshot` is drawn again only when that view
 * changes.
 *
 * An edit is recorded in the history (successive edits of one key, a colour
 * drag, as one step) and becomes the draft. The draft editor provides one and
 * says what it edits with `follow`.
 */
@Injectable()
export class DraftEditing {
  private draft: Draft<ThemeTokensDocument> | null = null;
  private mode: Signal<EditorMode> = signal<EditorMode>('light');
  private readonly history = signal<EditHistory>(EMPTY_HISTORY);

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
  readonly canUndo = computed(() => this.history().past.length > 0);
  readonly canRedo = computed(() => this.history().future.length > 0);

  /** Edit the tokens the server holds, in the mode shown. Called once, before anything is read. */
  follow(serverTokens: () => ThemeTokensDocument, mode: Signal<EditorMode>): void {
    this.draft = draftOf(serverTokens);
    this.mode = mode;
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

  /** Take a document from elsewhere in place of what was edited; there is nothing to undo to. */
  replace(tokens: ThemeTokensDocument): void {
    this.apply(tokens, EMPTY_HISTORY);
  }

  private edited(): Draft<ThemeTokensDocument> {
    if (!this.draft) throw new Error('DraftEditing is read before it follows a draft');
    return this.draft;
  }

  private apply(tokens: ThemeTokensDocument, history: EditHistory): void {
    this.history.set(history);
    this.edited().set(tokens);
  }
}
