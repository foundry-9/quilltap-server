import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  EnvironmentInjector,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { $importMarkdownWith } from '@/lib/editor/lexical/markdown-bridge';
import { readBlockTexts, registerDocumentChangeTracker, type LinePosition } from '@/lib/editor/lexical/plugins/document-change-tracker';
import { runDocumentFocus, type FocusRequest } from '@/lib/editor/lexical/plugins/document-focus';
import { blockIndexForLine, frontmatterLineCount } from '@/lib/editor/markdown-source-lines';
import { CONFLICT_BODY, CONFLICT_CHOICES, CONFLICT_STATUS, CONFLICT_TITLE, type ConflictChoice } from '@/lib/ui/document-mode/document-conflict';
import type { ActiveDocument } from '@/lib/ui/document-mode/document-mode';
import { documentEditorKind, documentTypeLabel, focusLineInText, type DocumentEditorKind } from '@/lib/ui/document-mode/editor-kind';
import { keepLineEndings } from '@/lib/ui/document-mode/line-endings';
import { CODE_EDITOR_EMIT_MS, countWords, documentPaneUri, documentShareName, extractFrontmatter } from '@/lib/ui/document-mode/pane';

import { injectChatSettings } from '../../data/chat-settings';
import { injectCharAids, injectDocReferences, injectSmartTypography, injectTextReplacements } from '../../data/editor-aids';
import { CodeEditor } from '../../editor/code/code-editor';
import { EDITOR_NODES, EDITOR_TRANSFORMERS } from '../../editor/lexical-mount';
import { hostPlugins } from '../../editor/plugin-sets';
import { RichEditor } from '../../editor/rich-editor';
import { ActivateOnKey } from '../../ui/activate-on-key';
import { Autofocus } from '../../ui/autofocus';
import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { DialogService } from '../../ui/dialog.service';
import { FormattingToolbar } from '../../ui/formatting-toolbar';
import { Icon } from '../../ui/icon';
import { OpenedMarkdown } from '../../ui/opened-markdown';
import { ShareService } from '../../ui/share';
import { ToastService } from '../../ui/toast.service';
import type { EmbedDocument } from '../library/doors';
import { MarkdownDocumentView } from '../library/markdown-document-view';
import { DocumentDiagramEditor } from './document-diagram-editor';
import { DocumentGutter } from './document-gutter';
import { FrontmatterTable } from './frontmatter-table';

/** An edit, and which load of the document it was made on. */
export interface DocumentEdit {
  content: string;
  /** The pane's `contentVersion` when it was made: an edit of an earlier load is not the document's. */
  version: number;
}

const NO_LINES: ReadonlySet<number> = new Set();

/** The frontmatter block in front of an edited body, on a line of its own even where the file ended at its fence. */
function withFrontmatter(rawBlock: string | null, body: string): string {
  if (!rawBlock) return body;
  return body && !rawBlock.endsWith('\n') ? `${rawBlock}\n${body}` : `${rawBlock}${body}`;
}

/**
 * One open document and its editor. Markdown gets the rich editor with its
 * toolbar, its source view and its reading view; a diagram its drawing above
 * its source; JSON and CSS the code editor; anything else a plain text area
 * (`documentEditorKind`).
 *
 * The pane holds no text of its own: `document().content` is the document, and
 * every edit goes up through `edited` with the whole file, frontmatter
 * included. The host saves (`DocumentSaver`) and says when a different text has
 * been loaded by raising `contentVersion`, which makes a new rich editor: the
 * caret, the focus and the undo history of the old text go with it.
 *
 * **What is opened is not changed by being opened.** The rich editor reports
 * only edits, and while it still holds what it was given the file's own bytes
 * are the text ({@link OpenedMarkdown}); so a host never "absorbs" a first
 * change, and passes `absorbNext: false` to its saver.
 *
 * There is no Maximize button: every chat is in the workspace.
 */
@Component({
  selector: 'qt-document-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ActivateOnKey,
    Autofocus,
    CodeEditor,
    DocumentDiagramEditor,
    DocumentGutter,
    FormattingToolbar,
    FrontmatterTable,
    Icon,
    MarkdownDocumentView,
    RichEditor,
  ],
  host: { class: 'flex flex-col h-full' },
  template: `
    <div class="qt-doc-header">
      <span class="qt-doc-badge">Document</span>

      @if (renaming()) {
        <input
          #title
          qtAutofocus
          aria-label="Document title"
          class="qt-doc-title-input"
          [value]="document().displayTitle"
          (blur)="submitTitle(title.value)"
          (keydown.enter)="submitTitle(title.value)"
          (keydown.escape)="renaming.set(false)"
        />
      } @else {
        <span class="qt-doc-title cursor-pointer" role="button" tabindex="0" title="Click to rename" qtActivateOnKey (click)="renaming.set(true)">{{ document().displayTitle }}</span>
      }

      <div class="flex items-center gap-1">
        <!-- The text on screen, saved or not; only where the shell or the browser can share. -->
        @if (share.canShareFile(shareName().filename, shareName().mimeType)) {
          <button #shareButton type="button" class="qt-doc-header-button" title="Share…" aria-label="Share document" (click)="shareText(shareButton)">
            <qt-icon name="share" class="w-4 h-4" />
          </button>
        }
        <button type="button" class="qt-doc-header-button" title="Delete document" aria-label="Delete document" (click)="askDelete()">
          <qt-icon name="trash" class="w-4 h-4" />
        </button>
        <button type="button" class="qt-doc-header-button" title="Exit document mode" aria-label="Exit document mode" (click)="close()">
          <qt-icon name="close" class="w-4 h-4" />
        </button>
      </div>
    </div>

    <div class="qt-doc-uri-row">
      <span class="qt-doc-uri-label">URL</span>
      <span class="qt-doc-uri-value" [title]="uri()">{{ uri() }}</span>
      <button
        type="button"
        class="qt-doc-uri-copy-button"
        [title]="clipboard.copied() ? 'Copied' : 'Copy URL'"
        [attr.aria-label]="clipboard.copied() ? 'Copied URL' : 'Copy URL'"
        (click)="copyUri()"
      >
        <qt-icon name="copy" class="w-3.5 h-3.5" />
      </button>
    </div>

    @if (inConflict()) {
      <div class="qt-alert-warning m-2" role="alert">
        <p class="font-medium">{{ conflictTitle }}</p>
        <p class="text-sm">{{ conflictBody }}</p>
        <div class="flex flex-wrap gap-2 mt-2">
          @for (option of conflictChoices; track option.choice) {
            <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="isSaving()" (click)="chooseVersion(option.choice)">{{ option.label }}</button>
          }
        </div>
      </div>
    }

    @switch (surface()) {
      @case ('markdown') {
        <div class="qt-doc-toolbar">
          <qt-formatting-toolbar
            [editor]="rich()?.editor() ?? null"
            [roleplayTemplateId]="roleplayTemplateId()"
            [showSource]="showSource()"
            [sourceTextarea]="textarea()?.nativeElement ?? null"
            sourceToggle
            [showRead]="showRead()"
            readToggle
            (sourceChanged)="editHeld($event)"
            (sourceToggled)="toggleSource()"
            (readToggled)="toggleRead()"
          />
        </div>
        @if (showRead()) {
          <div #scroller class="qt-doc-reading-view" role="region" aria-label="Document reading view" (scroll)="onScroll()">
            @defer (on immediate) {
              <qt-markdown-document-view [content]="document().content" [keptAt]="keptAt()" />
            }
          </div>
        } @else if (showSource()) {
          <div #scroller class="flex-1 overflow-y-auto" (focusout)="blurred.emit()" (scroll)="onScroll()">
            <textarea
              #textarea
              aria-label="Document source"
              class="w-full h-full p-4 qt-bg-input qt-text-primary font-mono text-sm resize-none outline-none"
              style="line-height: 1.6; min-height: 100%; background-color: var(--color-background)"
              spellcheck="false"
              [value]="document().content"
              (input)="editHeld(textarea.value)"
            ></textarea>
          </div>
        } @else {
          <div #scroller class="qt-doc-editor-with-gutter" (focusout)="blurred.emit()" (scroll)="onScroll()">
            <qt-document-gutter
              [changedLines]="changedLines()"
              [attentionTop]="attentionTop()"
              [linePositions]="linePositions()"
              [totalHeight]="totalHeight()"
            />
            <div class="flex-1">
              @if (inEditor().rawBlock !== null) {
                <qt-frontmatter-table [data]="inEditor().data" />
              }
              @for (version of [contentVersion()]; track version) {
                <qt-rich-editor
                  ariaLabel="Document editor"
                  lineHeight="1.6"
                  minHeight="100%"
                  [spellcheck]="spellcheck.data() ?? true"
                  [value]="bodyAtOpen()"
                  [plugins]="plugins"
                  (changed)="onRichEdit()"
                />
              }
            </div>
          </div>
        }
      }
      @case ('diagram') {
        <qt-document-diagram-editor
          [filePath]="document().filePath"
          [content]="document().content"
          (contentChanged)="editHeld($event)"
          (focusout)="blurred.emit()"
          (scrolled)="onScroll()"
        />
      }
      @case ('code') {
        <!-- JSON and CSS: highlighted, and handed back exactly as given. A change from outside replaces the text and keeps the caret where it can. -->
        <div class="flex-1 min-h-0 flex flex-col" (focusout)="onCodeBlur()">
          <qt-code-editor
            class="qt-doc-code-editor flex-1 min-h-0"
            ariaLabel="Document content"
            height="100%"
            [value]="document().content"
            [language]="codeLanguage()"
            [debounceMs]="codeEmitMs"
            (changed)="edit($event)"
          />
        </div>
      }
      @default {
        <!-- Every other file, as it is. -->
        <div #scroller class="flex-1 overflow-y-auto" (focusout)="blurred.emit()" (scroll)="onScroll()">
          <textarea
            #textarea
            aria-label="Document content"
            class="w-full h-full p-4 qt-bg-input qt-text-primary font-mono text-sm resize-none outline-none"
            style="line-height: 1.6; min-height: 100%; background-color: var(--color-background)"
            spellcheck="false"
            [value]="document().content"
            (input)="editHeld(textarea.value)"
          ></textarea>
        </div>
      }
    }

    <div class="qt-doc-status-bar">
      <span class="qt-doc-status-item">{{ typeLabel() }}</span>
      <span class="qt-doc-status-item">{{ words() }}</span>
      <span class="qt-doc-status-item"><span [class]="status().dot"></span>{{ status().label }}</span>
      <!-- Heard once a save is done, not at every Unsaved and Saving while typing. -->
      <span class="sr-only" role="status" aria-live="polite">{{ status().label === 'Saved' ? 'Saved' : '' }}</span>
    </div>
  `,
})
export class DocumentPane {
  readonly document = input.required<ActiveDocument>();
  readonly isDirty = input.required<boolean>();
  readonly isSaving = input.required<boolean>();
  /** The file changed elsewhere over unsaved text: the pane asks which version to keep. */
  readonly inConflict = input(false);
  /** Raised each time a text is loaded from the store. */
  readonly contentVersion = input.required<number>();
  /** The text as last saved: what the changed-block marks are measured against. */
  readonly baselineContent = input.required<string>();
  /** Where each file was scrolled to, by path; the host keeps it across openings. */
  readonly scrollPositions = input.required<Map<string, number>>();
  readonly roleplayTemplateId = input<string | null | undefined>(null);
  /** Pixels from the text's top to the eye of a character's attention; null when there is none. */
  readonly attentionTop = input<number | null>(null);
  /** A character's `doc_focus`, waiting to be shown. */
  readonly focusRequest = input<FocusRequest | null>(null);

  /** The whole file after an edit. */
  readonly edited = output<DocumentEdit>();
  /** The editor lost the focus, or its text is about to be shown another way: save what is unsaved. */
  readonly blurred = output<void>();
  readonly conflictResolved = output<ConflictChoice>();
  readonly closeAsked = output<void>();
  readonly deleteAsked = output<void>();
  readonly renameAsked = output<string>();
  /** Where the focused text sits, for the eye. */
  readonly focusResolved = output<number>();
  readonly focusProcessed = output<void>();

  protected readonly share = inject(ShareService);
  protected readonly clipboard = copyToClipboard(1200);
  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  protected readonly conflictTitle = CONFLICT_TITLE;
  protected readonly conflictBody = CONFLICT_BODY;
  protected readonly conflictChoices = CONFLICT_CHOICES;
  protected readonly codeEmitMs = CODE_EDITOR_EMIT_MS;
  protected readonly spellcheck = injectChatSettings((settings) => settings.composerSpellcheck);
  protected readonly plugins = hostPlugins({
    injector: inject(EnvironmentInjector),
    ...injectCharAids(),
    docReferences: injectDocReferences(),
    smartTypography: injectSmartTypography(),
    textReplacements: injectTextReplacements(),
  });

  protected readonly renaming = signal(false);
  // A Markdown file shows one of three surfaces: the rich editor (both false),
  // its source, or the reading view. Not remembered.
  protected readonly showSource = signal(false);
  protected readonly showRead = signal(false);

  // Decided per load, not per keystroke: a file never changes editor under the author's hands.
  private readonly kind = linkedSignal<string, DocumentEditorKind>({
    source: () => `${this.contentVersion()}|${this.document().filePath}`,
    computation: () => {
      const { filePath, content } = untracked(this.document);
      return documentEditorKind(filePath, content.length);
    },
  });
  protected readonly surface = computed(() => {
    const kind = this.kind();
    return kind === 'json' || kind === 'css' ? 'code' : kind;
  });
  protected readonly codeLanguage = computed(() => (this.kind() === 'css' ? 'css' : 'json'));

  protected readonly frontmatter = computed(() => extractFrontmatter(this.document().content));
  private readonly baselineBody = computed(() => extractFrontmatter(this.baselineContent()).body);
  /** The document as it stood when the rich editor on screen was made: the block kept out of it, and the body it opened on. */
  private readonly atOpen = computed(() => {
    this.contentVersion();
    // A rename to another type and back makes a new editor with no new load.
    this.kind();
    this.showSource();
    this.showRead();
    return untracked(this.frontmatter);
  });
  protected readonly bodyAtOpen = computed(() => this.atOpen().body);
  /**
   * The document as that editor holds it. A block typed or pasted into it is
   * its body text until the next editor is made, however much it reads as
   * frontmatter: it is not taken out from under the caret, nor put in front
   * of the text that already has it.
   */
  protected readonly inEditor = computed(() =>
    this.atOpen().rawBlock === null ? { rawBlock: null, body: this.document().content, data: {} } : this.frontmatter(),
  );

  protected readonly uri = computed(() => documentPaneUri(this.document()));
  protected readonly shareName = computed(() => documentShareName(this.document()));
  protected readonly typeLabel = computed(() => documentTypeLabel(this.document().filePath));
  protected readonly words = computed(() => {
    const count = countWords(this.surface() === 'markdown' ? this.frontmatter().body : this.document().content);
    return `${count.toLocaleString()} word${count !== 1 ? 's' : ''}`;
  });
  protected readonly status = computed(() => {
    if (this.isSaving()) return { label: 'Saving...', dot: 'qt-doc-status-saving' };
    if (this.inConflict()) return { label: CONFLICT_STATUS, dot: 'qt-doc-status-saving' };
    if (this.isDirty()) return { label: 'Unsaved', dot: 'qt-doc-status-saving' };
    return { label: 'Saved', dot: 'qt-doc-status-saved' };
  });
  /** What a relative diagram link is read against (#769). A project's document has no address outside its chat. */
  protected readonly keptAt = computed<EmbedDocument | null>(() => {
    const { scope, mountPoint, filePath } = this.document();
    if (scope === 'general') return { scope, mountPoint, filePath };
    return scope === 'document_store' && mountPoint ? { scope, mountPoint, filePath } : null;
  });

  protected readonly rich = viewChild(RichEditor);
  protected readonly textarea = viewChild<ElementRef<HTMLTextAreaElement>>('textarea');
  private readonly scroller = viewChild<ElementRef<HTMLElement>>('scroller');
  private readonly diagram = viewChild(DocumentDiagramEditor);
  private readonly code = viewChild(CodeEditor);

  // The gutter, as the change tracker reports it.
  protected readonly changedLines = signal<ReadonlySet<number>>(NO_LINES);
  protected readonly linePositions = signal<readonly LinePosition[]>([]);
  protected readonly totalHeight = signal(0);
  private baselineTexts: string[] = [];

  private readonly opened = new OpenedMarkdown();
  private openedIn: RichEditor | null = null;
  private scrollTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.followRichEditor();
    this.followFocusRequests();
    this.keepScrollPlace();
  }

  // --- The rich editor ---------------------------------------------------------

  private followRichEditor(): void {
    // Each new editor: what it opened on, and its change tracker.
    effect((onCleanup) => {
      const rich = this.rich();
      const editor = rich?.editor();
      if (!rich || !editor) return;
      untracked(() => {
        this.openedIn = rich;
        this.opened.open(rich, this.bodyAtOpen());
      });
      onCleanup(
        registerDocumentChangeTracker(editor, {
          getBaselineTexts: () => this.baselineTexts,
          onChangedLines: (lines) => this.changedLines.set(lines),
          onLinePositions: (positions, height) => {
            this.linePositions.set(positions);
            this.totalHeight.set(height);
          },
        }),
      );
    });

    // An open or a save: what the editor holds now is what the marks are measured from.
    effect(() => {
      this.baselineBody();
      const editor = this.rich()?.editor();
      if (!editor) return;
      this.baselineTexts = readBlockTexts(editor.getEditorState());
      this.changedLines.set(NO_LINES);
    });
  }

  protected onRichEdit(): void {
    const rich = this.rich();
    if (!rich || rich !== this.openedIn) return;
    this.edit(withFrontmatter(this.atOpen().rawBlock, this.opened.read(rich)));
  }

  protected edit(content: string): void {
    if (content !== this.document().content) this.edited.emit({ content, version: this.contentVersion() });
  }

  /** An edit made in a text area, which holds LF whatever the file has. */
  protected editHeld(held: string): void {
    this.edit(keepLineEndings(this.document().content, held));
  }

  // --- The other views of a Markdown file ----------------------------------------

  protected toggleSource(): void {
    // Leaving the source: its bytes are saved before the rich editor reads them.
    if (this.showSource()) this.blurred.emit();
    this.showRead.set(false);
    this.showSource.update((showing) => !showing);
  }

  // The reading view draws the document as it stands, so a character's doc_*
  // write shows in place. A doc_focus waits for the editor, as it does over the source.
  protected toggleRead(): void {
    if (!this.showRead()) this.blurred.emit();
    this.showSource.set(false);
    this.showRead.update((showing) => !showing);
  }

  // --- The code editor -------------------------------------------------------------

  /** Hand up what is typed and not yet reported. The host calls it before it replaces the text. */
  flushPending(): void {
    this.code()?.flush();
  }

  protected onCodeBlur(): void {
    this.flushPending();
    this.blurred.emit();
  }

  // --- A character's doc_focus --------------------------------------------------------

  private followFocusRequests(): void {
    effect(() => {
      const focusRequest = this.focusRequest();
      const surface = this.surface();
      const editor = this.rich()?.editor() ?? null;
      const code = this.code();
      if (!focusRequest) return;
      untracked(() => {
        if (surface === 'code' && code) {
          // The text match first and `line` only as its fallback (#309), without taking the keyboard.
          const line = focusLineInText(this.document().content, focusRequest);
          if (line) code.revealLine(line, { focus: false });
          this.focusProcessed.emit();
        } else if (surface === 'markdown' && editor) {
          const { rawBlock, body } = this.inEditor();
          runDocumentFocus(editor, {
            focusRequest,
            markdown: body,
            lineOffset: frontmatterLineCount(rawBlock),
            markdownBlockIndexForLine: (markdown, line) =>
              blockIndexForLine(markdown, line, EDITOR_NODES, (into, text) => $importMarkdownWith(into, text, EDITOR_TRANSFORMERS)),
            getScrollContainer: () => this.scroller()?.nativeElement ?? null,
            onFocusResolved: (top) => this.focusResolved.emit(top),
            onFocusProcessed: () => this.focusProcessed.emit(),
          });
        }
      });
    });
  }

  // --- The place in the text ------------------------------------------------------------

  private scrollElement(): HTMLElement | null {
    return this.scroller()?.nativeElement ?? this.diagram()?.scrollElement() ?? this.code()?.scrollElement() ?? null;
  }

  private keepScrollPlace(): void {
    // Back to where the file was, once a load has been drawn.
    effect((onCleanup) => {
      this.contentVersion();
      const { filePath } = this.document();
      const place = untracked(this.scrollPositions).get(filePath) ?? 0;
      if (place <= 0) return;
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          const element = this.scrollElement();
          if (element) element.scrollTop = place;
        });
      });
      onCleanup(() => cancelAnimationFrame(frame));
    });
    // The code editor scrolls inside itself, and a scroll does not bubble.
    const onScroll = (event: Event) => {
      if (event.target === this.code()?.scrollElement()) this.onScroll();
    };
    this.host.addEventListener('scroll', onScroll, true);
    inject(DestroyRef).onDestroy(() => {
      this.host.removeEventListener('scroll', onScroll, true);
      if (this.scrollTimer !== null) clearTimeout(this.scrollTimer);
    });
  }

  protected onScroll(): void {
    if (this.scrollTimer !== null) return;
    this.scrollTimer = setTimeout(() => {
      this.scrollTimer = null;
      const element = this.scrollElement();
      if (element) this.scrollPositions().set(this.document().filePath, element.scrollTop);
    }, 100);
  }

  // --- The header --------------------------------------------------------------------------

  protected submitTitle(typed: string): void {
    // Leaving the field by Enter or Escape takes it off the page, which blurs it.
    if (!this.renaming()) return;
    this.renaming.set(false);
    const title = typed.trim();
    if (title && typed !== this.document().displayTitle) this.renameAsked.emit(title);
  }

  protected async askDelete(): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Delete "${this.document().displayTitle}"? This removes the underlying file and cannot be undone.`,
      confirmLabel: 'Delete document',
      tone: 'danger',
    });
    if (confirmed) this.deleteAsked.emit();
  }

  protected chooseVersion(choice: ConflictChoice): void {
    this.flushPending();
    this.conflictResolved.emit(choice);
  }

  protected close(): void {
    this.flushPending();
    this.closeAsked.emit();
  }

  protected async copyUri(): Promise<void> {
    if (await this.clipboard.copy(this.uri())) this.toasts.success('Document URL copied');
  }

  protected shareText(button: Element): void {
    const { filename, mimeType } = this.shareName();
    const { content, displayTitle } = this.document();
    void this.share.shareBlob({ blob: new Blob([content], { type: mimeType }), filename, mimeType, title: displayTitle }, button);
  }
}
