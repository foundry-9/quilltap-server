import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import type { LexicalEditor } from 'lexical';

import { EMOJI_PROFILE } from '@/lib/char-insert/profiles/emoji';
import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode';
import type { CharProfile } from '@/lib/char-insert/types';

import emojiDataset from '../../../../../public/emoji/emoji-index.v2.json';
import unicodeDataset from '../../../../../public/unicode/unicode-index.v1.json';
import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { mountTypeaheadEditor } from '../typeahead/spec-harness';
import { CharPickerPanel } from './char-picker-panel';

/** The dataset's own characters, found by lookup so no invisible code point is transcribed. */
const emojiOf = (alias: string) =>
  (emojiDataset.emoji as { c: string; s: string[] }[]).find((entry) => entry.s.includes(alias))!.c;
const TADA = emojiOf('tada');
const SMILE = emojiOf('smile');
const THUMBSUP = emojiOf('thumbsup');
const VS16 = '\uFE0F';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharPickerPanel],
  template: `
    <button #toggle type="button" data-testid="toggle">Ω</button>
    <button type="button" data-testid="elsewhere">elsewhere</button>
    @if (open()) {
      <qt-char-picker-panel
        [profile]="profile()"
        [editor]="editor()"
        [toggle]="toggle"
        (picked)="picks.push($event)"
        (closed)="close()"
      />
    }
  `,
})
class Host {
  readonly profile = signal<CharProfile>(EMOJI_PROFILE);
  readonly editor = signal<LexicalEditor | null>(null);
  readonly open = signal(true);
  readonly picks: string[] = [];
  closes = 0;

  close(): void {
    this.closes += 1;
  }
}

describe('qt-char-picker-panel', () => {
  let fixture: ComponentFixture<Host>;
  let datasetFetches = 0;

  beforeEach(() => {
    window.localStorage.clear();
    EMOJI_PROFILE.loader.resetForTests();
    UNICODE_PROFILE.loader.resetForTests();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    clearBody();
  });

  async function open(profile: CharProfile, { datasetFails = false } = {}): Promise<Host> {
    datasetFetches = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const payload = String(input).includes('emoji-index.v2.json')
          ? emojiDataset
          : String(input).includes('unicode-index.v1.json')
            ? unicodeDataset
            : null;
        if (!payload) return jsonResponse({}, 404);
        datasetFetches += 1;
        return datasetFails ? jsonResponse({ error: 'nope' }, 500) : jsonResponse(payload);
      }),
    );
    if (datasetFails) vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    ({ fixture } = mount(Host));
    fixture.componentInstance.profile.set(profile);
    await settle(fixture);
    // The panel's own fetch: one promise for everyone who asks.
    await profile.loader.load();
    await settle(fixture);
    return fixture.componentInstance;
  }

  const el = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector);
  const cells = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.qt-emoji-picker-cell'));
  const headers = () =>
    Array.from(document.querySelectorAll<HTMLElement>('.qt-emoji-picker-group-header')).map((node) => node.textContent!.trim());
  const searchField = () => el<HTMLInputElement>('.qt-emoji-picker-search')!;

  async function type(value: string): Promise<void> {
    const search = searchField();
    search.value = value;
    search.dispatchEvent(new Event('input'));
    await settle(fixture);
  }

  it('draws the surface React draws, hung above its place', async () => {
    await open(EMOJI_PROFILE);

    const panel = el('qt-char-picker-panel')!;
    expect(panel.className).toBe('absolute bottom-full left-0 z-50 mb-1');
    expect(panel.firstElementChild!.className).toBe('qt-popover qt-emoji-picker');
    expect(searchField().placeholder).toBe(EMOJI_PROFILE.ui.searchPlaceholder);
    expect(searchField().getAttribute('aria-label')).toBe(EMOJI_PROFILE.ui.searchAriaLabel);
    const grid = el('.qt-emoji-picker-grid')!;
    expect(grid.getAttribute('role')).toBe('grid');
    expect(grid.getAttribute('aria-label')).toBe(EMOJI_PROFILE.ui.gridLabel);
  });

  it('opens with the search field focused', async () => {
    await open(EMOJI_PROFILE);

    expect(document.activeElement).toBe(searchField());
  });

  it('fetches the dataset on open and groups the grid by the dataset`s own categories', async () => {
    await open(EMOJI_PROFILE);

    expect(datasetFetches).toBe(1);
    expect(headers().slice(0, 3)).toEqual(['Smileys & Emotion', 'People & Body', 'Animals & Nature']);
    expect(cells().length).toBeGreaterThan(1_800);
  });

  it('says it is loading until the dataset lands', async () => {
    let release: (response: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (release = resolve))),
    );
    ({ fixture } = mount(Host));
    await settle(fixture);
    expect(el('.qt-emoji-picker-message')!.textContent!.trim()).toBe(EMOJI_PROFILE.ui.loadingLabel);

    release(jsonResponse(emojiDataset));
    await EMOJI_PROFILE.loader.load();
    await settle(fixture);
    expect(el('.qt-emoji-picker-message')).toBeNull();
    expect(cells().length).toBeGreaterThan(0);
  });

  it('labels every cell with the dataset`s name, for screen readers', async () => {
    await open(EMOJI_PROFILE);

    const first = cells()[0];
    expect(first.getAttribute('role')).toBe('gridcell');
    expect(first.getAttribute('aria-label')).toBe('grinning face');
    expect(first.getAttribute('title')).toBe('grinning face');
    expect(first.textContent!.trim()).toBe('😀');
  });

  it('searches through the same engine and shows one Results section', async () => {
    await open(EMOJI_PROFILE);

    await type('tada');

    expect(headers()).toEqual(['Results']);
    expect(cells()[0].textContent!.trim()).toBe(TADA);
  });

  it('resolves a code point in the search field (Unicode only)', async () => {
    await open(UNICODE_PROFILE);

    await type('u+2192');

    expect(headers()).toEqual(['Results']);
    expect(cells()[0].getAttribute('aria-label')).toBe('rightwards arrow');
  });

  it('shows the profile`s empty label when nothing matches', async () => {
    await open(EMOJI_PROFILE);

    await type('definitelynotanemoji');

    expect(el('.qt-emoji-picker-message')!.textContent!.trim()).toBe(EMOJI_PROFILE.ui.emptyLabel);
  });

  it('shows the profile`s failure label when the dataset cannot be fetched', async () => {
    await open(EMOJI_PROFILE, { datasetFails: true });

    expect(el('.qt-emoji-picker-message')!.textContent!.trim()).toBe(EMOJI_PROFILE.ui.failedLabel);
    expect(cells()).toHaveLength(0);
  });

  describe('Recently used', () => {
    const recentCells = () =>
      Array.from(document.querySelectorAll('[role="rowgroup"]')[0].querySelectorAll('.qt-emoji-picker-cell')).map((cell) =>
        cell.textContent!.trim(),
      );

    it('leads the grid, from this profile`s list only', async () => {
      window.localStorage.setItem(EMOJI_PROFILE.recentsStorageKey, JSON.stringify([TADA]));
      window.localStorage.setItem(UNICODE_PROFILE.recentsStorageKey, JSON.stringify(['→']));

      await open(EMOJI_PROFILE);

      expect(headers()[0]).toBe('Recently used');
      expect(recentCells()).toEqual([TADA]);
    });

    it('shows a recent saved with the trailing U+FE0F the dataset has dropped', async () => {
      expect(THUMBSUP.endsWith(VS16)).toBe(false);
      window.localStorage.setItem(EMOJI_PROFILE.recentsStorageKey, JSON.stringify([`${THUMBSUP}${VS16}`, SMILE]));

      await open(EMOJI_PROFILE);

      expect(recentCells()).toEqual([THUMBSUP, SMILE]);
    });

    it('shows the emoji once when both spellings were saved', async () => {
      window.localStorage.setItem(
        EMOJI_PROFILE.recentsStorageKey,
        JSON.stringify([`${THUMBSUP}${VS16}`, THUMBSUP, SMILE]),
      );

      await open(EMOJI_PROFILE);

      expect(recentCells()).toEqual([THUMBSUP, SMILE]);
    });

    it('drops a recent the dataset does not have', async () => {
      window.localStorage.setItem(EMOJI_PROFILE.recentsStorageKey, JSON.stringify(['not-an-emoji', SMILE]));

      await open(EMOJI_PROFILE);

      expect(recentCells()).toEqual([SMILE]);
    });
  });

  it('announces the pick and asks to close on a click, keeping the editor`s selection', async () => {
    const host = await open(EMOJI_PROFILE);
    await type('tada');

    const cell = cells()[0];
    const mousedown = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    cell.dispatchEvent(mousedown);
    cell.click();

    // The press is prevented so the editor keeps its caret.
    expect(mousedown.defaultPrevented).toBe(true);
    expect(host.picks).toEqual([TADA]);
    expect(host.closes).toBe(1);
  });

  it('inserts the pick at the caret of the editor it is given, and remembers it', async () => {
    const host = await open(EMOJI_PROFILE);
    const editor = mountTypeaheadEditor(() => [], 'configured');
    editor.seed('hello ');
    host.editor.set(editor.editor);
    await type('tada');

    cells()[0].click();
    await settle(fixture);

    expect(editor.text()).toBe(`hello ${TADA}`);
    expect(JSON.parse(window.localStorage.getItem(EMOJI_PROFILE.recentsStorageKey)!)).toEqual([TADA]);
    editor.destroy();
  });

  it('commits the first result on Enter in the search field', async () => {
    const host = await open(EMOJI_PROFILE);
    await type('tada');

    const event = pressKey('Enter', searchField());

    expect(event.defaultPrevented).toBe(true);
    expect(host.picks).toEqual([TADA]);
    expect(host.closes).toBe(1);
  });

  it('walks the grid with the arrows and steps back up to the search field', async () => {
    await open(EMOJI_PROFILE);
    await type('face');

    pressKey('ArrowDown', searchField());
    await settle(fixture);
    expect(document.activeElement).toBe(cells()[0]);

    pressKey('ArrowRight', cells()[0]);
    await settle(fixture);
    expect(document.activeElement).toBe(cells()[1]);

    // Eight columns: ArrowDown from cell 1 lands on cell 9.
    pressKey('ArrowDown', cells()[1]);
    await settle(fixture);
    expect(document.activeElement).toBe(cells()[9]);

    pressKey('End', cells()[9]);
    await settle(fixture);
    expect(document.activeElement).toBe(cells()[cells().length - 1]);

    pressKey('Home', cells()[cells().length - 1]);
    await settle(fixture);
    expect(document.activeElement).toBe(cells()[0]);

    // Up off the top row returns to the search field rather than trapping
    // the keyboard in the grid.
    pressKey('ArrowUp', cells()[1]);
    await settle(fixture);
    expect(document.activeElement).toBe(searchField());
  });

  it('carries one tab stop for the whole grid (roving tabindex)', async () => {
    await open(EMOJI_PROFILE);
    await type('face');

    const tabbable = cells().filter((cell) => cell.tabIndex === 0);
    expect(tabbable).toHaveLength(1);
    expect(tabbable[0]).toBe(cells()[0]);

    cells()[3].focus();
    await settle(fixture);
    expect(cells().filter((cell) => cell.tabIndex === 0)).toEqual([cells()[3]]);
  });

  it('asks to close on a press outside itself, and on Escape', async () => {
    const host = await open(EMOJI_PROFILE);

    el('[data-testid="elsewhere"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(host.closes).toBe(1);

    pressKey('Escape', searchField());
    expect(host.closes).toBe(2);
  });

  it('leaves a press on its own button to the button, and one inside itself alone', async () => {
    const host = await open(EMOJI_PROFILE);

    el('[data-testid="toggle"]')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    searchField().dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));

    expect(host.closes).toBe(0);
  });
});
