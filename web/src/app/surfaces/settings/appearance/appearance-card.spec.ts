import { TestBed } from '@angular/core/testing';

import type { ThemeSummary } from '@/lib/ui/theme/types';

import { clearBody } from '../../../testing/dom';
import type { RouteAnswer } from '../../../testing/query-harness';
import { DialogService } from '../../../ui/dialog.service';
import { HelpTopics } from '../../../ui/help-topic-button';
import { WorkspaceService } from '../../../workspace/workspace.service';
import { button, fakeTheme, hasButton, mountSettings, type } from '../spec-harness';
import { AppearanceCard } from './appearance-card';

const ORNATE: ThemeSummary = {
  id: 'ornate',
  name: 'Ornate',
  description: 'Gilt on everything.',
  source: 'bundle',
  supportsDarkMode: true,
  previewColors: {
    light: { background: '#ffffff', primary: '#b8860b', secondary: '#eeeeee', accent: '#43b3ae' },
    dark: { background: '#101010', primary: '#b8860b', secondary: '#222222', accent: '#43b3ae' },
  },
};
const TOKENS = {
  css: '[data-theme="ornate"] { --theme-primary: #b8860b; }',
  choices: { density: 'compact' },
  features: {},
  icons: [{ name: 'moon', src: '/m.svg' }, { name: 'check', src: '/c.svg' }],
  images: [{ name: 'Gilded hall', src: '/hall.webp', kind: 'background' }],
};
const REFUSED = { id: 'antimacassar', name: 'Antimacassar', version: '1.0.0', reason: 'earlier-format' as const, source: 'bundle' as const, message: 'Cut for an earlier Quilltap.' };

describe('qt-appearance-card', () => {
  const confirm = vi.fn();
  const openHelpTopic = vi.fn();

  async function render(routes: Record<string, RouteAnswer> = {}, set: (theme: ReturnType<typeof fakeTheme>) => void = () => undefined) {
    const theme = fakeTheme();
    theme.availableThemes.set([ORNATE]);
    set(theme);
    return mountSettings(AppearanceCard, {
      theme,
      routes: { 'GET /api/v1/themes/ornate?action=tokens': TOKENS, ...routes },
      providers: [
        { provide: DialogService, useValue: { confirm } },
        { provide: HelpTopics, useValue: { openHelpTopic } },
      ],
    });
  }
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
  async function preview(bed: Awaited<ReturnType<typeof render>>, nth: number) {
    [...bed.element.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Preview')[nth]!.click();
    await bed.until(() => expect(dialog()).not.toBeNull());
  }

  beforeEach(() => {
    localStorage.clear();
    confirm.mockReset().mockResolvedValue(true);
    openHelpTopic.mockReset();
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('waits for the themes, then shows any error above the colour mode', async () => {
    const bed = await render({}, (theme) => theme.isLoading.set(true));
    expect(bed.element.textContent).toContain('Loading appearance settings...');
    bed.theme.isLoading.set(false);
    bed.theme.error.set('The looking-glass is fogged.');
    await bed.until(() => expect(bed.element.querySelector('.qt-alert-error')?.textContent?.trim()).toBe('The looking-glass is fogged.'));
  });

  it('chooses a colour mode, System saying what it comes to', async () => {
    const bed = await render();
    expect(button('System (light)').getAttribute('aria-pressed')).toBe('true');
    button('Dark').click();
    expect(bed.theme.setColorMode).toHaveBeenCalledWith('dark');
    await bed.until(() => expect(button('Dark').getAttribute('aria-pressed')).toBe('true'));
  });

  it('wears the theme whose card is clicked, and marks it', async () => {
    const bed = await render();
    const active = () => [...bed.element.querySelectorAll('.qt-border-primary .font-semibold')].map((name) => name.textContent);
    expect(active()).toEqual(['Default']);
    button('Select Ornate theme').click();
    expect(bed.theme.setTheme).toHaveBeenCalledWith('ornate');
    await bed.until(() => expect(active()).toEqual(['Ornate']));
  });

  it('sets only the theme’s name in its heading font, the rest of the card in the app’s (#983)', async () => {
    const headingFont = { family: 'Raincoat Serif', url: '/api/themes/ornate/fonts/raincoat-light.woff2' };
    await render({}, (theme) => theme.availableThemes.set([{ ...ORNATE, headingFont }]));
    const card = button('Select Ornate theme').parentElement!;
    expect(card.textContent).toContain('Gilt on everything.');
    const dressed = [card, ...card.querySelectorAll<HTMLElement>('*')].filter((one) => one.style?.fontFamily);
    expect(dressed.map((one) => one.textContent?.trim())).toEqual(['Ornate']);
    expect(dressed[0]!.style.fontFamily).toContain('Raincoat Serif');
  });

  it('says how to come by themes when there are none', async () => {
    const bed = await render({}, (theme) => theme.availableThemes.set([]));
    expect(bed.element.textContent).toContain('Upload .qtap-theme bundles, or browse a registry below, to see more options here.');
    expect(bed.element.textContent).toContain('Additional themes can be added by uploading');
  });

  it('opens the Atelier as a tab', async () => {
    await render();
    const openTab = vi.spyOn(TestBed.inject(WorkspaceService), 'openTab').mockReturnValue('t');
    button('Design a theme').click();
    expect(openTab).toHaveBeenCalledWith('theme-editor');
  });

  it('installs a bundle from a file, or says why not', async () => {
    let refuse = false;
    const bed = await render({
      'POST /api/v1/themes?action=install': () =>
        refuse ? new Response('{"error":"That bundle is moth-eaten."}', { status: 400 }) : { themeId: 'verdigris' },
    });
    const input = bed.element.querySelector<HTMLInputElement>('input[type="file"]')!;
    const choose = () => {
      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['x'], 'verdigris.qtap-theme')] });
      input.dispatchEvent(new Event('change'));
    };
    choose();
    await bed.until(() => expect(bed.element.querySelector('.qt-alert-success')?.textContent).toContain('Theme "verdigris" installed successfully'));
    expect(bed.theme.refreshThemes).toHaveBeenCalled();
    refuse = true;
    choose();
    await bed.until(() => expect(bed.element.querySelector('.qt-alert-error')?.textContent).toContain('That bundle is moth-eaten.'));
    button('Dismiss message').click();
    await bed.until(() => expect(bed.element.querySelector('.qt-alert')).toBeNull());
  });

  describe('a preview', () => {
    it('dresses its own surface in the theme and nothing else', async () => {
      const bed = await render();
      await preview(bed, 1);
      const surface = () => dialog()!.querySelector<HTMLElement>('.qt-theme-preview-surface');
      await bed.until(() => expect(surface()?.dataset['theme']).toBe('ornate'));
      expect(surface()!.dataset['qtDensity']).toBe('compact');
      expect(surface()!.classList.contains('light')).toBe(true);
      expect(dialog()!.querySelector('style')?.textContent).toBe(TOKENS.css);
      expect(document.documentElement.hasAttribute('data-theme')).toBe(false);

      button('Dark', dialog()!).click();
      await bed.until(() => expect(surface()!.classList.contains('dark')).toBe(true));
      expect(surface()!.classList.contains('light')).toBe(false);

      button('Close', dialog()!).click();
      await bed.until(() => expect(dialog()).toBeNull());
      expect(document.querySelector('style[data-theme], .qt-theme-preview-surface')).toBeNull();
    });

    it('shows the theme’s pictures and its icons by name, and hides a picture that fails', async () => {
      const bed = await render();
      await preview(bed, 1);
      await bed.until(() => expect(dialog()!.querySelector('img')?.alt).toBe('Gilded hall'));
      expect([...dialog()!.querySelectorAll('.select-all')].map((name) => name.textContent)).toEqual(['check', 'moon']);
      dialog()!.querySelector('img')!.dispatchEvent(new Event('error'));
      await bed.until(() => expect(dialog()!.querySelector('img')).toBeNull());
    });

    it('the default asks the server nothing and offers neither Export nor Uninstall (#377)', async () => {
      const bed = await render();
      await preview(bed, 0);
      expect(dialog()!.querySelector<HTMLElement>('.qt-theme-preview-surface')?.dataset['theme']).toBe('default');
      expect(bed.requests.some((request) => request.url.includes('action=tokens'))).toBe(false);
      expect(hasButton('Export', dialog()!)).toBe(false);
      expect(hasButton('Uninstall', dialog()!)).toBe(false);
      expect(dialog()!.textContent).toContain('This theme bundles no preview images.');
      expect(dialog()!.textContent).toContain('This theme overrides no icons.');
    });

    it('says why a theme could not be loaded', async () => {
      const bed = await render({ 'GET /api/v1/themes/ornate?action=tokens': () => new Response('{"error":"No such pattern."}', { status: 404 }) });
      await preview(bed, 1);
      await bed.until(() => expect(dialog()!.textContent).toContain('No such pattern.'));
    });

    it('applies the theme and stays open', async () => {
      const bed = await render();
      await preview(bed, 1);
      button('Apply', dialog()!).click();
      expect(bed.theme.setTheme).toHaveBeenCalledWith('ornate');
      await bed.until(() => expect(hasButton('Apply', dialog()!)).toBe(false));
      expect(hasButton('Uninstall', dialog()!)).toBe(false);
    });

    it('uninstalls only when confirmed, then closes (#285, #613)', async () => {
      const bed = await render({ 'DELETE /api/v1/themes/ornate': { message: 'Ornate has left the wardrobe.' } });
      const deletes = () => bed.requests.filter((request) => request.method === 'DELETE');
      await preview(bed, 1);
      confirm.mockResolvedValueOnce(false);
      button('Uninstall', dialog()!).click();
      await bed.until(() => expect(confirm).toHaveBeenCalledTimes(1));
      expect(confirm.mock.calls[0]![0]).toMatchObject({ confirmLabel: 'Uninstall theme', tone: 'danger' });
      expect(deletes()).toHaveLength(0);

      button('Uninstall', dialog()!).click();
      await bed.until(() => expect(dialog()).toBeNull());
      expect(deletes()).toHaveLength(1);
      expect(bed.element.querySelector('.qt-alert-success')?.textContent).toContain('Ornate has left the wardrobe.');
    });

    it('says why an export was refused', async () => {
      const bed = await render({ 'GET /api/v1/themes/ornate?action=export': () => new Response('{"error":"The seamstress declines."}', { status: 403 }) });
      await preview(bed, 1);
      button('Export', dialog()!).click();
      await bed.until(() => expect(bed.element.querySelector('.qt-alert-error')?.textContent).toContain('The seamstress declines.'));
    });
  });

  it('lists the refused themes with the reason, the help page and an uninstall that asks', async () => {
    const bed = await render({ 'DELETE /api/v1/themes/antimacassar': {} }, (theme) => theme.refusedThemes.set([REFUSED]));
    const section = bed.element.querySelector<HTMLElement>('[aria-labelledby="refused-themes-heading"]')!;
    expect(section.textContent).toContain('Garments Left at the Door');
    expect(section.textContent).toContain('version 1.0.0');
    expect(section.textContent).toContain(REFUSED.message);
    button('Read the Themes help page', section).click();
    expect(openHelpTopic).toHaveBeenCalledWith('themes');
    button('Uninstall', section).click();
    await bed.until(() => expect(bed.element.querySelector('.qt-alert-success')?.textContent).toContain('Theme uninstalled successfully'));
    expect(confirm.mock.calls[0]![0].body).toContain('Remove Antimacassar from the wardrobe for good?');
  });

  describe('the registries', () => {
    const LISTED = { registryName: 'Guild', registryUrl: 'https://registry.example.com', verified: true, installed: false, installedVersion: null };
    const ROUTES = {
      'GET /api/v1/themes?action=registry': { themes: [{ ...LISTED, id: 'verdigris', name: 'Verdigris' }, { ...LISTED, id: 'soot', name: 'Soot', verified: false }] },
      'GET /api/v1/themes?action=registry-sources': { sources: [{ name: 'Guild', url: 'https://registry.example.com', enabled: true }] },
      'POST /api/v1/themes?action=install-registry': {},
      'POST /api/v1/themes?action=add-source': {},
      'POST /api/v1/themes?action=remove-source': {},
      'POST /api/v1/themes?action=refresh': () => new Response('{"error":"The post is late."}', { status: 502 }),
    };
    async function browse() {
      const bed = await render(ROUTES);
      button('Browse Themes').click();
      await bed.until(() => expect(bed.element.textContent).toContain('Verdigris'));
      return bed;
    }

    it('ask nothing until they are unfolded', async () => {
      const bed = await render(ROUTES);
      expect(bed.requests.some((request) => request.url.includes('registry'))).toBe(false);
    });

    it('narrow by the search, and install one', async () => {
      const bed = await browse();
      const installs = () => [...bed.element.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Install');
      expect(installs().map((one) => one.disabled)).toEqual([false, false]);
      type(bed.element.querySelector<HTMLInputElement>('[aria-label="Search themes"]')!, 'verd');
      await bed.until(() => expect(bed.element.textContent).not.toContain('Soot'));
      installs()[0]!.click();
      await bed.until(() => expect(bed.element.textContent).toContain('Theme "verdigris" installed successfully'));
      expect(installs()).toHaveLength(0);
      expect(bed.theme.refreshThemes).toHaveBeenCalled();
      type(bed.element.querySelector<HTMLInputElement>('[aria-label="Search themes"]')!, 'zzzz');
      await bed.until(() => expect(bed.element.textContent).toContain('No themes match your search.'));
    });

    it('add and remove a source, and say why a refresh failed', async () => {
      const bed = await browse();
      const posted = (action: string) => bed.requests.find((request) => request.url.endsWith(`action=${action}`))?.body;
      button('Add Source').click();
      await bed.until(() => expect(bed.element.querySelector('[placeholder="e.g. Community"]')).not.toBeNull());
      type(bed.element.querySelector<HTMLInputElement>('[placeholder="e.g. Community"]')!, ' Annex ');
      type(bed.element.querySelector<HTMLInputElement>('input[type="url"]')!, 'https://annex.example.com');
      const submit = () => [...bed.element.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Add Source')[1];
      await bed.until(() => expect(submit()?.disabled).toBe(false));
      submit()!.click();
      await bed.until(() => expect(posted('add-source')).toEqual({ name: 'Annex', url: 'https://annex.example.com' }));
      await bed.until(() => expect(submit()).toBeUndefined());
      button('Remove Guild').click();
      await bed.until(() => expect(posted('remove-source')).toEqual({ name: 'Guild' }));
      await bed.until(() => expect(bed.element.textContent).toContain('Source "Guild" removed'));
      button('Refresh').click();
      await bed.until(() => expect(bed.element.textContent).toContain('The post is late.'));
    });

    it('reports failed registries on Refresh and succeeds when all are ok (S15.P8)', async () => {
      let refreshAnswer: unknown = {
        message: 'Refreshed registries, found 1 themes',
        themeCount: 1,
        registries: [
          { name: 'Guild', url: 'https://registry.example.com', ok: true, themeCount: 1, error: null },
          { name: 'Broken', url: 'https://broken.example.com', ok: false, themeCount: null, error: 'HTTP 503' },
        ],
      };
      const bed = await render({
        ...ROUTES,
        'POST /api/v1/themes?action=refresh': () => refreshAnswer,
      });
      button('Browse Themes').click();
      await bed.until(() => expect(bed.element.textContent).toContain('Verdigris'));

      button('Refresh').click();
      await bed.until(() => expect(bed.element.querySelector('.qt-alert-error')?.textContent).toContain('Broken'));
      expect(bed.element.querySelector('.qt-alert-error')?.textContent).toContain('HTTP 503');

      refreshAnswer = {
        message: 'Refreshed registries, found 1 themes',
        themeCount: 1,
        registries: [{ name: 'Guild', url: 'https://registry.example.com', ok: true, themeCount: 1, error: null }],
      };
      button('Refresh').click();
      await bed.until(() => expect(bed.element.querySelector('.qt-alert-success')?.textContent).toContain('Registry indexes refreshed successfully'));
    });

    it('names unreachable registries when browsing returns no themes instead of saying none are available (S15.P8)', async () => {
      const bed = await render({
        ...ROUTES,
        'GET /api/v1/themes?action=registry': {
          themes: [],
          registries: [{ name: 'Guild', url: 'https://registry.example.com', ok: false, themeCount: null, error: 'HTTP 503' }],
        },
      });
      button('Browse Themes').click();
      await bed.until(() => expect(bed.element.textContent).toContain('Guild'));
      expect(bed.element.textContent).not.toContain('No themes available from configured registries.');
    });

    it('enables Install for a route-shaped theme (no compatible field), marks installed ones, and renders object authors (#1446)', async () => {
      const bed = await render({
        ...ROUTES,
        'GET /api/v1/themes?action=registry': {
          themes: [
            {
              id: 'verdigris',
              name: 'Verdigris',
              version: '1.0.0',
              author: { name: 'Maker' },
              registryName: 'Guild',
              registryUrl: 'https://registry.example.com',
              verified: true,
              installed: false,
              installedVersion: null,
            },
            {
              id: 'moss',
              name: 'Moss',
              version: '2.0.0',
              author: 'Plain Author',
              registryName: 'Guild',
              registryUrl: 'https://registry.example.com',
              verified: true,
              installed: true,
              installedVersion: '2.0.0',
            },
          ],
        },
      });
      button('Browse Themes').click();
      await bed.until(() => expect(bed.element.textContent).toContain('Verdigris'));

      const installs = () => [...bed.element.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Install');
      expect(installs()).toHaveLength(1);
      expect(installs()[0]!.disabled).toBe(false);
      expect(bed.element.textContent).not.toContain('Incompatible');
      expect(bed.element.textContent).toContain('Installed');
      expect(bed.element.textContent).toContain('by Maker');
      expect(bed.element.textContent).not.toContain('[object Object]');

      type(bed.element.querySelector<HTMLInputElement>('[aria-label="Search themes"]')!, 'maker');
      await bed.until(() => expect(bed.element.textContent).not.toContain('Moss'));
      expect(bed.element.textContent).toContain('Verdigris');
    });

    it('shows named unusable sources with a remove button and nameless ones without one (S15.P8)', async () => {
      const bed = await render({
        ...ROUTES,
        'GET /api/v1/themes?action=registry-sources': {
          sources: [{ name: 'Guild', url: 'https://registry.example.com', enabled: true }],
          unusable: [
            { name: 'Crooked', enabled: true },
            { name: null, enabled: true },
          ],
        },
      });
      button('Browse Themes').click();
      await bed.until(() => expect(bed.element.textContent).toContain('Crooked'));
      const unnamedChip = [...bed.element.querySelectorAll('span')].find((el) =>
        el.textContent?.includes('Unnamed entry'),
      );
      expect(unnamedChip).toBeDefined();
      expect(unnamedChip!.textContent).toContain('sources.json');
      expect(unnamedChip!.querySelector('button')).toBeNull();
      const removeButtons = [...bed.element.querySelectorAll<HTMLButtonElement>('button[aria-label^="Remove "]')];
      expect(removeButtons.map((b) => b.getAttribute('aria-label'))).toEqual(['Remove Guild', 'Remove Crooked']);
      const removeCrooked = bed.element.querySelector<HTMLButtonElement>('[aria-label="Remove Crooked"]');
      expect(removeCrooked).not.toBeNull();
      removeCrooked!.click();
      await bed.until(() =>
        expect(bed.requests.find((r) => r.url.endsWith('action=remove-source'))?.body).toEqual({ name: 'Crooked' }),
      );
    });

    it('shows an error instead of No sources configured when registry-sources fails (S15.P8)', async () => {
      const bed = await render({
        ...ROUTES,
        'GET /api/v1/themes?action=registry-sources': () => new Response('{"error":"sources.json is not valid JSON"}', { status: 500 }),
      });
      button('Browse Themes').click();
      await bed.until(() => expect(bed.element.textContent).toMatch(/could not be read/i));
      expect(bed.element.textContent).not.toContain('No sources configured');
    });
  });
});
