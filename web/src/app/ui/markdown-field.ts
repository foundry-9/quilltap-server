import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  EnvironmentInjector,
  booleanAttribute,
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

import { injectCharAids } from '../data/editor-aids';
import { hostPlugins, type TemplateTokenNames } from '../editor/plugin-sets';
import { RichEditor } from '../editor/rich-editor';
import { FormattingToolbar } from './formatting-toolbar';
import { OpenedMarkdown } from './opened-markdown';

/**
 * The Markdown field of a form: the port of `MarkdownLexicalEditor`
 * (`components/markdown-editor/MarkdownLexicalEditor.tsx`). A framed rich
 * editor under its formatting toolbar, with the source view ("Edit markdown
 * source") and the `:` emoji and `\` symbol typeaheads. The value is Markdown
 * in and Markdown out.
 *
 * The editor owns the live text, and `changed` answers each edit with the
 * whole document, so a form binds `[value]="draft()"` and writes back what it
 * is given. The field's own text coming round again does not move the caret;
 * any other value (a load, another file) replaces the document. React needs a
 * `remountKey` for that; this does not.
 *
 * Opening a value never changes it: until something is typed nothing is
 * emitted, and text put back as it was is given back as it was
 * ({@link OpenedMarkdown}).
 *
 * @example
 * <qt-markdown-field ariaLabel="Dressing instructions" minHeight="8rem" [value]="draft()" (changed)="draft.set($event)" />
 */
@Component({
  selector: 'qt-markdown-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormattingToolbar, RichEditor],
  host: {
    class:
      'block rounded-lg border qt-border-default qt-bg-card qt-shadow-sm overflow-clip focus-within:outline-none focus-within:ring-2 focus-within:ring-ring',
    role: 'group',
    '[attr.aria-label]': 'ariaLabel() || null',
  },
  template: `
    <div class="qt-doc-toolbar qt-doc-toolbar-sticky">
      <qt-formatting-toolbar
        [editor]="rich()?.editor() ?? null"
        [roleplayTemplateId]="roleplayTemplateId()"
        [disabled]="disabled()"
        [showSource]="showSource()"
        [sourceTextarea]="source()?.nativeElement ?? null"
        [sourceToggle]="sourceToggle()"
        (sourceChanged)="report($event)"
        (sourceToggled)="showSource.set(!showSource())"
      />
    </div>
    @if (showSource()) {
      <textarea
        #source
        class="w-full px-3 py-2 font-mono text-sm qt-text-primary border-0 outline-none resize-y"
        style="line-height: 1.6; background-color: var(--color-background)"
        [style.min-height]="minHeight()"
        [value]="text()"
        [disabled]="disabled()"
        [attr.placeholder]="placeholder() || null"
        spellcheck="false"
        [attr.aria-label]="ariaLabel() ? ariaLabel() + ' (markdown source)' : 'Markdown source'"
        (input)="report(source.value)"
      ></textarea>
    } @else {
      <div class="qt-doc-editor-with-gutter">
        <div class="flex-1">
          <div class="relative">
            <qt-rich-editor
              lineHeight="1.6"
              [value]="opening()"
              [disabled]="disabled()"
              [ariaLabel]="ariaLabel() || 'Markdown editor'"
              [minHeight]="minHeight()"
              [placeholder]="placeholder()"
              placeholderClass="pointer-events-none absolute inset-0 select-none overflow-hidden qt-text-secondary opacity-70 px-6 py-4 leading-[1.6]"
              [plugins]="plugins"
              (changed)="onEdit()"
            />
          </div>
        </div>
      </div>
    }
  `,
})
export class MarkdownField {
  readonly value = input.required<string>();
  readonly disabled = input(false);
  /** Names the field and its text area. */
  readonly ariaLabel = input<string>();
  /** Minimum height of the text area; any CSS height. */
  readonly minHeight = input('12rem');
  /** Shown, greyed, while the field is empty. */
  readonly placeholder = input<string>('');
  /** A roleplay template, whose delimiters become toolbar buttons. */
  readonly roleplayTemplateId = input<string | null | undefined>(null);
  /** Whether the toolbar offers the source view. */
  readonly sourceToggle = input(true, { transform: booleanAttribute });
  /** Tint `{{char}}` and `{{user}}`, and the names that could become them. */
  readonly templateHighlight = input<TemplateTokenNames | null | undefined>(null);

  /** The document as Markdown, after each edit. */
  readonly changed = output<string>();

  protected readonly showSource = signal(false);
  protected readonly rich = viewChild(RichEditor);
  protected readonly source = viewChild<ElementRef<HTMLTextAreaElement>>('source');
  /** The text the field holds: the value, then what is typed over it, then the next value from outside. */
  protected readonly text = linkedSignal(() => this.value());
  /** What the rich editor opens on: the text as it stood when that editor was made. */
  protected readonly opening = computed(() => {
    this.showSource();
    return untracked(this.text);
  });

  protected readonly plugins = hostPlugins({
    injector: inject(EnvironmentInjector),
    ...injectCharAids(),
    templateTokens: () => this.templateHighlight() ?? null,
  });

  private readonly opened = new OpenedMarkdown();
  /** The editor `opened` was last told of, and the text that editor holds. */
  private openedIn: RichEditor | null = null;
  private inEditor = '';

  constructor() {
    effect(() => {
      const rich = this.rich();
      const text = this.text();
      if (!rich?.editor()) return;
      untracked(() => {
        if (rich !== this.openedIn) {
          // A new editor (the first, or on leaving the source view): it opened on `opening`.
          this.openedIn = rich;
          this.inEditor = this.opening();
          this.opened.open(rich, this.inEditor);
        }
        if (text === this.inEditor) return;
        this.inEditor = text;
        rich.setMarkdown(text);
        this.opened.open(rich, text);
      });
    });
  }

  protected onEdit(): void {
    const rich = this.rich();
    if (!rich) return;
    this.inEditor = this.opened.read(rich);
    // An update that left the words as they were (a table settling, a mark on nothing) is not an edit.
    if (this.inEditor !== this.text()) this.report(this.inEditor);
  }

  protected report(markdown: string): void {
    this.text.set(markdown);
    this.changed.emit(markdown);
  }
}
