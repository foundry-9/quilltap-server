import { ChangeDetectionStrategy, Component, EnvironmentInjector, inject, signal, viewChild } from '@angular/core'

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji'
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode'
import type { CharProfile } from '@/lib/char-insert/types'
import type { DocReferenceCandidate } from '@/lib/doc-references/search'

import { CharPickerPanel } from '../char-insert/char-picker-panel'
import { CodeEditor } from '../code/code-editor'
import {
  indentListItem,
  insertBulletList,
  insertNumberedList,
  outdentListItem,
  setBlockquote,
  setHeading,
  toggleCodeBlock,
  toggleFormat,
} from '../commands'
import type { DocReferenceSource } from '../doc-ref/doc-ref-typeahead-plugin'
import { MarkdownView } from '../markdown/markdown-view'
import { hostPlugins } from '../plugin-sets'
import { RichEditor, type EditorEnterMode, type EditorSubmit } from '../rich-editor'
import { TouchReturnSetting } from '../touch-return'

/** A made-up document, with one of everything the editor draws. */
const SAMPLE = `## The Brass Orchard

A _clockwork_ orchard, **wound** each morning by {{char}} and visited by {{user}}.

* pears that tick
* plums that chime
    * and one that does neither

> "Mind the springs," said the gardener.

1. Wind the key
2. Count to ten

| Tree | Fruit |
| --- | --- |
| Pear | 12 |

\`\`\`json
{ "trees": 3 }
\`\`\`

See #[almanac.md](qtap://orchard/almanac.md) and [the map](https://example.test/map).`

/** Made-up files for the `#` typeahead; the real ones are the composer's to fetch. */
const FILES: readonly DocReferenceCandidate[] = ['almanac.md', 'ledger/plums.md', 'ledger/pears.md', 'gate-notes.md'].map(
  (relativePath, index) => ({
    mountPointId: 'gallery-store',
    mountPointName: 'orchard',
    fileId: `gallery-file-${index}`,
    linkId: `gallery-link-${index}`,
    fileName: relativePath.split('/').pop() ?? relativePath,
    relativePath,
    uri: `qtap://orchard/${relativePath}`,
  }),
)

const CSS_SAMPLE = `.orchard {\n  color: var(--color-foreground);\n  padding: 1rem;\n}\n`

/**
 * The editor's part of the development gallery: the rich editor with its
 * typeaheads and typing aids, the Markdown it would save, that Markdown
 * drawn by the Markdown view, the Ω picker, and the code editor. Development
 * only; cutover deletes it with the gallery.
 *
 * The `@` and `/` menus need a chat's cast and tools, so they are not mounted
 * here; their specs cover them. The sample has no check list: its markup is
 * Lexical's (`li role="checkbox"`), which the gallery's axe pass rejects, as it
 * does the unlabelled boxes the renderer draws for one. Type `- [ ] ` to see it.
 */
@Component({
  selector: 'qt-editor-gallery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RichEditor, CodeEditor, MarkdownView, CharPickerPanel],
  host: { class: 'contents' },
  template: `
    <div class="space-y-3" data-testid="editor-gallery">
      <p class="qt-text-secondary">
        <code>qt-rich-editor</code>. Type <code>:sm</code> for an emoji, <code>\\to</code> for a symbol,
        <code>#al</code> for a document reference, <code>--</code> for a dash. The Markdown below is what a save would write.
      </p>
      <div class="flex flex-wrap items-center gap-2" role="toolbar" aria-label="Formatting">
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('bold')">Bold</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('italic')">Italic</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('h2')">Heading</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('ul')">Bullet list</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('ol')">Numbered list</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('quote')">Quote</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('code')">Code</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('outdent')">Outdent</button>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (mousedown)="$event.preventDefault()" (click)="run('indent')">Indent</button>
        <span class="relative">
          <button
            #omega
            type="button"
            class="qt-button qt-button-secondary qt-button-sm"
            aria-label="Insert symbol"
            [attr.aria-expanded]="picker() !== null"
            (mousedown)="$event.preventDefault()"
            (click)="picker.set(picker() ? null : unicode)"
          >
            Ω
          </button>
          @if (picker(); as profile) {
            <qt-char-picker-panel [profile]="profile" [view]="editor().view()" [toggle]="omega" (closed)="picker.set(null)" />
          }
        </span>
        <label class="qt-text-small flex items-center gap-1">
          Enter
          <select class="qt-select" [value]="enterMode()" (change)="enterMode.set($any($event.target).value)">
            <option value="document">is the editor's (a document)</option>
            <option value="chat">sends (chat)</option>
            <option value="composition">starts a paragraph (composition)</option>
          </select>
        </label>
      </div>
      <div class="relative">
        <qt-rich-editor
          #rich
          ariaLabel="Gallery editor"
          lineHeight="1.6"
          minHeight="12rem"
          placeholder="Write something"
          [value]="sample"
          [enterMode]="enterMode()"
          [touchReturn]="touchReturn.touchReturn()"
          [plugins]="plugins"
          (changed)="refresh()"
          (submitted)="sent($event)"
        />
      </div>
      <p class="qt-text-small qt-text-secondary" role="status" data-testid="editor-gallery-last">{{ last() }}</p>
      <h3 class="qt-heading-3">The Markdown it saves</h3>
      <pre class="qt-code-block" data-testid="editor-gallery-markdown" tabindex="0" aria-label="Saved Markdown">{{ markdown() }}</pre>
      <h3 class="qt-heading-3">That Markdown, drawn (<code>qt-markdown-view</code>)</h3>
      <qt-markdown-view class="qt-chat-message-content qt-prose prose prose-sm qt-prose-auto message-content" [content]="markdown()" />
      <h3 class="qt-heading-3">The code editor (<code>qt-code-editor</code>)</h3>
      <qt-code-editor [value]="css" language="css" ariaLabel="Gallery stylesheet" (changed)="last.set('code editor: ' + $event.length + ' characters')" />
    </div>
  `,
})
export class EditorGallery {
  protected readonly editor = viewChild.required<RichEditor>('rich')
  protected readonly touchReturn = inject(TouchReturnSetting)
  protected readonly sample = SAMPLE
  protected readonly css = CSS_SAMPLE
  protected readonly unicode: CharProfile = UNICODE_PROFILE
  protected readonly emoji: CharProfile = EMOJI_PROFILE
  protected readonly enterMode = signal<EditorEnterMode>('document')
  protected readonly picker = signal<CharProfile | null>(null)
  protected readonly markdown = signal(SAMPLE)
  protected readonly last = signal('Nothing yet.')

  private readonly found = signal<readonly DocReferenceCandidate[] | undefined>(undefined)
  private readonly docReferences: DocReferenceSource = {
    search: (term) => {
      const needle = term.toLowerCase()
      this.found.set(term === '' ? undefined : FILES.filter((file) => file.relativePath.toLowerCase().includes(needle)))
    },
    results: () => this.found(),
    isPending: () => false,
    isFetching: () => false,
    isError: () => false,
  }

  protected readonly plugins = hostPlugins({
    injector: inject(EnvironmentInjector),
    emoji: () => true,
    unicode: () => true,
    docReferences: () => this.docReferences,
    smartTypography: () => ({ dashes: true, ellipsis: true }),
    templateTokens: () => ({ characterName: 'Ottoline', userName: 'Bartholomew' }),
  })

  private timer: ReturnType<typeof setTimeout> | null = null

  /** The Markdown is read a moment after typing stops, as a host would. */
  protected refresh(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => this.markdown.set(this.editor().getMarkdown()), 300)
  }

  protected sent(submit: EditorSubmit): void {
    this.last.set(submit.establishedFact ? 'sent as established fact' : 'sent')
  }

  protected run(action: string): void {
    const editor = this.editor()
    switch (action) {
      case 'bold':
        editor.runCommand(toggleFormat('bold'))
        break
      case 'italic':
        editor.runCommand(toggleFormat('italic'))
        break
      case 'h2':
        editor.runCommand(setHeading('h2'))
        break
      case 'ul':
        editor.runCommand(insertBulletList)
        break
      case 'ol':
        editor.runCommand(insertNumberedList)
        break
      case 'quote':
        editor.runCommand(setBlockquote)
        break
      case 'code':
        editor.runCommand(toggleCodeBlock)
        break
      case 'outdent':
        editor.runCommand(outdentListItem)
        break
      case 'indent':
        editor.runCommand(indentListItem)
        break
    }
  }
}
