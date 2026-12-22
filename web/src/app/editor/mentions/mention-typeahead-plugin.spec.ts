import { signal } from '@angular/core';

import type { MentionCandidate } from '@/lib/mentions/mention-typeahead';

import { clearBody } from '../../testing/dom';
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness';
import type { MentionCharacterSource } from './mention-source';
import { mentionTypeaheadPlugin } from './mention-typeahead-plugin';

/**
 * The composer's `@` typeahead against a real ProseMirror editor: React's
 * cases (`MentionTypeaheadPlugin.test.tsx`), same cast, same keystrokes, same
 * expected text. The match rules and the keep-or-strip verdict are pinned in
 * `lib/mentions/`; this is about the wiring.
 */

const CHARACTERS: MentionCandidate[] = [
  { id: 'c-aris', name: 'Aristarchus', title: 'the astronomer' },
  { id: 'c-arab', name: 'Arabella' },
  { id: 'c-barn', name: 'Barnaby' },
  { id: 'c-jean', name: 'Jean-Luc' },
];

const LISTBOX_ID = 'qt-mention-typeahead-listbox';

type Register = 'answers' | 'never' | 'fails';

describe('mentionTypeaheadPlugin', () => {
  let harness: TypeaheadHarness | undefined;
  /** Every `setActive` the plugin made. */
  let activations: boolean[] = [];

  afterEach(() => {
    harness?.destroy();
    harness = undefined;
    clearBody();
  });

  function mount(options: { priority?: string[]; register?: Register; source?: 'none' } = {}): TypeaheadHarness {
    const register = options.register ?? 'answers';
    const active = signal(false);
    activations = [];
    // Like the query behind the real source: nothing until a trigger asks.
    const source: MentionCharacterSource = {
      characters: () => (register === 'answers' && active() ? CHARACTERS : undefined),
      isPending: () => register === 'never' || !active(),
      isError: () => register === 'fails' && active(),
      setActive: (next) => {
        activations.push(next);
        active.set(next);
      },
    };
    const priority = signal(options.priority ?? []);
    harness = mountTypeaheadEditor((injector) => [
      mentionTypeaheadPlugin({
        source: () => (options.source === 'none' ? null : source),
        priorityCharacterIds: priority,
        injector,
      }),
    ]);
    return harness;
  }

  async function openMenu(h: TypeaheadHarness, ...lines: string[]): Promise<void> {
    h.seedLines(...lines);
    await h.settle();
  }

  const menuMessage = (h: TypeaheadHarness) => h.menu()?.querySelector('.qt-typeahead-empty')?.textContent?.trim() ?? null;

  describe('the menu', () => {
    it('does not stay open, orphaned, when the trigger is cleared at once (bug 250)', async () => {
      const h = mount();
      await h.settle();
      h.seed('hello @ar');
      h.seed('');
      await h.settle();

      expect(h.text()).toBe('');
      expect(document.getElementById(LISTBOX_ID)).toBeNull();
      expect(h.menuRows()).toBeNull();
    });

    it('opens on a bare @ with every character', async () => {
      const h = mount();
      await openMenu(h, 'hello @');

      expect(h.menuRows()).toHaveLength(CHARACTERS.length);
    });

    it('narrows as the writer types', async () => {
      const h = mount();
      await openMenu(h, 'hello @ar');

      expect(h.menuRows()).toEqual(['Arabella', 'Aristarchus']);
    });

    it('puts the chat cast first', async () => {
      const h = mount({ priority: ['c-aris'] });
      await openMenu(h, '@ar');

      expect(h.menuRows()![0]).toBe('Aristarchus');
    });

    it('stays shut inside an email address', async () => {
      const h = mount();
      await openMenu(h, 'mail name@ar');

      expect(h.menuRows()).toBeNull();
    });

    it('stays shut against the run before it, as within one', async () => {
      const h = mount();
      h.seedAfterBoldRun('name', '@ar');
      await h.settle();

      expect(h.menuRows()).toBeNull();
    });

    it('shows the glyph, and the cast or title detail, on each row', async () => {
      const h = mount({ priority: ['c-arab'] });
      await openMenu(h, 'hello @ar');

      const rows = Array.from(h.menu()!.querySelectorAll('[role="option"]'));
      expect(rows.map((row) => row.querySelector('.qt-typeahead-option-glyph')?.textContent?.trim())).toEqual(['@', '@']);
      expect(rows.map((row) => row.querySelector('.qt-typeahead-option-detail')?.textContent?.trim())).toEqual([
        'in this chat',
        'the astronomer',
      ]);
    });

    it('is a listbox the editable points at while it is open', async () => {
      const h = mount();
      await openMenu(h, 'hello @ar');

      expect(h.menu()!.id).toBe(LISTBOX_ID);
      expect(h.menu()!.getAttribute('role')).toBe('listbox');
      expect(h.view.dom.getAttribute('aria-controls')).toBe(LISTBOX_ID);
      expect(h.view.dom.getAttribute('aria-expanded')).toBe('true');
      expect(h.view.dom.getAttribute('aria-activedescendant')).toBe(h.menu()!.querySelector('[role="option"]')!.id);

      h.press('Escape');
      expect(h.view.dom.hasAttribute('aria-controls')).toBe(false);
      expect(h.view.dom.hasAttribute('aria-activedescendant')).toBe(false);
    });

    it('asks for the register only while a trigger is live', async () => {
      const h = mount();
      h.seed('no summons here');
      await h.settle();
      expect(activations).toEqual([]);

      await openMenu(h, 'hello @ar');
      expect(activations).toEqual([true]);

      h.seed('hello');
      await h.settle();
      expect(activations).toEqual([true, false]);
    });

    it('is inert without a source', async () => {
      const h = mount({ source: 'none' });
      await openMenu(h, 'hello @ar');

      expect(h.menuRows()).toBeNull();
      expect(h.press('Enter').handled).toBe(false);
      expect(h.press(' ').handled).toBe(false);
    });

    it('stays shut in a code block', async () => {
      const h = mount();
      h.seedCodeBlock('hello @ar');
      await h.settle();

      expect(h.menuRows()).toBeNull();
    });
  });

  describe('while the list is loading or unreachable', () => {
    it('says it is consulting the register, not that nobody matches', async () => {
      const h = mount({ register: 'never' });
      await openMenu(h, 'hello @ari');

      expect(menuMessage(h)).toBe('Consulting the register\u2026');
    });

    it('holds Enter rather than sending the half-typed name', async () => {
      const h = mount({ register: 'never' });
      await openMenu(h, 'hello @ari');

      expect(h.press('Enter').handled).toBe(true);
      expect(h.text()).toBe('hello @ari');
    });

    it('holds Tab too, and Escape gives both keys back', async () => {
      const h = mount({ register: 'never' });
      await openMenu(h, 'hello @ari');
      expect(h.press('Tab').handled).toBe(true);

      h.press('Escape');
      expect(h.menuRows()).toBeNull();
      expect(h.press('Enter').handled).toBe(false);
      expect(h.press('Tab').handled).toBe(false);
    });

    it('says so when the register cannot be reached, and lets Enter through', async () => {
      const h = mount({ register: 'fails' });
      await openMenu(h, 'hello @ari');

      expect(menuMessage(h)).toBe('The register could not be reached');
      expect(h.press('Enter').handled).toBe(false);
    });

    it('says nobody matches once the list is in and nothing does', async () => {
      const h = mount();
      await openMenu(h, 'hello @zz');

      expect(menuMessage(h)).toBe('No such personage in the register');
      expect(h.press('Enter').handled).toBe(false);
    });
  });

  describe('Brahma', () => {
    it('is offered at the start of a line', async () => {
      const h = mount();
      await openMenu(h, '@bra');

      expect(h.menuRows()).toEqual(['Brahma']);
    });

    it('is not offered mid-line', async () => {
      const h = mount();
      await openMenu(h, 'ask @bra');

      expect(h.menuRows()).toEqual([]);
    });

    it('is not offered at the start of a list item, which puts Markdown before the @', async () => {
      const h = mount();
      const { nodes } = h.view.state.schema;
      const list = Object.values(nodes).find((type) => type.spec.group?.includes('block') && type.name.includes('bullet'));
      const item = nodes['list_item'];
      // Only where the schema has lists to put it in.
      if (!list || !item) return;
      h.seedBlock(list.create(null, item.create(null, nodes['paragraph'].create(null, h.view.state.schema.text('@bra')))));
      // `seedBlock` leaves the caret at the document's last position; put it in the text.
      h.type('');
      await h.settle();

      expect(h.menuRows() ?? []).toEqual([]);
    });

    it('completes into a Brahma query', async () => {
      const h = mount();
      await openMenu(h, 'first', '@bra');
      h.press('Enter');
      h.type('?');
      h.type(' ');
      h.type('how many chats?');

      expect(h.text()).toBe('first\n@Brahma? how many chats?');
    });
  });

  describe('completing mid-line', () => {
    it('Enter takes the first name and drops the @', async () => {
      const h = mount();
      await openMenu(h, 'hello @ari');

      expect(h.press('Enter').handled).toBe(true);
      expect(h.text()).toBe('hello Aristarchus');
    });

    it('Tab does the same', async () => {
      const h = mount();
      await openMenu(h, 'hello @bar');
      h.press('Tab');

      expect(h.text()).toBe('hello Barnaby');
    });

    it('the arrows choose another name', async () => {
      const h = mount();
      await openMenu(h, 'hello @ar');
      h.press('ArrowDown');
      expect(h.activeRow()).toBe('Aristarchus');
      h.press('Enter');

      expect(h.text()).toBe('hello Aristarchus');
    });

    it('a press on a row takes it', async () => {
      const h = mount();
      await openMenu(h, 'hello @ar');
      h.menu()!
        .querySelectorAll<HTMLElement>('[role="option"]')[1]
        .dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      await h.settle();

      expect(h.text()).toBe('hello Aristarchus');
      expect(h.menuRows()).toBeNull();
    });

    it('Space completes and keeps its space', async () => {
      const h = mount();
      await openMenu(h, 'hello @ari');

      expect(h.press(' ').handled).toBe(true);
      expect(h.text()).toBe('hello Aristarchus ');
      expect(h.caretOffset()).toBe('hello Aristarchus '.length);
    });

    it('Space with a modifier is just a space', async () => {
      const h = mount();
      await openMenu(h, 'hello @ari');

      expect(h.press(' ', { shiftKey: true }).handled).toBe(false);
      expect(h.text()).toBe('hello @ari');
    });

    it('Space after a bare @ is just a space', async () => {
      const h = mount();
      await openMenu(h, 'meet me @');
      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('meet me @');

      // Not consumed, so the browser inserts the space itself.
      h.type(' ');
      await h.settle();
      expect(h.text()).toBe('meet me @ ');
      expect(h.menuRows()).toBeNull();
    });

    it('is one undo step', async () => {
      const h = mount();
      h.seed('hello ');
      h.type('@ari');
      await h.settle();
      h.press('Enter');
      expect(h.text()).toBe('hello Aristarchus');

      h.undo();
      expect(h.text()).toBe('hello @ari');
    });
  });

  describe('completing at the start of a line', () => {
    it('keeps the @ while undecided', async () => {
      const h = mount();
      await openMenu(h, '@ari');
      h.press('Enter');
      await h.settle();

      expect(h.text()).toBe('@Aristarchus');
      // And does not reopen the menu on the completed name.
      expect(h.menuRows()).toBeNull();
      expect(h.press('Enter').handled).toBe(false);
    });

    for (const separator of [':', '?']) {
      it(`keeps the @ for a Carina query (${separator})`, async () => {
        const h = mount();
        await openMenu(h, '@ari');
        h.press('Enter');
        h.type(separator);
        h.type(' ');
        h.type('what is the hour');

        expect(h.text()).toBe(`@Aristarchus${separator} what is the hour`);
      });
    }

    it('drops the @ when anything else follows the name', async () => {
      const h = mount();
      await openMenu(h, '@ari');
      h.press('Enter');
      h.type(',');

      expect(h.text()).toBe('Aristarchus,');
      expect(h.caretOffset()).toBe('Aristarchus,'.length);
    });

    it('drops the @ when the separator is not followed by a space', async () => {
      const h = mount();
      await openMenu(h, '@ari');
      h.press('Enter');
      h.type(':');
      h.type('x');

      expect(h.text()).toBe('Aristarchus:x');
    });

    it('Space completion drops the @ straight away', async () => {
      const h = mount();
      await openMenu(h, '@ari');
      h.press(' ');

      expect(h.text()).toBe('Aristarchus ');
    });

    it('drops the @ at once for a name the Carina parser cannot address', async () => {
      const h = mount();
      await openMenu(h, '@jea');
      h.press('Enter');

      expect(h.text()).toBe('Jean-Luc');
    });

    it('treats the line after a soft break as a line start', async () => {
      const h = mount();
      await openMenu(h, 'first line', '@ari');
      h.press('Enter');
      h.type(':');
      h.type(' ');

      expect(h.text()).toBe('first line\n@Aristarchus: ');
    });

    it('drops the @ on the right line after a soft break', async () => {
      const h = mount();
      await openMenu(h, 'first line', '@ari');
      h.press('Enter');
      h.type(',');

      expect(h.text()).toBe('first line\nAristarchus,');
      expect(h.caretOffset()).toBe('first line\nAristarchus,'.length);
    });

    it('finds the @ on a line that follows a document reference', async () => {
      const h = mount();
      const { nodes } = h.view.state.schema;
      h.seedBlock(
        nodes['paragraph'].create(null, [
          nodes['doc_ref'].create({ uri: 'qtap://store/notes.md', displayName: 'notes.md', mountPointId: 'store', path: 'notes.md' }),
          nodes['line_break'].create(),
          h.view.state.schema.text('@ari'),
        ]),
      );
      await h.settle();
      h.press('Enter');
      h.type(',');

      expect(h.text().split('\n')[1]).toBe('Aristarchus,');
    });

    it('judges a restored @ again after an undo', async () => {
      const h = mount();
      await openMenu(h, '@ari');
      h.press('Enter');
      await h.settle();
      h.type(',');
      await h.settle();
      expect(h.text()).toBe('Aristarchus,');

      h.undo();
      expect(h.text()).toBe('@Aristarchus');

      h.type('.');
      expect(h.text()).toBe('Aristarchus.');
    });

    it('keeps a restored @ that goes on to become a query', async () => {
      const h = mount();
      await openMenu(h, '@ari');
      h.press('Enter');
      await h.settle();
      h.type(',');
      await h.settle();
      h.undo();

      h.type(':');
      h.type(' ');
      expect(h.text()).toBe('@Aristarchus: ');
    });

    it('one undo takes back the keystroke and the dropped @ together', async () => {
      const h = mount();
      await openMenu(h, '@ari');
      h.press('Enter');
      h.type(',');
      expect(h.text()).toBe('Aristarchus,');

      h.undo();
      expect(h.text()).toBe('@Aristarchus');
    });
  });
});
