import { ChangeDetectionStrategy, Component, Directive, computed, input, output, signal } from '@angular/core';

import { glyphDrawMode } from '@/lib/ui/glyph-draw-mode';
import { KB, looksLikeSvg, readAsText, type GlyphEditorValue } from '@/lib/glyph/editor';
import { glyphSvgBytes } from '@/lib/glyph/svg';
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types';

import { EmojiField } from './emoji-field';
import { Glyph, type GlyphSize } from './glyph';

export { glyphSvgRefusal } from '@/lib/glyph/editor';
export type { GlyphEditorValue } from '@/lib/glyph/editor';

/** What a glyph editor reports: the fields that changed, and whether the edit is a finished one. */
export interface GlyphEditorChange {
  patch: Partial<GlyphEditorValue>;
  /** True for a finished edit (see {@link GlyphEditor}). */
  final: boolean;
}

/** Marks a header action beside the Emoji label (the Inventory's Inherit toggle): `<button qtGlyphEmojiHeader>`. */
@Directive({ selector: '[qtGlyphEmojiHeader]' })
export class GlyphEmojiHeader {}

/** Marks a header action beside the SVG label: `<button qtGlyphSvgHeader>`. */
@Directive({ selector: '[qtGlyphSvgHeader]' })
export class GlyphSvgHeader {}

let nextGlyphEditorId = 0;

/**
 * The one control for editing a thing's glyph, on every surface that has one
 * (tags, groups, projects, Atlas entries, Inventory objects): the port of
 * `GlyphEditor` (`components/ui/glyph-editor.tsx`).
 *
 * - **Emoji**: a `qt-emoji-field`, so `:shortcode:` entry works here as in
 *   the composer.
 * - **SVG**: a monospace box to paste into, and a **Choose file…** button
 *   that reads a `.svg` in the browser into the box. Nothing is uploaded and
 *   no file record is made; a file over the cap is refused unread.
 * - **Preview**: drawn by `qt-glyph` at the surface's size, with a line
 *   saying whether the SVG follows the text colour or keeps its own.
 * - **Size meter**, **Clear**, and a hint that the emoji is still what a
 *   text-only place uses.
 *
 * Controlled: the surface holds both values. The emoji reaches `changed` when
 * the field commits (blur, or Enter); the SVG on every edit, with `final` set
 * when the edit is a finished one (the box loses focus, a file is chosen, or
 * Clear). A surface that saves each field as it goes waits for that; a form
 * with a Save button ignores it. The server sanitises on save; the surface
 * passes the cleaned markup back in as `svg`, and a refused one's message as
 * `svgError` (`glyphSvgRefusal` reads it off the error).
 *
 * @example
 * <qt-glyph-editor [emoji]="draft().emoji" [svg]="draft().svg" [svgError]="refusal()" (changed)="apply($event)" />
 */
@Component({
  selector: 'qt-glyph-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmojiField, Glyph],
  host: { class: 'contents' },
  template: `
    <div class="space-y-3" data-testid="glyph-editor">
      <div class="space-y-1">
        <div class="flex items-center justify-between gap-2">
          <label class="text-sm qt-text" [attr.for]="emojiId">Emoji</label>
          <ng-content select="[qtGlyphEmojiHeader]" />
        </div>
        <!-- The field's host has no box, so space-y-1 cannot reach what it draws: the same margin, put on its elements. -->
        <qt-emoji-field
          class="*:mb-1"
          [inputId]="emojiId"
          [value]="emoji()"
          [placeholder]="emojiPlaceholder()"
          [disabled]="disabled()"
          [inputClass]="emojiDimmed() ? 'qt-input qt-input-sm w-full opacity-60' : 'qt-input qt-input-sm w-full'"
          (committed)="changed.emit({ patch: { emoji: $event ?? '' }, final: true })"
        />
        <p class="qt-text-xs qt-text-secondary">
          Type <code>:</code> and a name — <code>:lantern</code> — to summon one from the catalogue.
        </p>
      </div>

      <div class="space-y-1">
        <div class="flex items-center justify-between gap-2">
          <label class="text-sm qt-text" [attr.for]="svgId">SVG</label>
          <ng-content select="[qtGlyphSvgHeader]" />
        </div>
        <textarea
          [id]="svgId"
          rows="4"
          class="qt-textarea w-full font-mono text-xs"
          [class.opacity-60]="svgDimmed()"
          [value]="svg()"
          placeholder="<svg viewBox='0 0 24 24'>…</svg>"
          [disabled]="disabled()"
          [attr.aria-invalid]="error() ? 'true' : null"
          [attr.aria-describedby]="error() ? svgErrorId : null"
          (input)="editSvg($event)"
          (blur)="finishSvg($event)"
        ></textarea>
        @if (error(); as message) {
          <p [id]="svgErrorId" class="qt-text-xs qt-text-destructive" role="alert">{{ message }}</p>
        }
        @if (previewSvg()) {
          <p class="qt-text-xs qt-text-secondary" data-testid="glyph-editor-mode">
            @if (mode() === 'mask') {
              Drawn in the text colour, like a well-mannered line of ink.
            } @else {
              Drawn in its own colours.
            }
          </p>
        }
        <div class="flex flex-wrap items-center gap-2">
          <span
            class="inline-flex items-center justify-center w-12 h-12 rounded border qt-border-default qt-bg-muted qt-text"
            data-testid="glyph-editor-preview"
          >
            <qt-glyph [svg]="previewSvg()" [emoji]="emoji()" [size]="previewSize()" />
          </span>
          <span
            class="qt-text-xs"
            [class]="over() ? 'qt-text-destructive' : 'qt-text-secondary'"
            data-testid="glyph-editor-meter"
          >
            {{ meter() }} / {{ maxKb }} KB
          </span>
          <!-- Hidden from everyone and worked by the button beside it. It
               borrows the button's words as its name, which React's has not:
               the accessible-names gate takes no unnamed input. -->
          <input
            #file
            type="file"
            aria-label="Choose file…"
            accept=".svg,image/svg+xml"
            class="hidden"
            (change)="chooseFile($event)"
            data-testid="glyph-editor-file"
            tabindex="-1"
            aria-hidden="true"
          />
          <button type="button" class="qt-button-secondary qt-button-sm" (click)="file.click()" [disabled]="disabled()">
            Choose file…
          </button>
          <button
            type="button"
            class="qt-button-secondary qt-button-sm"
            (click)="clear()"
            [disabled]="disabled() || svg().length === 0"
          >
            Clear
          </button>
        </div>
        <p class="qt-text-xs qt-text-secondary">
          The SVG is shown wherever a picture can be drawn; the emoji stands in wherever only a line of text will do.
          Up to {{ maxKb }} KB; scripts, styles and outside links are struck off on saving.
        </p>
      </div>
    </div>
  `,
})
export class GlyphEditor {
  readonly emoji = input.required<string>();
  readonly svg = input.required<string>();
  readonly disabled = input(false);
  /** Draw a field faded: it shows a value inherited from elsewhere. */
  readonly emojiDimmed = input(false);
  readonly svgDimmed = input(false);
  /** The server's refusal of the SVG, shown under the box. */
  readonly svgError = input<string | null>();
  /** The size the surface draws the glyph at, for the preview. */
  readonly previewSize = input<Exclude<GlyphSize, 'inherit'>>('md');
  readonly emojiPlaceholder = input<string>();

  /** A field changed. `final` is true for a finished edit (see the class note). */
  readonly changed = output<GlyphEditorChange>();

  private readonly uid = `qt-glyph-editor-${++nextGlyphEditorId}`;
  protected readonly emojiId = `${this.uid}-emoji`;
  protected readonly svgId = `${this.uid}-svg`;
  protected readonly svgErrorId = `${this.uid}-svg-error`;
  protected readonly maxKb = GLYPH_SVG_MAX_BYTES / 1024;

  private readonly fileError = signal<string | null>(null);

  private readonly bytes = computed(() => glyphSvgBytes(this.svg()));
  protected readonly over = computed(() => this.bytes() > GLYPH_SVG_MAX_BYTES);
  protected readonly meter = computed(() => KB(this.bytes()));
  protected readonly previewSvg = computed(() => (looksLikeSvg(this.svg()) && !this.over() ? this.svg() : null));
  protected readonly mode = computed(() => glyphDrawMode(this.previewSvg(), this.emoji()));
  protected readonly error = computed(() => this.fileError() ?? this.svgError() ?? null);

  protected editSvg(event: Event): void {
    this.fileError.set(null);
    this.changed.emit({ patch: { svg: (event.target as HTMLTextAreaElement).value }, final: false });
  }

  protected finishSvg(event: Event): void {
    this.changed.emit({ patch: { svg: (event.target as HTMLTextAreaElement).value }, final: true });
  }

  protected clear(): void {
    this.fileError.set(null);
    this.changed.emit({ patch: { svg: '' }, final: true });
  }

  protected async chooseFile(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    if (file.size > GLYPH_SVG_MAX_BYTES) {
      this.fileError.set(`That file is ${KB(file.size)} KB; an SVG glyph may be at most ${GLYPH_SVG_MAX_BYTES / 1024} KB.`);
      return;
    }
    this.fileError.set(null);
    let text: string;
    try {
      text = await readAsText(file);
    } catch {
      this.fileError.set('That file could not be read.');
      return;
    }
    this.changed.emit({ patch: { svg: text }, final: true });
  }
}
