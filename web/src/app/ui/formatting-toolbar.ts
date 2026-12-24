import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import type { LexicalEditor } from 'lexical';

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode';
import type { CharProfile } from '@/lib/char-insert/types';
import { MARKDOWN_FORMATS, getDelimiterTooltip } from '@/lib/chat/annotations';
import type { TextResult } from '@/lib/chat/text-transforms';
import {
  codeSource,
  delimitSource,
  formatEditor,
  formatSource,
  indentSource,
  markStrandedDividers,
  markdownButtonName,
  registerCodeBlockWatch,
  sourceState,
  toggleEditorCode,
  toolbarDelimiters,
  type MarkdownFormatType,
  type RoleplayTemplateWithDelimiters,
} from '@/lib/editor/formatting-toolbar';
import { APPLY_DELIMITER_COMMAND, INDENT_LIST_ITEM_COMMAND, OUTDENT_LIST_ITEM_COMMAND } from '@/lib/editor/lexical/plugins/formatting-commands';
import type { NarrationDelimiters, TemplateDelimiter } from '@/lib/schemas/template.types';

import { injectRoleplayTemplates } from '../data/profiles';
import { CharPickerPanel } from '../editor/char-insert/char-picker-panel';
import { CharRecents } from './char-recents';
import { Icon } from './icon';
import { Tooltip } from './tooltip';

/**
 * One toolbar button and the character picker it opens. The host is the
 * picker's anchor, so each picker hangs from its own button. Both share
 * `qt-formatting-button-emoji`, which only sizes a glyph label.
 */
@Component({
  selector: 'qt-char-picker-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharPickerPanel, Tooltip],
  host: { class: 'qt-formatting-toolbar-anchor' },
  template: `
    <qt-tooltip [content]="tip()">
      <button
        #button
        type="button"
        class="qt-formatting-button qt-formatting-button-emoji"
        [class.qt-formatting-button-active]="open()"
        [disabled]="disabled()"
        [attr.aria-label]="name()"
        aria-haspopup="dialog"
        [attr.aria-expanded]="open()"
        (mousedown)="$event.preventDefault()"
        (click)="open.set(!open())"
      >{{ glyph() }}</button>
    </qt-tooltip>
    @if (open()) {
      <qt-char-picker-panel [profile]="profile()" [editor]="editor()" [toggle]="button" (picked)="picked.emit($event)" (closed)="open.set(false)" />
    }
  `,
})
export class CharPickerButton {
  /** Which set the picker shows: emoji or Unicode. */
  readonly profile = input.required<CharProfile>();
  /** The button's label, e.g. `☺` or `Ω`. */
  readonly glyph = input.required<string>();
  readonly tip = input.required<string>();
  readonly name = input.required<string>();
  /** The editor the pick is inserted into; null where the owner inserts on `picked`. */
  readonly editor = input.required<LexicalEditor | null>();
  readonly disabled = input(false);

  /** A character was picked; carries it. */
  readonly picked = output<string>();

  protected readonly open = signal(false);
}

/**
 * The formatting toolbar over a Markdown editor. Markdown buttons, list
 * indentation, the code button, the roleplay template's delimiters, the emoji
 * and symbol pickers, and, where the host offers them, the source and reading
 * views.
 *
 * It works on whichever surface the host shows. Over the rich editor each
 * button updates `editor`; in the source view it edits the `sourceTextarea`'s
 * text and hands the whole of it up through `sourceChanged`. What a button does
 * is `lib/editor/formatting-toolbar.ts`.
 *
 * The host puts it in its own bar (`qt-doc-toolbar`, the composer's).
 *
 * @example
 * <div class="qt-doc-toolbar">
 *   <qt-formatting-toolbar
 *     [editor]="rich()?.editor() ?? null"
 *     [showSource]="showSource()"
 *     [sourceTextarea]="source()?.nativeElement ?? null"
 *     sourceToggle
 *     (sourceChanged)="text.set($event)"
 *     (sourceToggled)="toggleSource()"
 *   />
 * </div>
 */
@Component({
  selector: 'qt-formatting-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharPickerButton, Icon, Tooltip],
  host: { class: 'qt-formatting-toolbar' },
  template: `
    <div class="qt-formatting-toolbar-section">
      @for (format of formats(); track format.type) {
        <qt-tooltip [content]="format.tooltip">
          <button
            type="button"
            [class]="'qt-formatting-button qt-formatting-button-' + format.type"
            [disabled]="editingDisabled()"
            [attr.aria-label]="format.name"
            (mousedown)="$event.preventDefault()"
            (click)="formatText(format.type)"
          >{{ format.label }}</button>
        </qt-tooltip>
      }
      <qt-tooltip content="Outdent list item (Shift+Tab)">
        <button
          type="button"
          class="qt-formatting-button qt-formatting-button-outdent"
          [disabled]="editingDisabled()"
          aria-label="Outdent list item"
          (mousedown)="$event.preventDefault()"
          (click)="indent('outdent')"
        >⇤</button>
      </qt-tooltip>
      <qt-tooltip content="Indent list item (Tab)">
        <button
          type="button"
          class="qt-formatting-button qt-formatting-button-indent"
          [disabled]="editingDisabled()"
          aria-label="Indent list item"
          (mousedown)="$event.preventDefault()"
          (click)="indent('indent')"
        >⇥</button>
      </qt-tooltip>
      <qt-tooltip [content]="inCodeBlock() ? 'End code block' : 'Insert code block'">
        <button
          type="button"
          class="qt-formatting-button qt-formatting-button-code-block"
          [class.qt-formatting-button-active]="inCodeBlock()"
          [disabled]="editingDisabled()"
          aria-label="Code block"
          [attr.aria-pressed]="inCodeBlock()"
          (mousedown)="$event.preventDefault()"
          (click)="toggleCode()"
        >{{ inCodeBlock() ? '/CODE' : 'CODE' }}</button>
      </qt-tooltip>
    </div>

    @if (delimiters().length > 0) {
      <div class="qt-formatting-toolbar-divider"></div>
      <div class="qt-formatting-toolbar-section">
        @for (delimiter of delimiters(); track $index) {
          <qt-tooltip [content]="delimiterTooltip(delimiter)">
            <button
              type="button"
              class="qt-rp-annotation-button"
              [disabled]="editingDisabled()"
              (mousedown)="$event.preventDefault()"
              (click)="delimit(delimiter)"
            >{{ delimiter.buttonName }}</button>
          </qt-tooltip>
        }
      </div>
    }

    <!-- Neither picker is gated by its composer setting: those flags govern the typed triggers, which can surprise. A pressed button cannot. -->
    <div class="qt-formatting-toolbar-divider"></div>
    <qt-char-picker-button
      [profile]="emoji"
      glyph="☺"
      tip="Insert emoji (or type \`:\` and a name)"
      name="Insert emoji"
      [editor]="showSource() ? null : editor()"
      [disabled]="editingDisabled()"
      (picked)="insertInSource($event, emoji)"
    />
    <qt-char-picker-button
      [profile]="unicode"
      glyph="Ω"
      tip="Insert a symbol (or type \`\\\` and a name)"
      name="Insert a symbol"
      [editor]="showSource() ? null : editor()"
      [disabled]="editingDisabled()"
      (picked)="insertInSource($event, unicode)"
    />

    @if (sourceToggle()) {
      <div class="qt-formatting-toolbar-section">
        <qt-tooltip [content]="sourceLabel()">
          <button
            type="button"
            class="qt-formatting-button qt-formatting-button-source"
            [class.qt-formatting-button-active]="showSource()"
            [disabled]="disabled()"
            [attr.aria-label]="sourceLabel()"
            [attr.aria-pressed]="showSource()"
            (mousedown)="$event.preventDefault()"
            (click)="sourceToggled.emit()"
          ><qt-icon [name]="showSource() ? 'pencil' : 'code'" class="w-4 h-4" /></button>
        </qt-tooltip>
        @if (readToggle()) {
          <qt-tooltip [content]="showRead() ? 'Leave the reading view' : 'Read the document as it will look'">
            <button
              type="button"
              class="qt-formatting-button qt-formatting-button-read"
              [class.qt-formatting-button-active]="showRead()"
              [disabled]="disabled()"
              aria-label="Read"
              [attr.aria-pressed]="showRead()"
              (mousedown)="$event.preventDefault()"
              (click)="readToggled.emit()"
            ><qt-icon name="eye" class="w-4 h-4" /></button>
          </qt-tooltip>
        }
      </div>
    }
  `,
})
export class FormattingToolbar {
  /** The rich editor (`qt-rich-editor`'s `editor()`); null while it is not on screen. */
  readonly editor = input.required<LexicalEditor | null>();
  readonly disabled = input(false);
  /** The chat's roleplay template: its delimiters become buttons. */
  readonly roleplayTemplateId = input<string | null | undefined>(null);
  /** Narration delimiters from the active roleplay template. */
  readonly narrationDelimiters = input<NarrationDelimiters | null | undefined>(null);
  /** Whether the source view is showing, and its text area. */
  readonly showSource = input(false);
  readonly sourceTextarea = input<HTMLTextAreaElement | null>(null);
  /** Whether the host offers the source view. */
  readonly sourceToggle = input(false, { transform: booleanAttribute });
  /** Whether the reading view is showing: everything that edits is then disabled. */
  readonly showRead = input(false);
  /** Whether the host offers the reading view (Document Mode). It stands beside the source button, so it needs that one too. */
  readonly readToggle = input(false, { transform: booleanAttribute });

  /** The source view's whole text, after a button changed it. */
  readonly sourceChanged = output<string>();
  readonly sourceToggled = output<void>();
  readonly readToggled = output<void>();

  protected readonly emoji = EMOJI_PROFILE;
  protected readonly unicode = UNICODE_PROFILE;
  protected readonly delimiterTooltip = getDelimiterTooltip;
  protected readonly inCodeBlock = signal(false);
  // The view toggles stay live in the reading view; everything that edits does not.
  protected readonly editingDisabled = computed(() => this.disabled() || this.showRead());
  protected readonly sourceLabel = computed(() => (this.showSource() ? 'Switch to rich text editor' : 'Edit markdown source'));

  // The chat's template, from the shared list, so every toolbar shares one read.
  private readonly templates = injectRoleplayTemplates<RoleplayTemplateWithDelimiters>(() => ({ enabled: !!this.roleplayTemplateId() }));
  private readonly template = computed(() => {
    const id = this.roleplayTemplateId();
    return id ? (this.templates.data()?.find((template) => template.id === id) ?? null) : null;
  });

  /** The Markdown buttons. A template in which `**` means nothing has no Bold. */
  protected readonly formats = computed(() =>
    MARKDOWN_FORMATS.filter((format) => !(format.type === 'bold' && this.template()?.markdownAsterisks === false)).map((format) => ({
      ...format,
      name: markdownButtonName(format),
    })),
  );
  protected readonly delimiters = computed(() =>
    this.roleplayTemplateId() && this.templates.isLoading() ? [] : toolbarDelimiters(this.narrationDelimiters(), this.template()?.delimiters),
  );

  private readonly recents = inject(CharRecents);

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

    effect((onCleanup) => {
      const editor = this.editor();
      if (editor) onCleanup(registerCodeBlockWatch(editor, (inside) => this.inCodeBlock.set(inside)));
    });

    // Marked again when the set of buttons changes (with the template), and
    // when the toolbar's width does (a narrow editor, a resized dialog).
    afterRenderEffect(() => {
      this.formats();
      this.delimiters();
      this.sourceToggle();
      this.readToggle();
      this.inCodeBlock();
      markStrandedDividers(element);
    });
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => markStrandedDividers(element));
      observer.observe(element);
      inject(DestroyRef).onDestroy(() => observer.disconnect());
    }
  }

  protected formatText(type: MarkdownFormatType): void {
    if (this.editSource((textarea) => formatSource(sourceState(textarea), type))) return;
    this.editRich((editor) => formatEditor(editor, type));
  }

  protected toggleCode(): void {
    if (this.editSource((textarea) => codeSource(sourceState(textarea)))) return;
    this.editRich(toggleEditorCode);
  }

  /** Only list items move: Markdown cannot say an indented paragraph, so indenting one would be lost at the next save. */
  protected indent(direction: 'indent' | 'outdent'): void {
    if (this.editSource((textarea) => indentSource(sourceState(textarea), direction))) return;
    this.editRich((editor) => editor.dispatchCommand(direction === 'indent' ? INDENT_LIST_ITEM_COMMAND : OUTDENT_LIST_ITEM_COMMAND, undefined));
  }

  protected delimit(delimiter: TemplateDelimiter): void {
    if (this.editSource((textarea) => delimitSource(sourceState(textarea), delimiter))) return;
    this.editRich((editor) => editor.dispatchCommand(APPLY_DELIMITER_COMMAND, delimiter));
  }

  /** A pick over the source view goes in at its caret, over what is selected. Over the rich editor the panel has put it in already. */
  protected insertInSource(char: string, profile: CharProfile): void {
    const inserted = this.editSource((textarea) => {
      const { value, start, end } = sourceState(textarea);
      return { value: value.slice(0, start) + char + value.slice(end), cursor: start + char.length };
    });
    if (inserted) this.recents.record(profile, char);
  }

  /** Run a button on the source view's text. False when the source view is not showing. */
  private editSource(edit: (textarea: HTMLTextAreaElement) => TextResult | null): boolean {
    const textarea = this.showSource() ? this.sourceTextarea() : null;
    if (!textarea) return false;
    const result = edit(textarea);
    if (!result) return true;
    textarea.value = result.value;
    this.sourceChanged.emit(result.value);
    // The caret, once the host has drawn the new text.
    requestAnimationFrame(() => {
      textarea.selectionStart = textarea.selectionEnd = result.cursor;
      textarea.focus();
    });
    return true;
  }

  private editRich(edit: (editor: LexicalEditor) => void): void {
    const editor = this.editor();
    if (!editor) return;
    edit(editor);
    editor.focus();
  }
}
