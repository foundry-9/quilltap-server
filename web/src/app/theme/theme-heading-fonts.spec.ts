import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { HEADING_FONTS_STYLE_ID } from '@/lib/ui/theme/heading-fonts';
import type { ThemeSummary } from '@/lib/ui/theme/types';

import { clearBody, mount, settle } from '../testing/dom';
import { injectThemeHeadingFonts } from './theme-heading-fonts';

const themes = signal<(ThemeSummary | null)[]>([]);

@Component({
  selector: 'qt-heading-fonts-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<p>Pick a theme</p>`,
})
class Host {
  constructor() {
    injectThemeHeadingFonts(themes);
  }
}

const GASLIGHT: ThemeSummary = {
  id: 'gaslight',
  name: 'Gaslight',
  supportsDarkMode: true,
  headingFont: { family: 'Lamplighter', url: '/api/themes/gaslight/fonts/lamplighter.woff2' },
};
const VERDIGRIS: ThemeSummary = {
  id: 'verdigris',
  name: 'Verdigris',
  supportsDarkMode: true,
  headingFont: { family: "Copper's Rest", url: '/api/themes/verdigris/fonts/copper.ttf?v=2' },
};
const PLAIN: ThemeSummary = { id: 'plain', name: 'Plain', supportsDarkMode: true, headingFont: { family: 'Georgia' } };

describe('injectThemeHeadingFonts', () => {
  const styleElement = () => document.getElementById(HEADING_FONTS_STYLE_ID);

  beforeEach(() => themes.set([]));

  afterEach(() => {
    clearBody();
    styleElement()?.remove();
  });

  it('declares each bundle heading font once, in one style element in the head', async () => {
    themes.set([GASLIGHT, null, PLAIN, VERDIGRIS, GASLIGHT]);
    const { fixture } = mount(Host);
    await settle(fixture);

    expect(document.querySelectorAll(`#${HEADING_FONTS_STYLE_ID}`)).toHaveLength(1);
    expect(styleElement()?.parentElement).toBe(document.head);
    expect(styleElement()?.textContent).toBe(
      [
        "@font-face { font-family: 'Lamplighter'; src: url('/api/themes/gaslight/fonts/lamplighter.woff2') format('woff2'); font-display: swap; }",
        "@font-face { font-family: 'Copper\\'s Rest'; src: url('/api/themes/verdigris/fonts/copper.ttf?v=2') format('truetype'); font-display: swap; }",
      ].join('\n'),
    );
  });

  it('adds no element when no theme brings a font of its own', async () => {
    themes.set([PLAIN]);
    const { fixture } = mount(Host);
    await settle(fixture);

    expect(styleElement()).toBeNull();
  });

  it('follows the list, and removes the element when the last font goes', async () => {
    themes.set([GASLIGHT]);
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(styleElement()?.textContent).toContain('Lamplighter');

    themes.set([VERDIGRIS]);
    await settle(fixture);
    expect(styleElement()?.textContent).toContain("Copper\\'s Rest");
    expect(styleElement()?.textContent).not.toContain('Lamplighter');

    themes.set([PLAIN]);
    await settle(fixture);
    expect(styleElement()).toBeNull();
  });

  it('removes the element when the caller is destroyed', async () => {
    themes.set([GASLIGHT]);
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(styleElement()).not.toBeNull();

    fixture.destroy();

    expect(styleElement()).toBeNull();
  });
});
