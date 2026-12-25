import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types';

import { clearBody, mount, settle } from '../testing/dom';
import { Glyph, GlyphFallback, glyphDrawMode, type GlyphSize } from './glyph';

const MONO = '<svg viewBox="0 0 24 24"><path d="M0 0L4 4" stroke="currentColor" fill="none"/></svg>';
const COLOUR = '<svg viewBox="0 0 24 24"><circle r="4" fill="#c0ffee"/></svg>';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, GlyphFallback],
  template: `
    <qt-glyph [svg]="svg()" [emoji]="emoji()" [size]="size()" [glyphClass]="glyphClass()" [testId]="testId()">
      @if (withFallback()) {
        <i qtGlyphFallback data-testid="fb"></i>
      }
    </qt-glyph>
  `,
})
class Host {
  readonly svg = signal<string | null | undefined>(undefined);
  readonly emoji = signal<string | null | undefined>(undefined);
  readonly size = signal<GlyphSize>('sm');
  readonly glyphClass = signal('');
  readonly testId = signal<string | undefined>(undefined);
  readonly withFallback = signal(false);
}

describe('qt-glyph', () => {
  afterEach(() => clearBody());

  function start(set: (host: Host) => void = () => {}) {
    const mounted = mount(Host);
    const host = mounted.fixture.componentInstance;
    set(host);
    mounted.fixture.detectChanges();
    const glyph = mounted.element.querySelector('qt-glyph')!;
    return { ...mounted, host, glyph };
  }

  it('draws a monochrome SVG as a mask span, never as markup', () => {
    const { glyph } = start((host) => {
      host.svg.set(MONO);
      host.emoji.set('🙂');
    });
    const span = glyph.querySelector<HTMLElement>('[data-glyph="mask"]')!;
    expect(span).not.toBeNull();
    expect(span.tagName).toBe('SPAN');
    expect(span.className).toBe('qt-glyph qt-glyph-mask qt-glyph-sm');
    expect(span.style.getPropertyValue('--qt-glyph-mask')).toContain('data:image/svg+xml');
    expect(span.style.getPropertyValue('--qt-glyph-mask')).toMatch(/^url\(".*"\)$/);
    expect(glyph.querySelector('svg')).toBeNull();
    expect(span.getAttribute('aria-hidden')).toBe('true');
    expect(span.textContent).toBe('');
  });

  it('draws any other SVG through an <img>', () => {
    const { glyph } = start((host) => {
      host.svg.set(COLOUR);
      host.emoji.set('🙂');
    });
    const img = glyph.querySelector('img')!;
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml/);
    expect(img.getAttribute('alt')).toBe('');
    expect(img.getAttribute('aria-hidden')).toBe('true');
    expect(img.getAttribute('data-glyph')).toBe('image');
    expect(img.className).toBe('qt-glyph qt-glyph-sm');
    expect(glyph.querySelector('svg')).toBeNull();
  });

  it('draws the emoji when there is no SVG', () => {
    const { glyph } = start((host) => host.emoji.set('🗝️'));
    const span = glyph.querySelector('[data-glyph="emoji"]')!;
    expect(span.textContent).toBe('🗝️');
    expect(span.getAttribute('aria-hidden')).toBe('true');
    expect(span.className).toBe('qt-glyph qt-glyph-sm');
  });

  it('draws the fallback with neither, and nothing without one', async () => {
    const { fixture, host, glyph } = start((h) => h.withFallback.set(true));
    await settle(fixture);
    const span = glyph.querySelector('[data-glyph="fallback"]')!;
    expect(span.querySelector('[data-testid="fb"]')).not.toBeNull();
    expect(span.getAttribute('aria-hidden')).toBe('true');
    expect(span.className).toBe('qt-glyph qt-glyph-sm');

    host.withFallback.set(false);
    await settle(fixture);
    expect(glyph.children).toHaveLength(0);
    expect(glyph.textContent!.trim()).toBe('');
  });

  it('does not show the fallback while there is an emoji or an SVG', async () => {
    const { fixture, host, glyph } = start((h) => {
      h.withFallback.set(true);
      h.emoji.set('🙂');
    });
    await settle(fixture);
    expect(glyph.querySelector('[data-testid="fb"]')).toBeNull();
    expect(glyph.querySelector('[data-glyph="emoji"]')).not.toBeNull();

    host.svg.set(MONO);
    await settle(fixture);
    expect(glyph.querySelector('[data-testid="fb"]')).toBeNull();
    expect(glyph.querySelector('[data-glyph="mask"]')).not.toBeNull();
  });

  it('treats an over-cap SVG as absent', () => {
    const big = `<svg>${' '.repeat(GLYPH_SVG_MAX_BYTES)}</svg>`;
    const { glyph } = start((host) => {
      host.svg.set(big);
      host.emoji.set('🙂');
    });
    expect(glyph.querySelector('[data-glyph="emoji"]')).not.toBeNull();
    expect(glyphDrawMode(big, null)).toBe('fallback');
  });

  it('says which way it draws', () => {
    expect(glyphDrawMode(MONO, null)).toBe('mask');
    expect(glyphDrawMode(COLOUR, null)).toBe('image');
    expect(glyphDrawMode(null, '🙂')).toBe('emoji');
  });

  it('takes its size, extra classes and test id', async () => {
    const { fixture, host, glyph } = start((h) => {
      h.emoji.set('🙂');
      h.size.set('inherit');
      h.glyphClass.set('opacity-60');
      h.testId.set('tag-glyph');
    });
    const drawn = () => glyph.firstElementChild as HTMLElement;
    // Angular does not promise the order of bound classes.
    const classes = () => [...drawn().classList].sort();
    expect(classes()).toEqual(['opacity-60', 'qt-glyph', 'qt-glyph-inherit']);
    expect(drawn().getAttribute('data-testid')).toBe('tag-glyph');

    host.size.set('md');
    host.svg.set(MONO);
    await settle(fixture);
    expect(classes()).toEqual(['opacity-60', 'qt-glyph', 'qt-glyph-mask', 'qt-glyph-md']);
    expect(drawn().getAttribute('data-testid')).toBe('tag-glyph');

    host.svg.set(COLOUR);
    host.testId.set(undefined);
    await settle(fixture);
    expect(classes()).toEqual(['opacity-60', 'qt-glyph', 'qt-glyph-md']);
    expect(drawn().hasAttribute('data-testid')).toBe(false);
  });
});
