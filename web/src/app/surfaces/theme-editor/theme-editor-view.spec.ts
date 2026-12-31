import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { QueryClient } from '@tanstack/angular-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import earlGrey from '../../../../../themes/bundled/earl-grey/tokens.json';
import madmansBox from '../../../../../themes/bundled/madmans-box/tokens.json';
import type { DraftDetail, DraftSummary } from '@/lib/themes/drafts/types';
import { queryKeys } from '@/lib/query/keys';
import type { ThemeTokensDocument } from '@/lib/themes/engine/client';

import { clearBody, pressKey, settle } from '../../testing/dom';
import { CodeEditor } from '../../editor/code/code-editor';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { InspectService } from '../theme-specimens/inspect/inspect.service';
import { ThemeEditorView } from './theme-editor-view';
import { draftDetail, hasNamed, mountAtelier, named, pick, server, tick, type, words, type Answer, type Asked } from './testing';

const BASE = '/api/v1/theme-drafts';
const CHANGED = /^This draft was changed elsewhere in the meantime/;

let drafts: DraftSummary[];
let current: DraftDetail;
/** Tried before the ordinary answers. */
let first: Answer;
let asked: Asked[];

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  drafts = [{ id: 'my-theme', name: 'My Theme', updatedAt: '2026-11-14T12:00:00.000Z', errorCount: 1, warningCount: 2 }];
  current = draftDetail();
  first = () => undefined;
  asked = server((request) => {
    const special = first(request);
    if (special) return special;
    const { method, url, body } = request;
    if (url === BASE && method === 'GET') return { json: { drafts } };
    if (url === BASE && method === 'POST') {
      current = draftDetail({ id: 'new-one', manifest: { id: 'new-one', name: body['name'], version: '0.1.0' } });
      return { status: 201, json: { draft: current } };
    }
    if (!url.startsWith(`${BASE}/`)) return undefined;
    if (method === 'PUT' && body['css'] !== undefined) {
      const css = body['css'] as string;
      current = { ...current, styles: { path: 'styles.css', text: css, revision: `${current.styles?.revision}+` }, compiled: { ...current.compiled, custom: `/*custom ${css.length}*/` } };
    } else if (method === 'PUT') {
      current = { ...current, tokens: body['tokens'] as ThemeTokensDocument, revision: `${current.revision}+` };
    } else if (method !== 'GET') return undefined;
    return { json: { draft: current } };
  });
});

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function atelier(draftId?: string) {
  const payload = signal(draftId ? { draftId } : undefined);
  const tab = { id: 'tab-1', tab: () => ({ id: 'tab-1', kind: 'theme-editor', payload: payload() }), visible: signal(true) };
  const view = await mountAtelier(ThemeEditorView, { providers: [{ provide: WorkspaceTabRef, useValue: tab }] });
  const settled = async () => {
    for (let i = 0; i < 4; i++) {
      await settle(view.fixture);
      await new Promise((resolve) => setTimeout(resolve));
    }
  };
  await settled();
  const { element } = view;
  return {
    ...view,
    payload,
    settled,
    button: (name: string) => named<HTMLButtonElement>('button', name),
    row: (name: string) => [...element.querySelectorAll('p')].find((p) => p.textContent === name)!.closest<HTMLElement>('[role="group"]')!,
  };
}

type Atelier = Awaited<ReturnType<typeof atelier>>;

/** Type a value in a token's text field and keep it. */
async function commit(view: Atelier, name: string, value: string): Promise<void> {
  const field = named<HTMLInputElement>('input', name);
  type(field, value);
  pressKey('Enter', field);
  await view.settled();
}

const puts = () => asked.filter((request) => request.method === 'PUT');
const saved = () => vi.waitFor(() => expect(puts()).not.toHaveLength(0), { timeout: 3000 });

describe('the list of drafts', () => {
  it('shows each draft with its issue counts, and opens one', async () => {
    const view = await atelier();
    const list = named('ul', 'Theme drafts');
    expect(words(list)).toMatch(/^My ThemeLast changed .* · 1 error, 2 warningsOpen My Theme$/);
    view.button('Open My Theme').click();
    await view.settled();
    expect(named<HTMLInputElement>('input', 'Name').value).toBe('My Theme');
  });

  it('says so when there are none, and when they cannot be read', async () => {
    drafts = [];
    const view = await atelier();
    expect(words(view.element)).toContain('The atelier stands empty.');
    clearBody();
    first = ({ url }) => (url === BASE ? { status: 500, json: {} } : undefined);
    const failed = await atelier();
    expect(words(failed.element.querySelector('[role="alert"]'))).toBe('The drafts could not be fetched.');
  });

  it('wears the default theme and the window’s mode', async () => {
    const view = await atelier();
    const panel = view.element.querySelector('[data-testid="theme-editor-panel"]')!;
    expect(panel.getAttribute('data-theme')).toBe('default');
    expect(panel.classList.contains('light')).toBe(true);
    view.theme.resolvedColorMode.set('dark');
    await view.settled();
    expect(panel.classList.contains('dark')).toBe(true);
  });

  it('begins a draft from a copy or a blank canvas, and opens it', async () => {
    const view = await atelier();
    view.button('New theme').click();
    await view.settled();
    expect(view.button('Begin').disabled).toBe(true);
    type(named('input', 'Name'), '  Fresh  ');
    const from = named<HTMLSelectElement>('select', 'Start from');
    expect([...from.options].map((option) => option.textContent)).toEqual(['A blank canvas (the house default)', 'A copy of Earl Grey']);
    from.value = 'earl-grey';
    from.dispatchEvent(new Event('change'));
    await view.settled();
    view.button('Begin').click();
    await view.settled();
    expect(asked.find((request) => request.method === 'POST')?.body).toEqual({ name: 'Fresh', from: 'earl-grey' });
    expect(named<HTMLInputElement>('input', 'Name').value).toBe('Fresh');
  });

  it('deletes a draft once confirmed, and says why it could not', async () => {
    let refuse = true;
    first = ({ method }) => (method === 'DELETE' ? (refuse ? { status: 500, json: {} } : { json: {} }) : undefined);
    const view = await atelier();
    view.button('Delete My Theme').click();
    await view.settled();
    expect(document.querySelector('[role="alertdialog"] h2')?.textContent).toBe('Delete “My Theme”?');
    view.button('Delete draft').click();
    await view.settled();
    expect(words(document.querySelector('[role="alertdialog"] [role="alert"]'))).toBe('The draft declined to be swept away.');
    refuse = false;
    view.button('Delete draft').click();
    await view.settled();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
});

describe('opening a theme file', () => {
  const IMPORT = `${BASE}?action=import`;
  const open = async (view: Atelier) => {
    pick(view.element.querySelector('input[type="file"]')!, [new File(['zip'], 'given.qtap-theme')]);
    await view.settled();
  };

  it('opens the new draft, saying when its id differs', async () => {
    first = ({ url }) => (url === IMPORT ? { json: { draft: current, bundleId: 'given', idChanged: true } } : undefined);
    const view = await atelier();
    await open(view);
    expect((asked.find((request) => request.url === IMPORT)!.body['file'] as File).name).toBe('given.qtap-theme');
    expect(view.toast.info).toHaveBeenCalledWith(expect.stringContaining('The file calls itself “given”'), 12000);
    expect(hasNamed('button', 'All drafts')).toBe(true);
  });

  it('lists the reasons a file would not install, until dismissed', async () => {
    first = ({ url }) => (url === IMPORT ? { status: 422, json: { error: 'No', details: { errors: ['no theme.json', 'no tokens'] } } } : undefined);
    const view = await atelier();
    await open(view);
    const alert = view.element.querySelector('[role="alert"]')!;
    expect(words(alert)).toContain('“given.qtap-theme” could not be opened. This file is not a theme that would install, for these reasons:');
    expect([...alert.querySelectorAll('li')].map(words)).toEqual(['no theme.json', 'no tokens']);
    view.button('Dismiss').click();
    await view.settled();
    expect(view.element.querySelector('[role="alert"]')).toBeNull();
  });
});

describe('editing a draft', () => {
  it('previews a colour at once, and saves it with the revision', async () => {
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    expect(view.theme.css()).toContain('#aa3344');
    expect(words(view.row('--theme-card'))).toContain('Set by this theme');
    await saved();
    expect(puts()[0].body).toMatchObject({ revision: 'rev-1', tokens: { tokens: { '--theme-card': '#aa3344' } } });
    await view.settled();
    expect(puts()).toHaveLength(1);
  });

  it('ignores text that is not a colour, and resets a value the theme sets', async () => {
    current = draftDetail({ tokens: { primitives: {}, tokens: { '--theme-card': '#123456' }, choices: {} } });
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', 'bluish');
    expect(view.theme.css()).toContain('#123456');
    view.button('Reset Card to the house default').click();
    await view.settled();
    expect(view.theme.css()).not.toContain('#123456');
    expect(view.button('Reset Card to the house default').disabled).toBe(true);
  });

  it('names what a swatch shows, and counts the pairs that fall short', async () => {
    current = draftDetail({ tokens: { primitives: {}, tokens: { '--theme-card': 'var(--no-such-thing)', '--theme-primary': '#aabbcc', '--theme-primary-foreground': '#aabbcd' }, choices: {} } });
    const view = await atelier('my-theme');
    const swatch = (name: string) => view.row(name).querySelector('[role="img"]')!.getAttribute('aria-label');
    expect(swatch('--theme-primary')).toBe('Primary in light: #aabbcc');
    expect(swatch('--theme-card')).toBe('Card in light: does not come down to one colour');
    expect(words(view.element)).toMatch(/0 errors, 0 warnings at the last save; \d+ contrast pairs? falls? short in light\./);
    expect(words(view.row('--theme-primary'))).toMatch(/Falls short 1\.00:1/);
  });

  it('gives dark a value apart, and joins it again', async () => {
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    view.button('Give Card a dark value of its own').click();
    await view.settled();
    await commit(view, 'Card, dark value', '#001122');
    expect(view.theme.css()).toContain('#001122');
    view.button('Make Card the same in dark as in light').click();
    await view.settled();
    expect(view.theme.css()).not.toContain('#001122');
  });

  it('undoes and redoes, by button and by key outside a text field', async () => {
    const view = await atelier('my-theme');
    expect(view.button('Undo').disabled).toBe(true);
    await commit(view, 'Card, light value', '#aa3344');
    view.button('Undo').click();
    await view.settled();
    expect(view.theme.css()).not.toContain('#aa3344');
    view.button('Redo').click();
    await view.settled();
    expect(view.theme.css()).toContain('#aa3344');

    pressKey('z', named('input', 'Card, light value'), { ctrlKey: true });
    await view.settled();
    expect(view.theme.css()).toContain('#aa3344');
    pressKey('z', view.button('Reset Card to the house default'), { ctrlKey: true });
    await view.settled();
    expect(view.theme.css()).not.toContain('#aa3344');
    pressKey('Z', view.button('Reset Primary to the house default'), { metaKey: true, shiftKey: true });
    await view.settled();
    expect(view.theme.css()).toContain('#aa3344');
  });

  it('draws again only the row whose view changed', async () => {
    const view = await atelier('my-theme');
    const other = view.row('--theme-primary-foreground');
    const observer = vi.fn();
    const watch = new MutationObserver(observer);
    watch.observe(other, { subtree: true, childList: true, attributes: true, characterData: true });
    await commit(view, 'Card, light value', '#aa3344');
    expect(observer).not.toHaveBeenCalled();
    watch.disconnect();
  });

  it('reloads the draft and says so on a stale revision', async () => {
    first = ({ method }) => {
      if (method !== 'PUT') return undefined;
      current = draftDetail({ revision: 'rev-9', tokens: { primitives: {}, tokens: { '--theme-card': '#999999' }, choices: {} } });
      return { status: 409, json: { error: 'stale' } };
    };
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    await vi.waitFor(() => expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED)), { timeout: 3000 });
    await view.settled();
    expect(named<HTMLInputElement>('input', 'Card, light value').value).toBe('#999999');
    expect(view.button('Undo').disabled).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(puts()).toHaveLength(1);
  });

  it('switches the panel’s mode for this tab only', async () => {
    const view = await atelier('my-theme');
    view.button('Dark').click();
    await view.settled();
    expect(view.element.querySelector('[data-testid="theme-editor-panel"]')!.classList.contains('dark')).toBe(true);
    expect(view.theme.resolvedColorMode()).toBe('light');
  });

  it('renames through the manifest, and puts back a name left empty', async () => {
    first = ({ url, body }) => {
      if (!url.endsWith('?action=set-manifest')) return undefined;
      current = { ...current, manifest: { ...current.manifest, ...(body['fields'] as object) }, manifestRevision: 'mrev-2' };
      return { json: { draft: current } };
    };
    const view = await atelier('my-theme');
    const name = named<HTMLInputElement>('input', 'Name');
    type(name, ' ');
    await view.settled();
    name.dispatchEvent(new Event('blur'));
    await view.settled();
    expect(name.value).toBe('My Theme');
    type(name, 'Another');
    await view.settled();
    name.dispatchEvent(new Event('blur'));
    view.button('All drafts').click();
    await view.settled();
    expect(asked.find((request) => request.url.endsWith('set-manifest'))?.body).toEqual({ manifestRevision: 'mrev-1', fields: { name: 'Another' } });
  });

  it('sends what is unsaved, kept alive, and clears the preview when the tab goes', async () => {
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    view.fixture.destroy();
    expect(view.theme.setPreview).toHaveBeenLastCalledWith(null);
    await vi.waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].keepalive).toBe(true);
  });

  it('opens another draft when the tab is opened again on it', async () => {
    const view = await atelier('my-theme');
    current = draftDetail({ id: 'other', manifest: { name: 'Other' } });
    view.payload.set({ draftId: 'other' });
    await view.settled();
    expect(named<HTMLInputElement>('input', 'Name').value).toBe('Other');
  });

  it('opens the same draft again when asked twice, from the list or from another draft (#1039)', async () => {
    const other = draftDetail({ id: 'other', manifest: { name: 'Other' } });
    drafts = [...drafts, { ...drafts[0], id: 'other', name: 'Other' }];
    first = ({ method, url }) => (method === 'GET' && url === `${BASE}/other` ? { json: { draft: other } } : undefined);
    const name = () => named<HTMLInputElement>('input', 'Name').value;
    const view = await atelier('my-theme');

    view.button('All drafts').click();
    await view.settled();
    expect(hasNamed('ul', 'Theme drafts')).toBe(true);
    view.payload.set({ draftId: 'my-theme' });
    await view.settled();
    expect(name()).toBe('My Theme');

    view.button('All drafts').click();
    await view.settled();
    view.button('Open Other').click();
    await view.settled();
    expect(name()).toBe('Other');
    view.payload.set({ draftId: 'my-theme' });
    await view.settled();
    expect(name()).toBe('My Theme');

    // Asked for while it is already open, its editor is left as it stands.
    const field = named<HTMLInputElement>('input', 'Name');
    view.payload.set({ draftId: 'my-theme' });
    await view.settled();
    expect(named<HTMLInputElement>('input', 'Name')).toBe(field);
  });

  it('keeps an open draft when it cannot be refreshed', async () => {
    const view = await atelier('my-theme');
    const name = named<HTMLInputElement>('input', 'Name');
    first = ({ url }) => (url === `${BASE}/my-theme` ? { status: 503, json: { error: 'Starting' } } : undefined);
    await TestBed.inject(QueryClient).invalidateQueries({ queryKey: queryKeys.themeDrafts.detail('my-theme') });
    await view.settled();
    expect(named<HTMLInputElement>('input', 'Name')).toBe(name);
  });

  it('says a draft that is gone could not be found, and one it cannot read is not for editing', async () => {
    first = ({ url }) => (url === `${BASE}/lost` ? { status: 404, json: {} } : undefined);
    const lost = await atelier('lost');
    expect(words(lost.element.querySelector('[role="alert"]'))).toBe('That draft could not be found.');
    lost.button('All drafts').click();
    await lost.settled();
    expect(hasNamed('ul', 'Theme drafts')).toBe(true);
    clearBody();
    current = draftDetail({ tokens: null, issues: [{ severity: 'error', message: 'tokens.json is not JSON' }] });
    const broken = await atelier('my-theme');
    expect(words(broken.element)).toContain('This draft’s tokens cannot be read, so there is nothing to edit.');
    expect(words(broken.element)).toContain('tokens.json is not JSON');
  });
});

describe('finding a token', () => {
  it('searches every level, and shows only what the theme sets', async () => {
    const view = await atelier('my-theme');
    type(named('input', 'Search the tokens'), '--qt-card-padding');
    await view.settled();
    expect(view.element.querySelectorAll('qt-token-row').length).toBeGreaterThan(0);
    expect(view.button('Components').disabled).toBe(true);
    const changedOnly = named<HTMLInputElement>('input', 'Changed only');
    type(named('input', 'Search the tokens'), '');
    tick(changedOnly);
    await view.settled();
    expect(words(view.element)).toContain('This theme has changed nothing yet; every token stands at the house default.');
    tick(changedOnly, false);
    await view.settled();
    await commit(view, 'Card, light value', '#aa3344');
    tick(changedOnly);
    await view.settled();
    expect(view.element.querySelectorAll('qt-token-row')).toHaveLength(1);
    expect(words(view.element.querySelector('p.sr-only[aria-live]'))).toBe('1 tokens in 1 sections answer.');
  });

  it('opens and closes every section', async () => {
    const view = await atelier('my-theme');
    view.button('Close all').click();
    await view.settled();
    expect(view.element.querySelectorAll('qt-token-row')).toHaveLength(0);
    expect(view.element.querySelectorAll('details[open]')).toHaveLength(0);
  });

  it('goes to the row the inspector asks for, behind a closed advanced disclosure', async () => {
    const view = await atelier('my-theme');
    const bridge = TestBed.inject(InspectService).editor()!;
    expect(bridge.draftName).toBe('My Theme');
    expect(bridge.goToToken('--no-such-token')).toBe(false);
    expect(bridge.goToToken('--qt-card-padding')).toBe(true);
    await vi.waitFor(async () => {
      await view.settled();
      expect(words(document.activeElement)).toContain('--qt-card-padding');
    });
    view.fixture.destroy();
    expect(TestBed.inject(InspectService).editor()).toBeNull();
  });

  it('sets a choice, previews it, and names it as the source', async () => {
    const view = await atelier('my-theme');
    tick(named('input', 'comfortable'));
    await view.settled();
    expect(view.theme.setPreview.mock.lastCall?.[0]?.choices).toMatchObject({ density: 'comfortable' });
  });
});

describe('a bundled theme', () => {
  it.each([['Earl Grey', earlGrey], ['Madman’s Box', madmansBox]])('opens every section of %s at every level and writes nothing', async (_name, tokens) => {
    current = draftDetail({ tokens: tokens as unknown as ThemeTokensDocument });
    const view = await atelier('my-theme');
    for (const level of ['Essentials', 'Components']) {
      view.button(level).click();
      await view.settled();
      view.button('Open all').click();
      await view.settled();
      expect(view.element.querySelectorAll('qt-token-row').length).toBeGreaterThan(20);
    }
    expect(view.button('Undo').disabled).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(puts()).toEqual([]);
  }, 60_000);
});

describe('the stylesheet in the preview', () => {
  it('keeps the last good custom CSS while the draft has errors, and takes a newer one when it is mended', async () => {
    const styles = { path: 'styles.css', text: 'x', revision: 's1' };
    current = draftDetail({ styles, compiled: { fontFaces: '', icons: '', custom: '/*good*/' } });
    const view = await atelier('my-theme');
    expect(view.theme.css()).toContain('/*good*/');
    const read = async (over: Partial<DraftDetail>) => {
      view.client.setQueryData(queryKeys.themeDrafts.detail('my-theme'), { ...current, ...over });
      await view.settled();
    };
    await read({ compiled: { fontFaces: '', icons: '', custom: '' }, issues: [{ severity: 'error', message: 'broken' }] });
    expect(view.theme.css()).toContain('/*good*/');
    await read({ compiled: { fontFaces: '', icons: '', custom: '/*mended*/' } });
    expect(view.theme.css()).toContain('/*mended*/');
    expect(view.theme.css()).not.toContain('/*good*/');
  });
});

describe('pending CSS', () => {
  /** The Custom CSS section open, with a rule just typed that no pause has handed up yet. */
  async function typing() {
    current = draftDetail({ styles: { path: 'styles.css', text: '', revision: 's1' } });
    const view = await atelier('my-theme');
    named('button', 'Custom CSS', named('nav', 'Sections')).click();
    await view.settled();
    const editor = view.fixture.debugElement.query(By.directive(CodeEditor)).componentInstance as CodeEditor;
    editor.insertAtCursor('.qt-card{}');
    return view;
  }

  it('is saved on the way back to the list', async () => {
    const view = await typing();
    view.button('All drafts').click();
    await view.settled();
    expect(puts().map((request) => request.body)).toEqual([{ stylesRevision: 's1', css: '.qt-card{}' }]);
    expect(hasNamed('ul', 'Theme drafts')).toBe(true);
  });

  it('is saved, kept alive, when the tab goes', async () => {
    const view = await typing();
    view.fixture.destroy();
    await vi.waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]).toMatchObject({ keepalive: true, body: { css: '.qt-card{}' } });
  });

  it('is saved when its section is closed', async () => {
    const view = await typing();
    view.button('Close all').click();
    await saved();
    expect(puts()[0].body).toMatchObject({ css: '.qt-card{}' });
  });
});

describe('primitives', () => {
  beforeEach(() => {
    current = draftDetail({ tokens: { primitives: { ink: { type: 'color', value: '#112233' } }, tokens: { '--theme-card': 'var(--p-ink)' }, choices: {} } });
  });

  it('repaints what follows one, and points a token at one and back', async () => {
    const view = await atelier('my-theme');
    expect(words(view.element)).toContain('The theme’s own named values. Point a token at one with its “Follows” choice, and every token that follows it changes when it does.');
    await commit(view, 'ink, light value', '#445566');
    expect(words(view.row('--theme-card'))).toContain('(#445566)');
    const follows = view.row('--theme-card').querySelector('select')!;
    expect(follows.value).toBe('ink');
    follows.value = '';
    follows.dispatchEvent(new Event('change', { bubbles: true }));
    await view.settled();
    expect(named<HTMLInputElement>('input', 'Card, light value').value).toBe('#445566');
    follows.value = 'ink';
    follows.dispatchEvent(new Event('change', { bubbles: true }));
    await view.settled();
    expect(words(view.row('--theme-card'))).toContain('follows');
  });

  it('adds one, refuses a name that is taken, and renames to a free one', async () => {
    const view = await atelier('my-theme');
    type(named('input', 'Name of the new primitive'), 'brass');
    await view.settled();
    view.element.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await view.settled();
    expect(hasNamed('input', 'Name of primitive brass')).toBe(true);
    const rename = named<HTMLInputElement>('input', 'Name of primitive brass');
    type(rename, 'ink');
    await view.settled();
    expect(rename.getAttribute('aria-invalid')).toBe('true');
    pressKey('Enter', rename);
    await view.settled();
    expect(hasNamed('input', 'Name of primitive brass')).toBe(true);
    type(rename, 'copper');
    pressKey('Enter', rename);
    await view.settled();
    expect(hasNamed('input', 'Name of primitive copper')).toBe(true);
  });

  it('confirms before removing one, names what follows it, and hands that its value', async () => {
    const view = await atelier('my-theme');
    view.button('Remove primitive ink').click();
    await view.settled();
    const dialog = document.querySelector('[role="alertdialog"]')!;
    expect(words(dialog)).toContain('One value follows it; each will be handed its value outright');
    expect(words(dialog)).toContain('Card --theme-card');
    view.button('Remove primitive').click();
    await view.settled();
    expect(words(view.element)).toContain('This theme defines none yet.');
    expect(named<HTMLInputElement>('input', 'Card, light value').value).toBe('#112233');
  });
});

describe('a save that fails', () => {
  const refusing: Answer = ({ method }) => (method === 'PUT' ? { status: 500, json: { error: 'The ink ran dry' } } : undefined);
  const status = (view: Atelier) => words(view.element.querySelector('qt-draft-header [aria-live]'));
  const card = () => named<HTMLInputElement>('input', 'Card, light value');
  const installs = () => asked.filter((request) => request.url.endsWith('?action=install'));

  /** One colour changed, and its save refused. */
  async function refused(): Promise<Atelier> {
    const view = await atelier('my-theme');
    first = refusing;
    await commit(view, 'Card, light value', '#aa3344');
    await vi.waitFor(() => expect(view.toast.error.mock.lastCall?.[0]).toBe('The ink ran dry'), { timeout: 3000 });
    await view.settled();
    return view;
  }

  it('is said in the header, keeps the edit, and Retry sends it', async () => {
    const view = await refused();
    expect(status(view)).not.toContain('All changes saved');
    expect(status(view)).toContain('Could not save');
    expect(card().value).toBe('#aa3344');
    first = () => undefined;
    view.button('Retry').click();
    await vi.waitFor(() => expect(JSON.stringify(current.tokens)).toContain('#aa3344'));
    await view.settled();
    expect(status(view)).toBe('All changes saved');
    expect(hasNamed('button', 'Retry')).toBe(false);
  });

  it('is tried again by itself', async () => {
    const view = await atelier('my-theme');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      first = refusing;
      const field = card();
      type(field, '#aa3344');
      pressKey('Enter', field);
      view.fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(800);
      expect(puts()).toHaveLength(1);
      first = () => undefined;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(puts()).toHaveLength(2);
      expect(JSON.stringify(current.tokens)).toContain('#aa3344');
      expect(view.toast.error).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('holds Install and Export back until the edit is saved', async () => {
    const view = await refused();
    for (const name of ['Install', 'Export draft', 'Export theme']) {
      view.button(name).click();
      await view.settled();
    }
    expect(installs()).toHaveLength(0);
    expect(asked.some((request) => request.url.includes('action=export'))).toBe(false);
    expect(view.toast.success).not.toHaveBeenCalled();
    first = ({ url }) => (url.endsWith('?action=install') ? { status: 422, json: { error: 'No' } } : undefined);
    view.button('Install').click();
    await vi.waitFor(() => expect(installs()).toHaveLength(1));
    expect(JSON.stringify(current.tokens)).toContain('#aa3344');
    expect(asked.indexOf(installs()[0])).toBeGreaterThan(asked.indexOf(puts().at(-1)!));
  });

  it('is asked about before the draft is left', async () => {
    const view = await refused();
    view.button('All drafts').click();
    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    expect(hasNamed('ul', 'Theme drafts')).toBe(false);
    named('button', 'Stay').click();
    await view.settled();
    expect(card().value).toBe('#aa3344');
    view.button('All drafts').click();
    await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
    named('button', 'Discard changes').click();
    await vi.waitFor(() => {
      view.fixture.detectChanges();
      expect(hasNamed('ul', 'Theme drafts')).toBe(true);
    });
  });

  it('is kept, and not taken for a change made elsewhere, when the store of the drafts is frozen', async () => {
    first = ({ method }) => (method === 'PUT' ? { status: 409, json: { error: 'The store is frozen.', code: 'CONFLICT', storeShut: true } } : undefined);
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    await vi.waitFor(() => expect(puts().length).toBeGreaterThan(0), { timeout: 3000 });
    await vi.waitFor(() => expect(view.toast.error.mock.lastCall?.[0]).toBe('The store is frozen.'));
    await view.settled();
    expect(view.toast.warning).not.toHaveBeenCalledWith(expect.stringMatching(CHANGED));
    expect(named<HTMLInputElement>('input', 'Card, light value').value).toBe('#aa3344');
  });

  it('does not overwrite what was written elsewhere in the meantime', async () => {
    const view = await refused();
    current = { ...current, revision: 'outside-1' };
    first = ({ method, body }) => (method === 'PUT' && body['revision'] !== 'outside-1' ? { status: 409, json: { error: 'stale' } } : undefined);
    await view.client.invalidateQueries({ queryKey: queryKeys.themeDrafts.all });
    await view.settled();
    view.button('Retry').click();
    await vi.waitFor(() => expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED)));
    expect(JSON.stringify(current.tokens)).not.toContain('#aa3344');
  });

  it('is not sent once the edit has been undone', async () => {
    const view = await refused();
    first = () => undefined;
    const before = puts().length;
    view.button('Undo').click();
    await view.settled();
    expect(status(view)).toBe('All changes saved');
    expect(puts()).toHaveLength(before);
  });

  it('sends again only the part that failed', async () => {
    const view = await atelier('my-theme');
    first = (request) =>
      request.url.endsWith('set-manifest') ? { json: { draft: (current = { ...current, manifest: { ...current.manifest, name: 'Another' }, manifestRevision: 'mrev-2' }) } } : refusing(request);
    const name = named<HTMLInputElement>('input', 'Name');
    type(name, 'Another');
    await view.settled();
    name.dispatchEvent(new Event('blur'));
    await commit(view, 'Card, light value', '#aa3344');
    await vi.waitFor(() => expect(view.toast.error).toHaveBeenCalled(), { timeout: 3000 });
    await view.settled();
    first = () => undefined;
    view.button('Retry').click();
    await vi.waitFor(() => expect(JSON.stringify(current.tokens)).toContain('#aa3344'));
    expect(asked.filter((request) => request.url.endsWith('set-manifest'))).toHaveLength(1);
    expect(view.toast.warning).not.toHaveBeenCalled();
  });
});

/** A draft on a stand-in server that keeps the real one's revisions: a stale one is refused, and each save makes a new one. */
describe('edits that cross with a save or with another writer', () => {
  type Held = { request: Asked; answer: (status?: number) => void; lose: () => void; writeAndLose: (how: 'error' | 'dropped') => void };
  let held: Held[];
  /** Whether saves wait to be answered. */
  let holding: boolean;
  let made: number;

  const card = () => named<HTMLInputElement>('input', 'Card, light value');
  const status = (view: Atelier) => words(view.element.querySelector('qt-draft-header [aria-live]'));
  const saves = () => asked.filter(({ method, url }) => method === 'PUT' || url.endsWith('set-manifest'));
  const pause = () => new Promise((resolve) => setTimeout(resolve, 900));
  const colours = (value: string): ThemeTokensDocument => ({ primitives: {}, tokens: { '--theme-card': value }, choices: {} });
  const refetch = async (view: Atelier) => {
    await view.client.invalidateQueries({ queryKey: queryKeys.themeDrafts.all });
    await view.settled();
  };

  /** What the server does with a save when it answers it. */
  function perform({ url, body }: Asked): Response {
    const stale = () => new Response(JSON.stringify({ error: 'stale' }), { status: 409, headers: { 'Content-Type': 'application/json' } });
    made += 1;
    if (url.endsWith('set-manifest')) {
      if (body['manifestRevision'] !== current.manifestRevision) return stale();
      current = { ...current, manifest: { ...current.manifest, ...(body['fields'] as object) }, manifestRevision: `m${made}` };
    } else if (body['css'] !== undefined) {
      if (body['stylesRevision'] !== current.styles?.revision) return stale();
      current = { ...current, styles: { path: 'styles.css', text: body['css'] as string, revision: `s${made}` } };
    } else {
      if (body['revision'] !== current.revision) return stale();
      current = { ...current, tokens: body['tokens'] as ThemeTokensDocument, revision: `r${made}` };
    }
    return new Response(JSON.stringify({ draft: current }), { headers: { 'Content-Type': 'application/json' } });
  }

  beforeEach(() => {
    held = [];
    holding = false;
    made = 0;
    current = draftDetail({ tokens: colours('#111111'), manifest: { id: 'my-theme', name: 'My Theme', description: 'Plain', version: '0.1.0' } });
    const ordinary = fetch;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method !== 'PUT' && !url.endsWith('set-manifest')) return ordinary(input, init);
      const request: Asked = { method: init!.method!, url, body: JSON.parse(String(init!.body)), keepalive: init?.keepalive ?? false };
      asked.push(request);
      if (!holding) return perform(request);
      return new Promise<Response>((resolve, reject) => {
        const ailing = (status: number) => resolve(new Response(JSON.stringify({ error: 'The ink ran dry' }), { status }));
        const lose = () => reject(new TypeError('Failed to fetch'));
        held.push({
          request,
          lose,
          writeAndLose: (how) => {
            perform(request);
            if (how === 'error') ailing(500);
            else lose();
          },
          answer: (failing) => (failing ? ailing(failing) : resolve(perform(request))),
        });
      });
    });
  });

  const saveHeld = (count = 1) => vi.waitFor(() => expect(held).toHaveLength(count), { timeout: 3000 });
  const answered = async (view: Atelier, which: number, failing?: number) => {
    held[which].answer(failing);
    await view.settled();
  };

  async function typeIn(view: Atelier, label: 'Name' | 'Description', value: string, leave = true): Promise<void> {
    const field = named<HTMLInputElement | HTMLTextAreaElement>(label === 'Name' ? 'input' : 'textarea', label);
    type(field, value);
    await view.settled();
    if (!leave) return;
    field.dispatchEvent(new Event('blur'));
    await view.settled();
  }

  it('sends nothing for an edit undone before its save goes out', async () => {
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    view.button('Undo').click();
    await view.settled();
    await pause();
    expect(saves()).toHaveLength(0);
    expect(card().value).toBe('#111111');
  });

  it('saves an Undo made while the save of the edit is on its way', async () => {
    const view = await atelier('my-theme');
    holding = true;
    await commit(view, 'Card, light value', '#aa3344');
    await saveHeld();
    view.button('Undo').click();
    await view.settled();
    await answered(view, 0);
    expect(card().value).toBe('#111111');
    await saveHeld(2);
    expect(card().value).toBe('#111111');
    await answered(view, 1);
    expect(current.tokens).toEqual(colours('#111111'));
    expect(card().value).toBe('#111111');
    expect(status(view)).toBe('All changes saved');
    expect(view.toast.warning).not.toHaveBeenCalled();
    await pause();
    expect(saves()).toHaveLength(2);
  });

  it('saves an Undo pressed in the very moment the save of the edit lands', async () => {
    const view = await atelier('my-theme');
    holding = true;
    await commit(view, 'Card, light value', '#aa3344');
    await saveHeld();
    // The answer is taken in before the page is next drawn.
    holding = false;
    held[0].answer();
    view.button('Undo').click();
    await view.settled();
    expect(card().value).toBe('#111111');
    await vi.waitFor(() => expect(current.tokens).toEqual(colours('#111111')), { timeout: 3000 });
    expect(view.toast.warning).not.toHaveBeenCalled();
  });

  it('sends nothing more when an Undo is redone before the save is answered', async () => {
    const view = await atelier('my-theme');
    holding = true;
    await commit(view, 'Card, light value', '#aa3344');
    await saveHeld();
    view.button('Undo').click();
    await view.settled();
    view.button('Redo').click();
    await view.settled();
    await answered(view, 0);
    await pause();
    expect(saves()).toHaveLength(1);
    expect(card().value).toBe('#aa3344');
  });

  it('does not send an undone colour again when the save of it fails', async () => {
    const view = await atelier('my-theme');
    holding = true;
    await commit(view, 'Card, light value', '#aa3344');
    await saveHeld();
    view.button('Undo').click();
    await view.settled();
    await answered(view, 0, 500);
    expect(card().value).toBe('#111111');
    holding = false;
    view.button('Retry').click();
    await view.settled();
    expect(saves().slice(1).map(({ body }) => body['tokens'])).toEqual([colours('#111111')]);
    expect(status(view)).toBe('All changes saved');
  });

  it('saves two steps undone after the first of them was saved', async () => {
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    await vi.waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
    await view.settled();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await commit(view, 'Card, light value', '#bb4455');
    while (!view.button('Undo').disabled) {
      view.button('Undo').click();
      await view.settled();
    }
    await vi.waitFor(() => expect(current.tokens).toEqual(colours('#111111')), { timeout: 3000 });
    await view.settled();
    expect(card().value).toBe('#111111');
    expect(view.toast.warning).not.toHaveBeenCalled();
  });

  it.each([
    ['Name', 'name', 'My Theme'],
    ['Description', 'description', 'Plain'],
  ] as const)('saves a %s put back while the save of it is on its way', async (label, key, original) => {
    const view = await atelier('my-theme');
    holding = true;
    await typeIn(view, label, 'Another');
    await saveHeld();
    await typeIn(view, label, original);
    await answered(view, 0);
    const field = named<HTMLInputElement>(label === 'Name' ? 'input' : 'textarea', label);
    expect(field.value).toBe(original);
    await saveHeld(2);
    await answered(view, 1);
    expect(current.manifest?.[key]).toBe(original);
    expect(field.value).toBe(original);
    expect(view.toast.warning).not.toHaveBeenCalled();
  });

  it('sets aside what was edited while a save was found stale', async () => {
    const view = await atelier('my-theme');
    holding = true;
    await commit(view, 'Card, light value', '#aa3344');
    await saveHeld();
    await commit(view, 'Card, light value', '#bb4455');
    current = { ...current, tokens: colours('#999999'), revision: 'outside' };
    holding = false;
    await answered(view, 0);
    expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED));
    expect(card().value).toBe('#999999');
    await pause();
    expect(saves()).toHaveLength(1);
    expect(current.tokens).toEqual(colours('#999999'));

    // The version taken is the one followed from here on.
    current = { ...current, tokens: colours('#777777'), revision: 'outside-2' };
    await refetch(view);
    expect(card().value).toBe('#777777');
  });

  it('finds out a change that was read before the pending save went out', async () => {
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    current = { ...current, tokens: colours('#999999'), revision: 'outside' };
    await refetch(view);
    expect(card().value).toBe('#aa3344');
    await vi.waitFor(() => expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED)), { timeout: 3000 });
    await view.settled();
    expect(saves().map(({ body }) => body['revision'])).toEqual(['rev-1']);
    expect(current.tokens).toEqual(colours('#999999'));
    expect(card().value).toBe('#999999');
  });

  it('finds out a rename made elsewhere while a name was being typed', async () => {
    const view = await atelier('my-theme');
    await typeIn(view, 'Name', 'Mine', false);
    current = { ...current, manifest: { ...current.manifest, name: 'Theirs' }, manifestRevision: 'outside' };
    await refetch(view);
    await typeIn(view, 'Name', 'Mine too');
    await vi.waitFor(() => expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED)), { timeout: 3000 });
    await view.settled();
    expect(current.manifest?.['name']).toBe('Theirs');
    expect(named<HTMLInputElement>('input', 'Name').value).toBe('Theirs');
  });

  it('saves a name typed while the manifest changed in other things', async () => {
    const view = await atelier('my-theme');
    await typeIn(view, 'Name', 'Mine', false);
    current = { ...current, manifest: { ...current.manifest, version: '0.1.1' }, manifestRevision: 'installed' };
    await refetch(view);
    await typeIn(view, 'Name', 'Mine too');
    await vi.waitFor(() => expect(current.manifest?.['name']).toBe('Mine too'), { timeout: 3000 });
    expect(current.manifest?.['version']).toBe('0.1.1');
    expect(view.toast.warning).not.toHaveBeenCalled();
  });

  it('sends what was edited during a save under the revision that save made', async () => {
    const view = await atelier('my-theme');
    holding = true;
    await commit(view, 'Card, light value', '#aa3344');
    await saveHeld();
    await commit(view, 'Card, light value', '#bb4455');
    await answered(view, 0);
    await saveHeld(2);
    expect(held[1].request.body).toMatchObject({ revision: 'r1', tokens: colours('#bb4455') });
    await answered(view, 1);
    expect(current.tokens).toEqual(colours('#bb4455'));
    expect(view.toast.warning).not.toHaveBeenCalled();
  });

  it('does not write over a stylesheet changed elsewhere, learnt of from the save of a colour', async () => {
    current = { ...current, styles: { path: 'styles.css', text: '', revision: 's0' } };
    const view = await atelier('my-theme');
    named('button', 'Custom CSS', named('nav', 'Sections')).click();
    await view.settled();
    holding = true;
    await commit(view, 'Card, light value', '#aa3344');
    await saveHeld();
    const editor = view.fixture.debugElement.query(By.directive(CodeEditor)).componentInstance as CodeEditor;
    editor.insertAtCursor('.mine{}');
    editor.flush();
    await view.settled();
    current = { ...current, styles: { path: 'styles.css', text: '.theirs{}', revision: 'outside' } };
    holding = false;
    await answered(view, 0);
    await vi.waitFor(() => expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED)), { timeout: 3000 });
    expect(current.styles?.text).toBe('.theirs{}');
    expect(current.tokens).toEqual(colours('#aa3344'));
  });

  describe('when a save is written and its answer lost (#1058)', () => {
    const TWO: ThemeTokensDocument = { primitives: {}, tokens: { '--theme-card': '#aa3344', '--theme-primary': '#bb4455' }, choices: {} };
    const retry = async (view: Atelier) => {
      holding = false;
      view.button('Retry').click();
      await view.settled();
    };
    const lost = async (view: Atelier, which = 0, how: 'error' | 'dropped' = 'dropped') => {
      held[which].writeAndLose(how);
      await view.settled();
      expect(status(view)).toContain('Could not save');
    };

    async function lostColour(how?: 'error' | 'dropped'): Promise<Atelier> {
      const view = await atelier('my-theme');
      holding = true;
      await commit(view, 'Card, light value', '#aa3344');
      await saveHeld();
      await lost(view, 0, how);
      return view;
    }

    it.each(['error', 'dropped'] as const)('sends what was edited since, and blames nobody (%s)', async (how) => {
      const view = await lostColour(how);
      await commit(view, 'Primary, light value', '#bb4455');
      await retry(view);
      expect(current.tokens).toEqual(TWO);
      expect(view.toast.warning).not.toHaveBeenCalled();
      expect(status(view)).toBe('All changes saved');
      expect(card().value).toBe('#aa3344');
      expect(view.button('Undo').disabled).toBe(false);
      await pause();
      expect(saves()).toHaveLength(3);
    });

    it('is settled with nothing more written when nothing was edited since', async () => {
      const view = await lostColour();
      const { revision } = current;
      await retry(view);
      expect(status(view)).toBe('All changes saved');
      expect(view.toast.warning).not.toHaveBeenCalled();
      await pause();
      expect(saves()).toHaveLength(2);
      expect(current.revision).toBe(revision);

      // The version found is the one followed from here on.
      current = { ...current, tokens: colours('#777777'), revision: 'outside' };
      await refetch(view);
      expect(card().value).toBe('#777777');
    });

    it('is found among several that failed', async () => {
      const view = await atelier('my-theme');
      holding = true;
      await commit(view, 'Card, light value', '#aa3344');
      await saveHeld();
      held[0].lose();
      await view.settled();
      await commit(view, 'Primary, light value', '#bb4455');
      await saveHeld(2);
      await lost(view, 1);
      await commit(view, 'Primary, light value', '#cc5566');
      await saveHeld(3);
      held[2].lose();
      // The third was sent under the old revision, as the second was not known to have been written.
      await view.settled();
      await retry(view);
      expect(current.tokens?.tokens).toEqual({ '--theme-card': '#aa3344', '--theme-primary': '#cc5566' });
      expect(view.toast.warning).not.toHaveBeenCalled();
      expect(status(view)).toBe('All changes saved');
    });

    it('still finds out a change made elsewhere after it', async () => {
      const view = await lostColour();
      await commit(view, 'Primary, light value', '#bb4455');
      current = { ...current, tokens: colours('#999999'), revision: 'outside' };
      await retry(view);
      expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED));
      expect(card().value).toBe('#999999');
      await pause();
      expect(current.tokens).toEqual(colours('#999999'));
    });

    it('still finds out a change made elsewhere between the reading and the sending again', async () => {
      const view = await lostColour();
      await commit(view, 'Primary, light value', '#bb4455');
      await saveHeld(2);
      held[1].answer();
      await saveHeld(3);
      expect(held[2].request.body).toMatchObject({ revision: 'r1', tokens: TWO });
      current = { ...current, tokens: colours('#999999'), revision: 'outside' };
      await answered(view, 2);
      expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED));
      expect(current.tokens).toEqual(colours('#999999'));
    });

    it('keeps the edits, and blames nobody, while the draft cannot be read again', async () => {
      const view = await lostColour();
      first = ({ method }) => (method === 'GET' ? { status: 500, json: {} } : undefined);
      await commit(view, 'Primary, light value', '#bb4455');
      await retry(view);
      expect(status(view)).toContain('Could not save');
      expect(view.toast.error).toHaveBeenCalledTimes(1);
      first = () => undefined;
      await retry(view);
      expect(current.tokens).toEqual(TWO);
      expect(view.toast.warning).not.toHaveBeenCalled();
    });

    it('is known again after the edit was undone and another made', async () => {
      const view = await lostColour();
      view.button('Undo').click();
      await view.settled();
      holding = false;
      await commit(view, 'Card, light value', '#cc5566');
      await vi.waitFor(() => expect(current.tokens).toEqual(colours('#cc5566')), { timeout: 3000 });
      await view.settled();
      expect(view.toast.warning).not.toHaveBeenCalled();
    });

    it('does not pass over a description changed elsewhere after the save of a name', async () => {
      const view = await atelier('my-theme');
      holding = true;
      await typeIn(view, 'Name', 'Another');
      await saveHeld();
      await lost(view);
      current = { ...current, manifest: { ...current.manifest, description: 'Theirs' }, manifestRevision: 'outside' };
      await retry(view);
      expect(view.toast.warning).toHaveBeenCalledWith(expect.stringMatching(CHANGED));
      expect(current.manifest?.['description']).toBe('Theirs');
    });

    it('puts back a name undone since, with the description that was kept', async () => {
      const view = await atelier('my-theme');
      holding = true;
      await typeIn(view, 'Name', 'Another');
      await typeIn(view, 'Description', 'Fancy');
      await saveHeld();
      await lost(view);
      await typeIn(view, 'Name', 'My Theme');
      await retry(view);
      expect(current.manifest).toMatchObject({ name: 'My Theme', description: 'Fancy' });
      expect(view.toast.warning).not.toHaveBeenCalled();
      expect(status(view)).toBe('All changes saved');
    });

    it('saves a stylesheet typed in since, and leaves the edits of other parts alone', async () => {
      current = { ...current, styles: { path: 'styles.css', text: '', revision: 's0' } };
      const view = await atelier('my-theme');
      named('button', 'Custom CSS', named('nav', 'Sections')).click();
      await view.settled();
      holding = true;
      const editor = view.fixture.debugElement.query(By.directive(CodeEditor)).componentInstance as CodeEditor;
      const typeCss = async (css: string) => {
        editor.insertAtCursor(css);
        editor.flush();
        await view.settled();
      };
      await typeCss('.one{}');
      await saveHeld();
      await lost(view);
      await typeCss('.two{}');
      await commit(view, 'Card, light value', '#aa3344');
      await typeIn(view, 'Name', 'Another');
      await retry(view);
      expect(current.styles?.text).toContain('.one{}');
      expect(current.styles?.text).toContain('.two{}');
      expect(current.tokens).toEqual(colours('#aa3344'));
      expect(current.manifest?.['name']).toBe('Another');
      expect(view.toast.warning).not.toHaveBeenCalled();
      expect(status(view)).toBe('All changes saved');
    });
  });

  it('does not offer to undo across a version taken from elsewhere', async () => {
    const view = await atelier('my-theme');
    await commit(view, 'Card, light value', '#aa3344');
    await vi.waitFor(() => expect(saves()).toHaveLength(1), { timeout: 3000 });
    await view.settled();
    expect(view.button('Undo').disabled).toBe(false);
    current = { ...current, tokens: colours('#999999'), revision: 'outside' };
    await refetch(view);
    expect(card().value).toBe('#999999');
    expect(view.button('Undo').disabled).toBe(true);
  });
});

describe('install and export', () => {
  it('wait while the draft has errors, which are listed', async () => {
    current = draftDetail({ issues: [{ severity: 'error', message: 'A token is wrong' }, { severity: 'warning', message: 'A token is odd' }] });
    const view = await atelier('my-theme');
    for (const name of ['Install', 'Export draft', 'Export theme']) expect(view.button(name).disabled).toBe(true);
    const list = document.getElementById(view.button('Install').getAttribute('aria-describedby')!)!;
    expect(words(list)).toBe('Install and export wait until these are mended:A token is wrong Ask Calliope');
    expect(words(view.element)).toContain('1 error, 1 warning at the last save; 0 contrast pairs fall short in light.');
  });

  it('installs, says what was converted, and offers to wear it', async () => {
    first = ({ url }) =>
      url.endsWith('?action=install')
        ? { json: { result: { themeId: 'my-theme', version: '0.1.0', draftVersion: '0.1.1', conversion: { converted: { 'a.png': 'a.webp' } }, fontConversion: { 'b.ttf': 'b.woff2', 'c.ttf': 'c.woff2' }, leftOut: ['old.png'] } } }
        : undefined;
    const view = await atelier('my-theme');
    view.button('Install').click();
    await view.settled();
    expect(words(view.element.querySelector('.qt-alert-success p'))).toBe(
      'Installed as version 0.1.0, with 1 image converted to WebP and 2 fonts converted to WOFF2. The draft carries on at 0.1.1, keeping its originals. Left out as unused: old.png.',
    );
    expect(view.theme.refreshThemes).toHaveBeenCalled();
    view.button('Wear it now').click();
    await view.settled();
    expect(view.theme.setTheme).toHaveBeenCalledWith('my-theme');
  });

  it('lists why an install was refused', async () => {
    first = ({ url }) => (url.endsWith('?action=install') ? { status: 422, json: { error: 'No', details: { errors: ['an image will not convert'] } } } : undefined);
    const view = await atelier('my-theme');
    view.button('Install').click();
    await view.settled();
    expect(words(view.element.querySelector('[role="alert"]'))).toBe('The install was refused:an image will not convert');
  });

  it('exports each form under the server’s name, and says when it could not', async () => {
    first = ({ url }) =>
      url.endsWith('action=export&form=draft') ? new Response('zip', { headers: { 'Content-Disposition': 'attachment; filename="my-theme-0.1.0-draft.qtap-theme"' } }) : undefined;
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} }));
    const view = await atelier('my-theme');
    view.button('Export draft').click();
    await vi.waitFor(() => expect(saved).toEqual(['my-theme-0.1.0-draft.qtap-theme']));
    await view.settled();
    first = ({ url }) => (url.includes('action=export') ? { status: 500, json: {} } : undefined);
    view.button('Export theme').click();
    await view.settled();
    expect(view.toast.error).toHaveBeenCalledWith('The atelier could not export the theme.');
  });
});
