import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { HOOKS } from '@/lib/themes/hooks';

import { clearBody, mount, settle } from '../../testing/dom';
import { InspectService } from './inspect/inspect.service';
import { SpecimenGalleryView } from './specimen-gallery-view';
import { button, fakeTheme } from './testing';

// jsdom has no layout: scrolling is a no-op it does not define.
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  clearBody();
  document.documentElement.removeAttribute('data-qt-density');
});

async function view(narrowTo = 'qt-tooltip') {
  const theme = fakeTheme();
  const mounted = mount(SpecimenGalleryView, [theme.provider]);
  const field = mounted.element.querySelector<HTMLInputElement>('input[type="search"]')!;
  const search = async (words: string) => {
    field.value = words;
    field.dispatchEvent(new Event('input'));
    await settle(mounted.fixture);
  };
  await search(narrowTo);
  return { ...mounted, theme, search, field };
}

const stagesOf = (root: ParentNode) => [...root.querySelectorAll('[data-specimen-for="qt-tooltip"] [data-specimen-instance="base"] [data-specimen-stage]')];

describe('the specimen gallery tab', () => {
  it('wears the house default itself, and says which theme the specimens wear', async () => {
    const { fixture, element, theme } = await view();
    const panel = element.querySelector('[data-testid="theme-specimens-panel"]')!;
    expect(panel.getAttribute('data-theme')).toBe('default');
    expect(panel.hasAttribute('data-inspect-ignore')).toBe(true);
    expect(panel.querySelector('h1')!.textContent).toContain('Theme Gallery');

    theme.availableThemes.set([{ id: 'invented', name: 'An Invented Theme' }]);
    theme.activeThemeId.set('invented');
    await settle(fixture);
    expect(panel.querySelector('header p')!.textContent).toBe(
      'Every hook a theme may dress, drawn in each of its variants and states and wearing An Invented Theme, the theme you wear. Hover and focus are not forced: point at a specimen, or Tab to it, to see them.',
    );
    theme.preview.set({ themeId: 'invented' });
    await settle(fixture);
    expect(panel.querySelector('header p')!.textContent).toContain('wearing the draft An Invented Theme, as the Atelier previews it. Hover');
    expect(panel.getAttribute('data-theme')).toBe('default');
    expect(stagesOf(element)[0].getAttribute('data-theme')).toBe('invented');
  });

  it('draws in the window’s mode, one mode, or both', async () => {
    const { fixture, element, theme } = await view();
    const modes = () => stagesOf(element).map((s) => s.getAttribute('data-specimen-stage'));
    const radio = (name: string) => button(name, element.querySelector('[role="radiogroup"]')!);
    expect(modes()).toEqual(['light']);
    expect(radio('As the window').getAttribute('aria-checked')).toBe('true');
    theme.resolvedColorMode.set('dark');
    await settle(fixture);
    expect(modes()).toEqual(['dark']);
    radio('Light').click();
    await settle(fixture);
    expect(modes()).toEqual(['light']);
    expect(radio('Light').getAttribute('aria-checked')).toBe('true');
    expect(radio('As the window').getAttribute('aria-checked')).toBe('false');
    radio('Side by side').click();
    await settle(fixture);
    expect(modes()).toEqual(['light', 'dark']);
  });

  it('keeps the root’s choice attributes on the stages as they change', async () => {
    const { fixture, element } = await view();
    document.documentElement.setAttribute('data-qt-density', 'compact');
    await expect
      .poll(async () => {
        await settle(fixture);
        return stagesOf(element)[0].getAttribute('data-qt-density');
      })
      .toBe('compact');
  });

  it('counts what a search finds, for a screen reader, and lists the surfaces that answer', async () => {
    const { element, search } = await view('');
    const live = element.querySelector('[aria-live="polite"]')!;
    expect(live.textContent).toBe('');
    expect(element.querySelectorAll('[data-specimen-for]')).toHaveLength(HOOKS.length);
    await search('qt-tooltip');
    const count = element.querySelectorAll('[data-specimen-for]').length;
    expect(live.textContent).toBe(`${count} hooks answer.`);
    await search('zzz-nothing');
    expect(live.textContent).toBe('0 hooks answer.');
    expect(element.querySelector('nav[aria-label="Surfaces"]')!.textContent).toContain('No surface answers.');
  });

  it('goes to a surface and puts the focus on its heading', async () => {
    const { element } = await view();
    element.querySelector<HTMLButtonElement>('nav[aria-label="Surfaces"] button')!.click();
    expect(document.activeElement).toBe(element.querySelector('section h2'));
  });

  it('is what “Show in the gallery” reveals a hook in: the search is cleared and the hook’s heading focused', async () => {
    const { fixture, field } = await view('qt-tooltip');
    expect(document.getElementById('specimen-qt-footer')).toBeNull();
    expect(TestBed.inject(InspectService).showInGallery('qt-footer')).toBe(true);
    await expect
      .poll(async () => {
        await settle(fixture);
        return document.activeElement?.id;
      })
      .toBe('specimen-qt-footer');
    expect(field.value).toBe('');
  });

  it('leaves the inspector no gallery to show a hook in once it closes', async () => {
    const { fixture } = await view();
    const inspector = TestBed.inject(InspectService);
    fixture.destroy();
    expect(inspector.showInGallery('qt-footer')).toBe(false);
  });
});
