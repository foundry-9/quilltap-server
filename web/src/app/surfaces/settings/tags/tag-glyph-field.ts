import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { draftOf } from '../../../data/draft';
import { GlyphEditor, type GlyphEditorChange } from '../../../ui/glyph-editor';

/** A finished edit to a tag's glyph: only the field that changed. */
export interface TagGlyphPatch {
  emoji?: string | null;
  svg?: string | null;
}

/**
 * A tag's glyph: its emoji (saved when the field commits, on blur or Enter)
 * and its SVG (a local draft, saved when the box loses focus, a file is
 * chosen, or Clear), never per keystroke, and never disabled while a save is
 * pending, which used to drop focus and the next character (#251). The port of
 * `TagGlyphField` (`components/settings/tags-tab.tsx`).
 */
@Component({
  selector: 'qt-tag-glyph-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlyphEditor],
  // A block, not `contents`: its parent spaces its children with margins, which a `contents` box cannot take.
  host: { class: 'block' },
  template: `
    <qt-glyph-editor
      [emoji]="emoji()"
      [svg]="draft.value()"
      [svgError]="svgError()"
      previewSize="sm"
      (changed)="edit($event)"
    />
  `,
})
export class TagGlyphField {
  readonly emoji = input.required<string>();
  readonly svg = input.required<string>();
  readonly svgError = input<string | null>(null);

  readonly committed = output<TagGlyphPatch>();

  protected readonly draft = draftOf(() => this.svg());

  protected edit({ patch, final }: GlyphEditorChange): void {
    if (patch.emoji !== undefined && patch.emoji !== this.emoji()) this.committed.emit({ emoji: patch.emoji || null });
    if (patch.svg === undefined) return;
    this.draft.set(patch.svg);
    if (final && patch.svg.trim() !== this.svg()) this.committed.emit({ svg: patch.svg.trim() || null });
  }
}
