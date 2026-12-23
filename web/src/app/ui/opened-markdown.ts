import type { RichEditor } from '../editor/rich-editor';

/**
 * The Markdown a rich editor was opened on, for the host that saves it.
 *
 * The editor writes Markdown in one form, so a file that was written in
 * another (`*` bullets, a `+` list, a differently padded table) reads back
 * changed though nobody touched it. This remembers what the editor made of
 * the text it was given, and while the editor still says exactly that, the
 * document is the text as it was: a file that is only looked at, or edited and
 * put back, keeps every byte. React's saver "absorbs" the first re-reading for
 * the same purpose (`absorbsFirstChange`, `lib/ui/document-mode/document-saver.ts`),
 * which this replaces.
 */
export class OpenedMarkdown {
  private source = '';
  private asRead: string | null = null;

  /** The editor now holds `source` and nothing has been typed in it since. */
  open(editor: RichEditor, source: string): void {
    // A load may still be waiting for the end of the task.
    editor.editor()?.update(() => {}, { discrete: true });
    this.source = source;
    this.asRead = editor.getMarkdown();
  }

  /** The document's text now. */
  read(editor: RichEditor): string {
    const markdown = editor.getMarkdown();
    return markdown === this.asRead ? this.source : markdown;
  }
}
