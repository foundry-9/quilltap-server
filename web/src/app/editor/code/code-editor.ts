import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  input,
  output,
  signal,
  untracked,
  viewChild,
  type OnDestroy,
  type OnInit,
} from '@angular/core';
import { history, redo, undo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { EditorState, type Plugin, type Transaction } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';

import {
  countLines,
  detectIndentUnit,
  detectLineEnding,
  fromEditorText,
  lineStarts,
  toEditorText,
  type LineEnding,
} from '@/lib/editor/code-text';

import { Icon, type IconName } from '../../ui/icon';
import { codeText, createCodeDocument, heldText, insertTextAt, selectOffsets, selectionOffsets } from './code-document';
import { codeKeysPlugin } from './code-keys';
import { highlightPlugin } from './highlight';

export type CodeEditorLanguage = 'json' | 'css';

export type CodeEditorSeverity = 'error' | 'warning' | 'info';

export interface CodeEditorMarker {
  /** 1-based line number. A line past the end is shown on the last line. */
  line: number;
  severity: CodeEditorSeverity;
  message: string;
}

/** The worst marker on one line, with every message on it. */
interface MarkedLine {
  line: number;
  severity: CodeEditorSeverity;
  messages: string[];
}

const SEVERITY_LABEL: Record<CodeEditorSeverity, string> = {
  error: 'Error',
  warning: 'Warning',
  info: 'Note',
};

const SEVERITY_ICON: Record<CodeEditorSeverity, IconName> = {
  error: 'alert-circle',
  warning: 'alert-triangle',
  info: 'info',
};

const MARKER_CLASS: Record<CodeEditorSeverity, string> = {
  error: 'qt-code-editor-marker-error',
  warning: 'qt-code-editor-marker-warning',
  info: 'qt-code-editor-marker-info',
};

const BAND_CLASS: Record<CodeEditorSeverity, string> = {
  error: 'qt-code-editor-band-error',
  warning: 'qt-code-editor-band-warning',
  info: 'qt-code-editor-band-info',
};

const PROBLEM_CLASS: Record<CodeEditorSeverity, string> = {
  error: 'qt-code-editor-problem-error',
  warning: 'qt-code-editor-problem-warning',
  info: 'qt-code-editor-problem-info',
};

const SEVERITY_RANK: Record<CodeEditorSeverity, number> = { error: 0, warning: 1, info: 2 };

/** A 1-based line number held to the lines that exist. */
function clampLine(line: number, lineCount: number): number {
  return Math.min(Math.max(1, Math.floor(line) || 1), lineCount);
}

/** Markers on lines that exist (a line past the end moves to the last), in line order. */
function clampMarkers(markers: readonly CodeEditorMarker[], lineCount: number): CodeEditorMarker[] {
  return markers
    .map((marker) => ({ ...marker, line: clampLine(marker.line, lineCount) }))
    .sort((a, b) => a.line - b.line || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
}

/** The worst marker on each line, with every message on it. */
function markersByLine(markers: readonly CodeEditorMarker[]): MarkedLine[] {
  const lines = new Map<number, MarkedLine>();
  for (const marker of markers) {
    const entry = lines.get(marker.line);
    if (!entry) {
      lines.set(marker.line, { line: marker.line, severity: marker.severity, messages: [marker.message] });
    } else {
      entry.messages.push(marker.message);
      if (SEVERITY_RANK[marker.severity] < SEVERITY_RANK[entry.severity]) entry.severity = marker.severity;
    }
  }
  return [...lines.values()];
}

let nextCodeEditorId = 0;

/**
 * A plain-text ProseMirror editor for one JSON or CSS file, with Prism
 * highlighting, line numbers, problem markers and keyboard indentation: the
 * port of `CodeEditor` (`components/code-editor/CodeEditor.tsx`).
 *
 * Decisions of record (docs/developer/features/complete/calliope-live-spec-g-custom-css.md):
 *
 * - **It hands back exactly what it was given** (decision 5). Tabs, line
 *   endings and the final newline survive; mounting, or a refetch that
 *   brings back what it last emitted, emits nothing. Line endings are
 *   handled in `@/lib/editor/code-text`.
 *
 *   **Two kinds of file are the exception, ported from React as it behaves
 *   (a bug there, reported in the row's pull request, not fixed here).** A
 *   pause (`debounceMs`) after mounting, and after every `value` that
 *   replaces the document, the editor compares the text it holds, in the
 *   file's line ending, with the value it was given, and emits it when they
 *   differ, with nothing typed. They differ for a file that mixes `\r\n`
 *   and `\n` (emitted in the ending it used more; a tie goes to `\n`) and
 *   for a file with a `\r` before a `\r\n` (that `\r` is dropped:
 *   `heldText`). For every other file they are equal and nothing is emitted;
 *   the guard is the one every emission passes (`emit`: the text against
 *   what was last emitted or given), as in React.
 * - **It owns its text.** The parent hears about edits through a debounced
 *   `changed` (and may `flush()` it); no signal follows the keystrokes. A new
 *   `value` replaces the document only when it differs from what the editor
 *   last emitted, so a save's echo does not move the caret.
 * - **Undo is the editor's own** (decision 2; `prosemirror-history`), cleared
 *   when the parent replaces the document.
 * - **Tab indents, Shift+Tab outdents, Escape then Tab leaves**, and the
 *   accessible description says so (`./code-keys.ts`).
 * - **Enter after `{` or `[` indents one unit, and a closing brace typed on
 *   a line of indentation steps back out** (Spec I, decision 1). The rules
 *   are `planEnter` / `planCloseBracket` in `@/lib/editor/code-text`; which
 *   braces are structure is the highlighter's say (`./highlight.ts`).
 *
 * The host element is React's root `div.qt-code-editor`, so a caller's
 * `class` on it is React's `className`. One of `ariaLabel` / `ariaLabelledBy`
 * is required. React's `CodeEditorHandle` is this class's public methods.
 *
 * @example
 * <qt-code-editor [value]="css()" language="css" ariaLabel="Custom CSS" (changed)="save($event)" />
 */
@Component({
  selector: 'qt-code-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: {
    class: 'qt-code-editor',
    '[attr.data-language]': 'language()',
  },
  template: `
    <div
      #scroll
      class="qt-code-editor-scroll"
      [style.height]="height() || null"
      [style.min-height]="height() ? null : minHeight()"
      [style.max-height]="height() ? null : maxHeight()"
    >
      <div class="qt-code-editor-body">
        <div class="qt-code-editor-gutter">
          <pre #numbers class="qt-code-editor-line-numbers" aria-hidden="true">{{ lineNumbers() }}</pre>
          @for (entry of marked(); track entry.line) {
            <button
              type="button"
              class="qt-code-editor-marker"
              [class]="markerClass[entry.severity]"
              [style.--qt-code-editor-marker-line]="entry.line - 1"
              [attr.aria-label]="markerLabel(entry)"
              (click)="revealLine(entry.line)"
            >
              <qt-icon [name]="severityIcon[entry.severity]" class="qt-code-editor-marker-icon" />
              <span class="qt-code-editor-tooltip" aria-hidden="true">
                @for (message of entry.messages; track $index) {
                  <span class="qt-code-editor-tooltip-line">{{ message }}</span>
                }
              </span>
            </button>
          }
        </div>
        <div class="qt-code-editor-text">
          @for (entry of marked(); track entry.line) {
            <div
              aria-hidden="true"
              class="qt-code-editor-band"
              [class]="bandClass[entry.severity]"
              [style.--qt-code-editor-marker-line]="entry.line - 1"
            ></div>
          }
          <div
            #content
            class="qt-code-editor-content"
            style="user-select: text; white-space: pre-wrap; word-break: break-word"
            [attr.role]="role()"
            [attr.aria-label]="ariaLabelledBy() ? null : (ariaLabel() ?? null)"
            [attr.aria-labelledby]="ariaLabelledBy() ?? null"
            [attr.aria-describedby]="descriptionId"
            [attr.aria-multiline]="role() ? 'true' : null"
            [attr.aria-readonly]="readOnly() ? 'true' : null"
            [attr.aria-autocomplete]="readOnly() && role() ? 'none' : null"
            [attr.tabindex]="readOnly() ? -1 : null"
            spellcheck="false"
            autocapitalize="off"
            autocorrect="off"
          ></div>
        </div>
      </div>
    </div>
    <p [id]="descriptionId" class="sr-only">Tab indents and Shift+Tab outdents. To step out of the editor, press Escape and then Tab.</p>
    @if (problems().length > 0) {
      <ul [id]="problemsId" class="qt-code-editor-problems" aria-label="Problems in this file">
        @for (problem of problems(); track $index) {
          <li>
            <button
              type="button"
              class="qt-code-editor-problem"
              [class]="problemClass[problem.severity]"
              (click)="revealLine(problem.line)"
            >
              <qt-icon [name]="severityIcon[problem.severity]" class="qt-code-editor-marker-icon" />
              <span class="sr-only">{{ severityLabel[problem.severity] }}, </span>
              <span class="qt-code-editor-problem-line">Line {{ problem.line }}</span>
              <span class="qt-code-editor-problem-message">{{ problem.message }}</span>
            </button>
          </li>
        }
      </ul>
    }
  `,
})
export class CodeEditor implements OnInit, OnDestroy {
  readonly value = input.required<string>();
  readonly language = input.required<CodeEditorLanguage>();
  readonly readOnly = input(false);
  readonly markers = input<readonly CodeEditorMarker[]>([]);
  /** The accessible name. One of `ariaLabel` / `ariaLabelledBy` is required. */
  readonly ariaLabel = input<string>();
  readonly ariaLabelledBy = input<string>();
  /** Milliseconds of quiet before `changed` fires. Default 400. */
  readonly debounceMs = input(400);
  /** CSS height of the scrolling area; when absent it grows from `minHeight` to `maxHeight`. */
  readonly height = input<string>();
  readonly minHeight = input('8rem');
  readonly maxHeight = input('32rem');

  /** Fires after a pause in typing with the whole text, in the file's own line endings. */
  readonly changed = output<string>();

  private readonly baseId = `qt-code-editor-${nextCodeEditorId++}`;
  protected readonly descriptionId = `${this.baseId}-keys`;
  protected readonly problemsId = `${this.baseId}-problems`;
  protected readonly severityIcon = SEVERITY_ICON;
  protected readonly severityLabel = SEVERITY_LABEL;
  protected readonly markerClass = MARKER_CLASS;
  protected readonly bandClass = BAND_CLASS;
  protected readonly problemClass = PROBLEM_CLASS;

  private readonly scroller = viewChild.required<ElementRef<HTMLDivElement>>('scroll');
  private readonly numbers = viewChild.required<ElementRef<HTMLPreElement>>('numbers');
  private readonly content = viewChild.required<ElementRef<HTMLDivElement>>('content');

  private readonly lineCount = signal(1);

  protected readonly lineNumbers = computed(() => {
    let out = '1';
    for (let i = 2; i <= this.lineCount(); i++) out += '\n' + i;
    return out;
  });

  protected readonly problems = computed(() => clampMarkers(this.markers(), this.lineCount()));
  protected readonly marked = computed(() => markersByLine(this.problems()));

  /** A text box when it can be typed in or has a name; an unnamed read-only editor has no role. */
  protected readonly role = computed(() => {
    const named = [this.ariaLabel(), this.ariaLabelledBy()].some((name) => typeof name === 'string' && name.trim() !== '');
    return !this.readOnly() || named ? 'textbox' : null;
  });

  private view: EditorView | null = null;
  /** The document until the view is mounted; the view holds it from then on. */
  private pending: EditorState | null = null;
  /** What was last handed to the parent (or given by it): the source of truth for "changed". */
  private lastEmitted: string | null = null;
  private lineEnding: LineEnding = 'lf';
  private indentUnit = '  ';
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the editor has had a caret: until then, text is inserted at the end. */
  private caretKnown = false;
  private debounceSeen: number | null = null;

  private readonly plugins: Plugin[] = [
    codeKeysPlugin(() => this.indentUnit),
    history(),
    keymap({ 'Mod-z': undo, 'Mod-y': redo, 'Shift-Mod-z': redo }),
  ];

  constructor() {
    // A new value from outside: replace the document only when it differs
    // from what the editor last emitted.
    effect(() => {
      const value = this.value();
      untracked(() => this.acceptValue(value));
    });

    effect(() => {
      this.readOnly();
      untracked(() => this.view?.setProps({ editable: () => !this.readOnly() }));
    });

    // The wait changed: what was typed in the last pause reaches the parent
    // now, as it does in React (whose listener is registered again).
    effect(() => {
      const debounceMs = this.debounceMs();
      untracked(() => {
        if (this.debounceSeen !== null && this.debounceSeen !== debounceMs && this.timer) this.emit();
        this.debounceSeen = debounceMs;
      });
    });

    effect(() => {
      const element = this.content().nativeElement;
      untracked(() => this.mount(element));
    });
  }

  ngOnInit(): void {
    this.acceptValue(this.value());
  }

  ngOnDestroy(): void {
    // Whatever was typed in the last pause still reaches the parent.
    if (this.timer) this.emit();
    this.view?.destroy();
    this.view = null;
  }

  /** Emit a pending change now, if there is one. */
  flush(): void {
    if (this.timer) this.emit();
  }

  /** Insert text at the caret (or where it last was), replacing any selection, and focus the editor. */
  insertAtCursor(text: string): void {
    const view = this.view;
    if (!view || !view.editable) return;
    const end = codeText(view.state.doc).length;
    const offsets = this.caretKnown ? selectionOffsets(view.state) : { anchor: end, focus: end };
    view.dispatch(insertTextAt(view.state.tr, offsets.anchor, offsets.focus, heldText(toEditorText(text))));
    this.focus();
  }

  /**
   * Move the caret to the start of a 1-based line, scroll it into view and
   * focus the editor. With `{ focus: false }` it only scrolls the line into
   * view, leaving the caret and the focus where they are (a request from
   * elsewhere, a character's `doc_focus`, must not take the keyboard).
   */
  revealLine(line: number, options?: { focus?: boolean }): void {
    const view = this.view;
    if (!view) return;
    const text = codeText(view.state.doc);
    if (options?.focus === false) {
      this.scrollToLine(clampLine(line, countLines(text)));
      return;
    }
    const starts = lineStarts(text);
    const target = clampLine(line, starts.length);
    view.dispatch(selectOffsets(view.state.tr, starts[target - 1]));
    this.focus();
    this.scrollToLine(target);
    // Focusing may scroll the caret into view on its own; land on the line regardless.
    requestAnimationFrame(() => this.scrollToLine(target));
  }

  /** Focus the editor without moving the caret. */
  focus(): void {
    const view = this.view;
    if (!view) return;
    // ProseMirror focuses only an editable view; a read-only one is focused as an element.
    if (view.editable) view.focus();
    else view.dom.focus({ preventScroll: true });
  }

  /** The element that scrolls, for a host that keeps its scroll position. */
  scrollElement(): HTMLDivElement | null {
    return this.view ? this.scroller().nativeElement : null;
  }

  /** The ProseMirror view, for a spec that drives the editor as a person's keys and caret would. Null before the first render. */
  editorView(): EditorView | null {
    return this.view;
  }

  protected markerLabel(entry: MarkedLine): string {
    return `Line ${entry.line}: ${SEVERITY_LABEL[entry.severity]}: ${entry.messages.join('; ')}`;
  }

  private state(): EditorState | null {
    return this.view ? this.view.state : this.pending;
  }

  private acceptValue(value: string): void {
    if (value === this.lastEmitted) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.lastEmitted = value;
    this.lineEnding = detectLineEnding(value);
    const text = toEditorText(value);
    this.indentUnit = detectIndentUnit(text);
    const held = heldText(text);

    // A fresh state: the history of the document it replaces goes with it.
    const before = this.state();
    const caret = before && this.caretKnown ? selectionOffsets(before) : null;
    let state = EditorState.create({
      doc: createCodeDocument(held, this.language()),
      plugins: [highlightPlugin(this.language()), ...this.plugins],
    });
    if (caret) state = state.apply(selectOffsets(state.tr, caret.anchor, caret.focus));

    if (this.view) this.view.updateState(state);
    else this.pending = state;
    this.lineCount.set(countLines(held));

    // As in React, where the first highlighting of a document counts as a
    // change: after the usual pause the held text is compared with the value
    // given, and handed back if it differs (see the class comment).
    this.timer = setTimeout(() => this.emit(), this.debounceMs());
  }

  private mount(element: HTMLDivElement): void {
    if (this.view || !this.pending) return;
    const state = this.pending;
    this.pending = null;
    this.view = new EditorView(
      { mount: element },
      {
        state,
        editable: () => !this.readOnly(),
        dispatchTransaction: (tr) => this.dispatch(tr),
        handleDOMEvents: {
          focus: () => {
            this.caretKnown = true;
            return false;
          },
        },
      },
    );
  }

  private dispatch(tr: Transaction): void {
    const view = this.view;
    if (!view) return;
    view.updateState(view.state.apply(tr));
    if (tr.selectionSet || tr.docChanged) this.caretKnown = true;
    if (!tr.docChanged) return;
    this.lineCount.set(countLines(codeText(view.state.doc)));
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.emit(), this.debounceMs());
  }

  private emit(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const state = this.state();
    if (!state) return;
    const text = fromEditorText(codeText(state.doc), this.lineEnding);
    if (text === this.lastEmitted) return;
    this.lastEmitted = text;
    this.changed.emit(text);
  }

  private scrollToLine(line: number): void {
    const scroller = this.scroller().nativeElement;
    const numbers = this.numbers().nativeElement;
    const style = getComputedStyle(numbers);
    const lineHeight = parseFloat(style.lineHeight) || 20;
    const padTop = parseFloat(style.paddingTop) || 0;
    const top = padTop + (line - 1) * lineHeight;
    if (top < scroller.scrollTop || top + lineHeight > scroller.scrollTop + scroller.clientHeight) {
      scroller.scrollTop = Math.max(0, top - scroller.clientHeight / 2 + lineHeight / 2);
    }
  }
}
