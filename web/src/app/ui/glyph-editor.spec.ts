import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';
import { ApiFetchError } from '@/lib/query/fetcher';
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { GlyphEditor, GlyphEmojiHeader, GlyphSvgHeader, glyphSvgRefusal, type GlyphEditorChange, type GlyphEditorValue } from './glyph-editor';

const MONO = '<svg viewBox="0 0 24 24"><path d="M0 0L4 4" stroke="currentColor"/></svg>';
const COLOUR = '<svg viewBox="0 0 24 24"><circle r="4" fill="#c0ffee"/></svg>';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlyphEditor, GlyphEmojiHeader, GlyphSvgHeader],
  template: `
    <qt-glyph-editor
      [emoji]="value().emoji"
      [svg]="value().svg"
      [svgError]="svgError()"
      [disabled]="disabled()"
      [emojiInherited]="inherited()"
      [svgInherited]="inherited()"
      [emojiPlaceholder]="emojiPlaceholder()"
      (changed)="apply($event)"
    >
      @if (withHeaders()) {
        <span qtGlyphEmojiHeader data-testid="emoji-slot">Inherit emoji</span>
      }
      @if (withHeaders()) {
        <span qtGlyphSvgHeader data-testid="inherit-slot">Inherit</span>
      }
    </qt-glyph-editor>
  `,
})
class Host {
  readonly value = signal<GlyphEditorValue>({ emoji: '', svg: '' });
  readonly svgError = signal<string | null | undefined>(undefined);
  readonly disabled = signal(false);
  readonly inherited = signal(false);
  readonly emojiPlaceholder = signal<string | undefined>(undefined);
  readonly withHeaders = signal(false);
  readonly changes: GlyphEditorChange[] = [];

  apply(change: GlyphEditorChange): void {
    this.changes.push(change);
    this.value.update((value) => ({ ...value, ...change.patch }));
  }
}

describe('qt-glyph-editor', () => {
  beforeEach(() => {
    EMOJI_PROFILE.loader.resetForTests();
    window.localStorage.clear();
  });

  afterEach(() => {
    clearBody();
    vi.restoreAllMocks();
  });

  async function start(set: (host: Host) => void = () => {}) {
    const mounted = mount(Host);
    const host = mounted.fixture.componentInstance;
    set(host);
    await settle(mounted.fixture);
    const el = mounted.element;
    const testId = (id: string) => el.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    const box = () => el.querySelector<HTMLTextAreaElement>('textarea')!;
    const paste = async (text: string) => {
      box().value = text;
      box().dispatchEvent(new Event('input', { bubbles: true }));
      await settle(mounted.fixture);
    };
    const chooseFile = async (file: File) => {
      const input = testId('glyph-editor-file') as HTMLInputElement;
      Object.defineProperty(input, 'files', { configurable: true, value: [file] });
      // The editor clears the input after reading it, as a browser allows; jsdom's own setter will not take it.
      Object.defineProperty(input, 'value', { configurable: true, writable: true, value: '' });
      input.dispatchEvent(new Event('change', { bubbles: true }));
      await settle(mounted.fixture);
    };
    const last = () => host.changes[host.changes.length - 1];
    return { ...mounted, host, el, testId, box, paste, chooseFile, last };
  }

  it('labels both fields and draws the hints', async () => {
    const { el, box, testId } = await start();
    expect(testId('glyph-editor')!.className).toBe('space-y-3');

    const [emojiLabel, svgLabel] = [...el.querySelectorAll('label')];
    expect(emojiLabel!.textContent).toBe('Emoji');
    expect(emojiLabel!.className).toBe('text-sm qt-text');
    const emojiInput = el.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(emojiLabel!.getAttribute('for')).toBe(emojiInput.id);
    expect(emojiInput.id).not.toBe('');
    expect([...emojiInput.classList].sort()).toEqual(['qt-input', 'qt-input-sm', 'w-full']);
    // With no placeholder of the surface's own, the emoji field's stands.
    expect(emojiInput.placeholder).toBe('😀');

    expect(svgLabel!.textContent).toBe('SVG');
    expect(svgLabel!.getAttribute('for')).toBe(box().id);
    expect(box().className).toBe('qt-textarea w-full font-mono text-xs');
    expect(box().getAttribute('rows')).toBe('4');
    expect(box().placeholder).toBe("<svg viewBox='0 0 24 24'>…</svg>");
    expect(box().hasAttribute('aria-invalid')).toBe(false);

    const hints = [...el.querySelectorAll('p.qt-text-xs.qt-text-secondary')].map((p) => p.textContent!.replace(/\s+/g, ' ').trim());
    expect(hints).toEqual([
      'Type : and a name — :lantern — to summon one from the catalogue.',
      'The SVG is shown wherever a picture can be drawn; the emoji stands in wherever only a line of text will do. Up to 16 KB; scripts, styles and outside links are struck off on saving.',
    ]);
    expect([...el.querySelectorAll('code')].map((code) => code.textContent)).toEqual([':', ':lantern']);

    const file = testId('glyph-editor-file')!;
    expect(file.getAttribute('accept')).toBe('.svg,image/svg+xml');
    expect(file.className).toBe('hidden');
    expect(file.getAttribute('tabindex')).toBe('-1');
    expect(file.getAttribute('aria-hidden')).toBe('true');
    expect(byText('Choose file…', el).className).toBe('qt-button-secondary qt-button-sm');
    // Nothing to clear yet.
    expect((byText('Clear', el) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a paste updates the preview, the meter and the colour note', async () => {
    const { fixture, testId, box, paste, last } = await start();
    await paste(MONO);
    expect(last()).toEqual({ patch: { svg: MONO }, final: false });
    expect(testId('glyph-editor-preview')!.querySelector('[data-glyph="mask"]')).not.toBeNull();
    expect(testId('glyph-editor-preview')!.querySelector('.qt-glyph-md')).not.toBeNull();
    expect(testId('glyph-editor-meter')!.textContent).toContain(`/ ${GLYPH_SVG_MAX_BYTES / 1024} KB`);
    expect(testId('glyph-editor-meter')!.textContent!.trim()).toBe('0.1 / 16 KB');
    expect(testId('glyph-editor-meter')!.classList.contains('qt-text-secondary')).toBe(true);
    expect(testId('glyph-editor-mode')!.textContent!.trim()).toBe('Drawn in the text colour, like a well-mannered line of ink.');

    await paste(COLOUR);
    expect(testId('glyph-editor-preview')!.querySelector('img')).not.toBeNull();
    expect(testId('glyph-editor-mode')!.textContent!.trim()).toBe('Drawn in its own colours.');

    box().dispatchEvent(new FocusEvent('blur'));
    await settle(fixture);
    expect(last()).toEqual({ patch: { svg: COLOUR }, final: true });
  });

  it('says nothing of colour for text that is not an SVG', async () => {
    const { testId, paste } = await start((host) => host.value.set({ emoji: '🗝️', svg: '' }));
    expect(testId('glyph-editor-mode')).toBeNull();
    await paste('lantern');
    expect(testId('glyph-editor-mode')).toBeNull();
    // The emoji still stands in the preview.
    expect(testId('glyph-editor-preview')!.querySelector('[data-glyph="emoji"]')!.textContent).toBe('🗝️');
  });

  it('the meter turns destructive when over the cap', async () => {
    const { testId } = await start((host) => host.value.set({ emoji: '', svg: `<svg>${'x'.repeat(GLYPH_SVG_MAX_BYTES)}</svg>` }));
    expect(testId('glyph-editor-meter')!.className).toContain('qt-text-destructive');
    expect(testId('glyph-editor-meter')!.className).not.toContain('qt-text-secondary');
    // Over the cap there is nothing to preview.
    expect(testId('glyph-editor-mode')).toBeNull();
    expect(testId('glyph-editor-preview')!.querySelector('[data-glyph]')).toBeNull();
  });

  it('choosing a file fills the box', async () => {
    const { fixture, box, chooseFile, last } = await start();
    await chooseFile(new File([MONO], 'lantern.svg', { type: 'image/svg+xml' }));
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(box().value).toBe(MONO);
    });
    expect(last()).toEqual({ patch: { svg: MONO }, final: true });
  });

  it('the Choose file button opens the hidden file input', async () => {
    const { el, testId } = await start();
    const click = vi.fn();
    (testId('glyph-editor-file') as HTMLInputElement).click = click;
    byText('Choose file…', el).click();
    expect(click).toHaveBeenCalledTimes(1);
  });

  it('an oversize file is refused unread', async () => {
    const { el, host, box, chooseFile, paste } = await start();
    const text = vi.spyOn(FileReader.prototype, 'readAsText');
    await chooseFile(new File(['x'.repeat(GLYPH_SVG_MAX_BYTES + 1)], 'huge.svg', { type: 'image/svg+xml' }));

    const alert = el.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('at most 16 KB');
    expect(alert.textContent).toBe('That file is 16.0 KB; an SVG glyph may be at most 16 KB.');
    expect(alert.className).toBe('qt-text-xs qt-text-destructive');
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(box().getAttribute('aria-describedby')).toBe(alert.id);
    expect(text).not.toHaveBeenCalled();
    expect(host.changes).toEqual([]);

    // The next edit of the box takes the complaint away.
    await paste(MONO);
    expect(el.querySelector('[role="alert"]')).toBeNull();
    expect(box().hasAttribute('aria-describedby')).toBe(false);
  });

  it('says so when a file cannot be read', async () => {
    const { fixture, el, host, chooseFile } = await start();
    vi.spyOn(FileReader.prototype, 'readAsText').mockImplementation(function (this: FileReader) {
      queueMicrotask(() => this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>));
    });
    await chooseFile(new File([MONO], 'lantern.svg', { type: 'image/svg+xml' }));
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(el.querySelector('[role="alert"]')!.textContent).toBe('That file could not be read.');
    });
    expect(host.changes).toEqual([]);
  });

  it('Clear empties the SVG', async () => {
    const { fixture, el, testId, box, last } = await start((host) => host.value.set({ emoji: '🗝️', svg: MONO }));
    const clear = byText('Clear', el) as HTMLButtonElement;
    expect(clear.disabled).toBe(false);
    clear.click();
    await settle(fixture);
    expect(last()).toEqual({ patch: { svg: '' }, final: true });
    expect(box().value).toBe('');
    // The emoji is kept under an SVG, and shows once the SVG is gone.
    expect(testId('glyph-editor-preview')!.querySelector('[data-glyph="emoji"]')!.textContent).toBe('🗝️');
  });

  it('renders the header slots, each beside its own label', async () => {
    const { testId } = await start((host) => host.withHeaders.set(true));
    expect(testId('inherit-slot')!.previousElementSibling!.textContent).toBe('SVG');
    expect(testId('emoji-slot')!.previousElementSibling!.textContent).toBe('Emoji');
  });

  it("shows the server's refusal under the box", async () => {
    const { el, box } = await start((host) => host.svgError.set('An SVG glyph must start with an <svg> element'));
    const alert = el.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('must start with an <svg> element');
    expect(box().getAttribute('aria-invalid')).toBe('true');
    expect(box().getAttribute('aria-describedby')).toBe(alert.id);
  });

  it('reports a committed emoji as a finished edit', async () => {
    const { fixture, el, last, testId } = await start();
    const emojiInput = el.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    emojiInput.focus();
    emojiInput.value = '🏮';
    emojiInput.dispatchEvent(new InputEvent('input', { bubbles: true }));
    emojiInput.blur();
    await settle(fixture);
    expect(last()).toEqual({ patch: { emoji: '🏮' }, final: true });
    expect(testId('glyph-editor-preview')!.querySelector('[data-glyph="emoji"]')!.textContent).toBe('🏮');

    // Emptied, the surface is handed an empty string, not null.
    emojiInput.focus();
    emojiInput.value = '';
    emojiInput.dispatchEvent(new InputEvent('input', { bubbles: true }));
    emojiInput.blur();
    await settle(fixture);
    expect(last()).toEqual({ patch: { emoji: '' }, final: true });
  });

  it('disables its fields when told, and sets inherited ones in italics', async () => {
    const { el, box } = await start((host) => {
      host.value.set({ emoji: '🗝️', svg: MONO });
      host.disabled.set(true);
      host.inherited.set(true);
      host.emojiPlaceholder.set('🏷️');
    });
    const emojiInput = el.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(emojiInput.disabled).toBe(true);
    expect(emojiInput.classList.contains('italic')).toBe(true);
    expect(emojiInput.placeholder).toBe('🏷️');
    expect(box().disabled).toBe(true);
    expect(box().classList.contains('italic')).toBe(true);
    expect((byText('Choose file…', el) as HTMLButtonElement).disabled).toBe(true);
    expect((byText('Clear', el) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('glyphSvgRefusal', () => {
  it('reads an INVALID_SVG 400 from apiFetch and from an item request error', () => {
    const fetchError = new ApiFetchError('Request failed', 400, {
      error: 'An SVG glyph may be at most 16 KB',
      details: { code: 'INVALID_SVG' },
    });
    expect(glyphSvgRefusal(fetchError)).toBe('An SVG glyph may be at most 16 KB');
    const itemError = Object.assign(new Error('An SVG glyph must start with an <svg> element'), { code: 'INVALID_SVG' });
    expect(glyphSvgRefusal(itemError)).toBe('An SVG glyph must start with an <svg> element');
    expect(glyphSvgRefusal(new ApiFetchError('x', 400, { error: 'other' }))).toBeNull();
    expect(glyphSvgRefusal(new Error('nope'))).toBeNull();
  });
});
