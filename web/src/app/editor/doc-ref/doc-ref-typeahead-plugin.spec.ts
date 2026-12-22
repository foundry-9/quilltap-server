import { signal } from '@angular/core';

import type { DocReferenceCandidate } from '@/lib/doc-references/search';

import { clearBody } from '../../testing/dom';
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness';
import { DOC_REFERENCE_TAG, docRefTypeaheadPlugin, type DocReferenceSource } from './doc-ref-typeahead-plugin';

/**
 * The `#` document menu against a real ProseMirror editor: React's cases
 * (`DocReferenceTypeaheadPlugin.test.tsx`), same shelves, same keystrokes,
 * same expected text. Where a trigger starts is pinned in
 * `lib/doc-references/`; this is about the wiring.
 */

const SHELVES: DocReferenceCandidate[] = [
  { mountPointId: 'mp-1', mountPointName: 'Novel Drafts', fileId: 'f-1', linkId: 'l-1', fileName: '01-opening.md', relativePath: 'scenes/01-opening.md', uri: 'qtap://Novel%20Drafts/scenes/01-opening.md' },
  { mountPointId: 'mp-1', mountPointName: 'Novel Drafts', fileId: 'f-2', linkId: 'l-2', fileName: '02-scene (old).md', relativePath: 'scenes/02-scene (old).md', uri: 'qtap://Novel%20Drafts/scenes/02-scene%20(old).md' },
  { mountPointId: 'mp-2', mountPointName: 'Research', fileId: 'f-3', linkId: 'l-3', fileName: 'outline.md', relativePath: 'outline.md', uri: 'qtap://Research/outline.md' },
];

const LISTBOX_ID = 'qt-doc-reference-typeahead-listbox';

type Catalogue = 'answers' | 'never' | 'fails';

describe('docRefTypeaheadPlugin', () => {
  let harness: TypeaheadHarness | undefined;
  /** Every `search` the plugin made, `[term, limit]`. */
  let searches: [string, number][] = [];

  afterEach(() => {
    harness?.destroy();
    harness = undefined;
    clearBody();
  });

  function mount(options: { catalogue?: Catalogue; off?: boolean } = {}): TypeaheadHarness {
    const catalogue = options.catalogue ?? 'answers';
    const term = signal('');
    searches = [];
    // The server's matching, near enough: a case-insensitive substring of the path.
    const source: DocReferenceSource = {
      search: (next, limit) => {
        if (next) searches.push([next, limit]);
        term.set(next);
      },
      results: () =>
        catalogue === 'answers' && term()
          ? SHELVES.filter((doc) => doc.relativePath.toLowerCase().includes(term().toLowerCase()))
          : undefined,
      isPending: () => catalogue === 'never' || !term(),
      isFetching: () => catalogue === 'never' && term().length > 0,
      isError: () => catalogue === 'fails' && term().length > 0,
    };
    harness = mountTypeaheadEditor((injector) => [docRefTypeaheadPlugin({ source: () => (options.off ? null : source), injector })]);
    return harness;
  }

  /** Long enough for the debounce and the render that follows. */
  async function settle(h: TypeaheadHarness): Promise<void> {
    await h.settle();
    await new Promise((resolve) => setTimeout(resolve, 150));
    await h.settle();
  }

  async function openMenu(h: TypeaheadHarness, text: string): Promise<void> {
    h.seed(text);
    await settle(h);
  }

  const menuMessage = (h: TypeaheadHarness) => h.menu()?.querySelector('.qt-typeahead-empty')?.textContent?.trim() ?? null;

  /** The line as its parts: text as it is, a chip as `ref:<uri>`. */
  function describeLine(h: TypeaheadHarness): string[] {
    const parts: string[] = [];
    h.view.state.doc.firstChild!.forEach((node) => {
      parts.push(node.type.name === 'doc_ref' ? `ref:${node.attrs['uri']}` : (node.text ?? node.type.name));
    });
    return parts;
  }

  describe('the menu', () => {
    it('opens on a typed fragment and lists the matching documents', async () => {
      const h = mount();
      await openMenu(h, 'Read #scen');

      expect(searches).toEqual([['scen', 12]]);
      expect(h.menuRows()).toEqual(['scenes/01-opening.md', 'scenes/02-scene (old).md']);
      // The store rides as the row's detail, and a file icon leads it.
      const row = h.menu()!.querySelector('[role="option"]')!;
      expect(row.querySelector('.qt-typeahead-option-detail')!.textContent!.trim()).toBe('Novel Drafts');
      expect(row.querySelector('.qt-typeahead-option-glyph .qt-icon')!.getAttribute('data-icon')).toBe('file');
    });

    it('is the wider documents menu, a listbox the editable points at', async () => {
      const h = mount();
      await openMenu(h, '#scen');

      expect(h.menu()!.id).toBe(LISTBOX_ID);
      expect(h.menu()!.classList.contains('qt-typeahead-menu-documents')).toBe(true);
      expect(h.view.dom.getAttribute('aria-controls')).toBe(LISTBOX_ID);
      expect(h.view.dom.getAttribute('aria-expanded')).toBe('true');
      expect(h.view.dom.getAttribute('aria-activedescendant')).toBe(h.menu()!.querySelector('[role="option"]')!.id);
    });

    it('narrows as the writer types', async () => {
      const h = mount();
      await openMenu(h, '#scen');
      h.type('es/01');
      await settle(h);

      expect(h.menuRows()).toEqual(['scenes/01-opening.md']);
    });

    it('asks once typing has paused, not at every keystroke', async () => {
      const h = mount();
      h.seed('');
      h.type('#sc');
      await h.settle();
      h.type('en');
      await h.settle();
      expect(searches).toEqual([]);

      await settle(h);
      expect(searches).toEqual([['scen', 12]]);
    });

    it('says so when nothing matches, and lets Enter through', async () => {
      const h = mount();
      await openMenu(h, '#zzz');

      expect(h.menuRows()).toEqual([]);
      expect(menuMessage(h)).toBe('No such document upon the shelves');
      // Nothing to pick: Enter is the editor's (a send, in the composer).
      expect(h.press('Enter').handled).toBe(false);
      expect(describeLine(h)).toEqual(['#zzz']);
    });

    for (const text of ['# Chapter One', '#', '# ', '## Part', 'C#', 'issue#4', 'tagged #scen and on']) {
      it(`stays shut and asks nothing for ${JSON.stringify(text)}`, async () => {
        const h = mount();
        await openMenu(h, text);

        expect(h.menuRows()).toBeNull();
        expect(searches).toEqual([]);
      });
    }

    it('stays shut against the run before it, as within one', async () => {
      const h = mount();
      h.seedAfterBoldRun('issue', '#scen');
      await settle(h);

      expect(h.menuRows()).toBeNull();
      expect(searches).toEqual([]);
    });

    it('stays shut in a code block', async () => {
      const h = mount();
      h.seedCodeBlock('#scen');
      await settle(h);

      expect(h.menuRows()).toBeNull();
    });

    it('is inert without a source (the setting off)', async () => {
      const h = mount({ off: true });
      await openMenu(h, '#scen');

      expect(h.menuRows()).toBeNull();
      expect(searches).toEqual([]);
      expect(h.text()).toBe('#scen');
      expect(h.press('Enter').handled).toBe(false);
    });

    it('stops asking once the menu has closed', async () => {
      const h = mount();
      const asked: string[] = [];
      await openMenu(h, '#scen');
      h.seed('nothing here');
      await settle(h);
      h.seed('#out');
      // Before the pause is over, the list of the earlier `#` is not offered.
      await h.settle();
      asked.push(...(h.menuRows() ?? ['closed']));

      expect(asked).toEqual([]);
      await settle(h);
      expect(h.menuRows()).toEqual(['outline.md']);
    });
  });

  describe('while the catalogue has not answered', () => {
    it('says it is consulting the catalogue before the pause is over, and holds Enter and Tab', async () => {
      const h = mount();
      h.seed('#scen');
      await h.settle();

      expect(menuMessage(h)).toBe('Consulting the catalogue\u2026');
      expect(h.press('Enter').handled).toBe(true);
      expect(h.press('Tab').handled).toBe(true);
      expect(h.text()).toBe('#scen');
    });

    it('goes on saying so, and holding, while the first answer is on its way', async () => {
      const h = mount({ catalogue: 'never' });
      await openMenu(h, '#scen');

      expect(menuMessage(h)).toBe('Consulting the catalogue\u2026');
      expect(h.press('Enter').handled).toBe(true);

      h.press('Escape');
      expect(h.menuRows()).toBeNull();
      expect(h.press('Enter').handled).toBe(false);
    });

    it('says so when the catalogue cannot be reached, and lets Enter through', async () => {
      const h = mount({ catalogue: 'fails' });
      await openMenu(h, '#scen');

      expect(menuMessage(h)).toBe('The catalogue could not be reached');
      expect(h.press('Enter').handled).toBe(false);
    });
  });

  describe('a pick', () => {
    it('Enter replaces the fragment with a chip and a space', async () => {
      const h = mount();
      await openMenu(h, 'Read #scen');

      expect(h.press('Enter').handled).toBe(true);

      expect(describeLine(h)).toEqual(['Read ', 'ref:qtap://Novel%20Drafts/scenes/01-opening.md', ' ']);
      expect(h.text()).toBe('Read #[scenes/01-opening.md](qtap://Novel%20Drafts/scenes/01-opening.md) ');
      expect(h.menuRows()).toBeNull();
    });

    it('carries the store and the path on the chip', async () => {
      const h = mount();
      await openMenu(h, '#outl');
      h.press('Enter');

      expect(h.view.state.doc.firstChild!.firstChild!.attrs).toEqual({
        uri: 'qtap://Research/outline.md',
        displayName: 'outline.md',
        mountPointId: 'mp-2',
        path: 'outline.md',
      });
    });

    it('leaves the caret after the space, ready for the next word', async () => {
      const h = mount();
      await openMenu(h, '#outl');
      h.press('Enter');
      h.type('is the plan');

      expect(describeLine(h)).toEqual(['ref:qtap://Research/outline.md', ' is the plan']);
    });

    it('Tab picks as Enter does, and so does a press on a row', async () => {
      const h = mount();
      await openMenu(h, '#outl');
      expect(h.press('Tab').handled).toBe(true);
      expect(describeLine(h)[0]).toBe('ref:qtap://Research/outline.md');

      await openMenu(h, '#scen');
      h.menu()!
        .querySelectorAll('[role="option"]')[1]
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      expect(describeLine(h)[0]).toBe('ref:qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md');
    });

    it('takes the row the arrow keys moved to', async () => {
      const h = mount();
      await openMenu(h, '#scen');
      h.press('ArrowDown');
      h.press('Enter');

      // Parentheses in the path are encoded, or they would end the Markdown link.
      expect(describeLine(h)[0]).toBe('ref:qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md');
      expect(h.text()).toBe('#[scenes/02-scene (old).md](qtap://Novel%20Drafts/scenes/02-scene%20%28old%29.md) ');
    });

    it('is one undo: the chip goes and the typed fragment comes back', async () => {
      const h = mount();
      h.seed('Read ');
      h.type('#scen');
      await settle(h);
      const tags: unknown[] = [];
      h.view.setProps({
        dispatchTransaction: (tr) => {
          tags.push(tr.getMeta(DOC_REFERENCE_TAG));
          h.view.updateState(h.view.state.apply(tr));
        },
      });
      h.press('Enter');
      expect(describeLine(h).some((part) => part.startsWith('ref:'))).toBe(true);
      expect(tags).toContain(true);

      h.undo();
      expect(h.text()).toBe('Read #scen');
    });
  });

  describe('Escape', () => {
    it('closes the menu and leaves the text as typed', async () => {
      const h = mount();
      await openMenu(h, '#scen');

      expect(h.press('Escape').handled).toBe(true);
      expect(h.menuRows()).toBeNull();
      expect(h.text()).toBe('#scen');
    });
  });
});
