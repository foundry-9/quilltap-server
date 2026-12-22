import { UNICODE_PROFILE } from '@/lib/char-insert/profiles/unicode';
import { buildIndex, findByAlias } from '@/lib/char-insert/search';
import { compileRules, type CompiledRules } from '@/lib/text-replacement/rules';

import datasetPayload from '../../../../../public/unicode/unicode-index.v1.json';
import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { textReplacementPlugin } from '../text-replacement-plugin';
import { mountTypeaheadEditor, type TypeaheadHarness } from '../typeahead/spec-harness';
import { charTypeaheadPlugin } from './char-typeahead-plugin';

/**
 * The Unicode profile of the character typeahead: the same adapter and engine
 * as emoji, a second dataset. The trailing-space commit, the math bail, alias
 * case, code points, and the rule that the space bar never fetches the
 * dataset. The cases are React's (`CharTypeaheadPlugin.unicode.test.tsx`).
 */

const index = buildIndex(datasetPayload);
/** Found by lookup, so no invisible code point is transcribed into a spec. */
const ARROW = findByAlias(index, 'to', { caseSensitive: true })!.char;
const PHI_LOWER = findByAlias(index, 'phi', { caseSensitive: true })!.char;
const PHI_UPPER = findByAlias(index, 'Phi', { caseSensitive: true })!.char;
const DEGREE = findByAlias(index, 'degree', { caseSensitive: true })!.char;

describe('charTypeaheadPlugin, the Unicode profile', () => {
  let harness: TypeaheadHarness | undefined;
  let datasetFetches = 0;

  function stubFetch({ datasetFails = false } = {}) {
    datasetFetches = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        if (!String(input).includes('unicode-index.v1.json')) return jsonResponse({}, 404);
        datasetFetches += 1;
        return datasetFails ? jsonResponse({ error: 'nope' }, 500) : jsonResponse(datasetPayload);
      }),
    );
  }

  beforeEach(() => {
    UNICODE_PROFILE.loader.resetForTests();
    window.localStorage.clear();
    stubFetch();
  });

  afterEach(() => {
    harness?.destroy();
    harness = undefined;
    vi.unstubAllGlobals();
    clearBody();
  });

  function mount(options: { enabled?: boolean; rules?: CompiledRules } = {}): TypeaheadHarness {
    const enabled = options.enabled ?? true;
    harness = mountTypeaheadEditor((injector) => [
      charTypeaheadPlugin({ profile: UNICODE_PROFILE, enabled: () => enabled, injector }),
      textReplacementPlugin(() => options.rules ?? null),
    ]);
    return harness;
  }

  /** Warm the lazy dataset the way the app does: it is fetched once a `\` query is in play. */
  async function warmIndex(h: TypeaheadHarness) {
    h.seed('warm \\ab');
    await h.settle();
  }

  describe('the trailing-space commit', () => {
    it('commits an exact alias and keeps the space the writer typed', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('go \\to');
      expect(h.press(' ').handled).toBe(true);
      expect(h.text()).toBe(`go ${ARROW} `);
    });

    it('leaves the caret after the space', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\to');
      h.press(' ');

      expect(h.text()).toBe(`${ARROW} `);
      expect(h.caretOffset()).toBe(`${ARROW} `.length);
    });

    it('respects alias case: \\phi is φ and \\Phi is Φ', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\phi');
      h.press(' ');
      expect(h.text()).toBe(`${PHI_LOWER} `);

      h.seed('\\Phi');
      h.press(' ');
      expect(h.text()).toBe(`${PHI_UPPER} `);

      expect(PHI_LOWER).not.toBe(PHI_UPPER);
    });

    it('commits a code point with no table lookup', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\u{1D538}');
      h.press(' ');

      expect(h.text()).toBe('\u{1D538} ');
    });

    it('lets an unknown alias through as literal text', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('hello \\notacommand');
      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('hello \\notacommand');
    });

    it('records the pick in the Unicode recents, not the emoji ones', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\to');
      h.press(' ');
      await h.settle();

      expect(JSON.parse(window.localStorage.getItem(UNICODE_PROFILE.recentsStorageKey)!)).toEqual([ARROW]);
      expect(window.localStorage.getItem('quilltap.emoji.recents.v1')).toBeNull();
    });

    it('reverts to the literal typed text in one undo', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('go \\to');
      h.press(' ');
      expect(h.text()).toBe(`go ${ARROW} `);

      h.undo();
      expect(h.text()).toBe('go \\to');
    });

    it('stands down for a trigger the writer pressed Escape on', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('30 \\degree');
      expect(h.menuRows()).not.toBeNull();
      h.press('Escape');

      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('30 \\degree');

      // Once the writer has moved off it, it commits as ever.
      h.seed('');
      h.seed('30 \\degree');
      expect(h.press(' ').handled).toBe(true);
      expect(h.text()).toBe(`30 ${DEGREE} `);
    });
  });

  describe('triggers that must never fire', () => {
    const cases: [string, string][] = [
      ['a markdown escape', 'literal \\*'],
      ['an escaped underscore', 'literal \\_'],
      ['an escaped bracket', 'literal \\['],
      ['a Windows path', 'open C:\\User'],
      ['a lone backslash', 'a \\'],
      ['a doubled (escaped) backslash', 'literal \\\\to'],
    ];
    for (const [label, text] of cases) {
      it(`does not commit on ${label}`, async () => {
        const h = mount();
        await warmIndex(h);

        h.seed(text);
        const { handled, event } = h.press(' ');
        expect(handled).toBe(false);
        expect(event.defaultPrevented).toBe(false);
        expect(h.text()).toBe(text);
      });
    }
  });

  describe('a backslash glued to the text before it', () => {
    it('commits against a word', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('x\\to');
      h.press(' ');

      expect(h.text()).toBe(`x${ARROW} `);
    });

    it('commits across a run boundary, the same rule as within one', async () => {
      const h = mount();
      await warmIndex(h);

      // The caret's run starts at `\`; `bold` precedes it in another run.
      h.seedAfterBoldRun('bold', '\\to');
      h.press(' ');

      expect(h.text()).toBe(`bold${ARROW} `);
    });

    it('does not commit when the run before it ends in a backslash', async () => {
      const h = mount();
      await warmIndex(h);

      h.seedAfterBoldRun('bold\\', '\\to');
      expect(h.press(' ').handled).toBe(false);
    });
  });

  /** A `\` typeahead must not eat people's LaTeX. */
  describe('the math bail', () => {
    const cases: [string, string][] = [
      ['display math', '$$\\to'],
      ['single-dollar math', '$\\to'],
      ['a backslash-paren span', '\\(\\to'],
      ['a backslash-bracket span', '\\[\\to'],
    ];
    for (const [label, text] of cases) {
      it(`leaves ${label} alone`, async () => {
        const h = mount();
        await warmIndex(h);

        h.seed(text);
        expect(h.press(' ').handled).toBe(false);
        expect(h.text()).toBe(text);
        expect(h.menuRows()).toBeNull();
      });
    }

    it('still fires after a currency amount, which is not math', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('costs $5 and \\to');
      expect(h.press(' ').handled).toBe(true);
      expect(h.text()).toBe(`costs $5 and ${ARROW} `);
    });

    it('still fires after a closed formula', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('$$x$$ and \\to');
      h.press(' ');

      expect(h.text()).toBe(`$$x$$ and ${ARROW} `);
    });
  });

  describe('bail conditions', () => {
    it('does nothing inside a fenced code block', async () => {
      const h = mount();
      await warmIndex(h);

      h.seedCodeBlock('x \\to');
      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('x \\to');
    });

    it('does nothing inside an inline code run', async () => {
      const h = mount();
      await warmIndex(h);

      h.seedInlineCode('\\to');
      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('\\to');
    });

    it('does nothing while an IME composition is active', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\to');
      h.setComposing(true);

      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('\\to');
    });

    it('is inert when composerUnicode is off, and never even fetches the dataset', async () => {
      const h = mount({ enabled: false });

      h.seed('\\to');
      await h.settle();
      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('\\to');
      expect(h.menuRows()).toBeNull();
      expect(datasetFetches).toBe(0);
    });

    it('is inert, without throwing, when the dataset cannot be loaded', async () => {
      stubFetch({ datasetFails: true });
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const h = mount();
      await warmIndex(h);

      h.seed('\\to');
      expect(h.press(' ').handled).toBe(false);
      expect(h.text()).toBe('\\to');
      expect(h.menuRows()).toBeNull();
    });
  });

  describe('the lazy dataset', () => {
    // The space bar is the commit key, and the most-pressed key there is.
    it('is never fetched from the space bar', async () => {
      const h = mount();

      h.seed('no backslashes here');
      h.press(' ');
      h.press(' ');
      await h.settle();

      expect(datasetFetches).toBe(0);
    });

    it('is fetched once a `\\` query is in play, and only once', async () => {
      const h = mount();
      await warmIndex(h);
      expect(datasetFetches).toBe(1);

      h.seed('\\to');
      h.press(' ');
      h.seed('\\phi');
      h.press(' ');

      expect(datasetFetches).toBe(1);
    });
  });

  describe('the menu', () => {
    it('puts a code-point query first, ahead of the name matches', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\u2192');
      expect(h.menuRows()![0]).toBe('rightwards arrow');
      expect(h.menu()!.querySelector('.qt-typeahead-option-glyph')!.textContent).toBe(ARROW);
    });

    it('shows an alias as it is typed', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\rightarro');
      expect(h.menu()!.querySelector('.qt-typeahead-option-detail')!.textContent).toMatch(/^\\/);
    });

    it('commits the highlighted row on Enter with no trailing space', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('go \\u2192');
      expect(h.press('Enter').handled).toBe(true);
      // The menu took no keystroke of the writer's, so it adds no space.
      expect(h.text()).toBe(`go ${ARROW}`);
    });

    it('with nothing to list, leaves Enter and Tab alone', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('\\zzqxw');
      expect(h.menuRows()).toEqual([]);
      expect(h.menu()!.querySelector('.qt-typeahead-empty')!.textContent).toBe(UNICODE_PROFILE.ui.emptyLabel);
      expect(h.press('Enter').handled).toBe(false);
      expect(h.press('Tab').handled).toBe(false);
      expect(h.press('Escape').handled).toBe(true);
      expect(h.menuRows()).toBeNull();
    });

    it('never opens inside a math span', async () => {
      const h = mount();
      await warmIndex(h);

      h.seed('$$\\phi');
      expect(h.menuRows()).toBeNull();
    });
  });

  describe('with text replacement beneath it', () => {
    it('lets a space typed after a replaceable word still fire the replacement', async () => {
      const h = mount({
        rules: compileRules([
          { id: 'r1', fromText: 'fn', toText: 'function', enabled: true, caseSensitive: false, sortOrder: 0, createdAt: '', updatedAt: '' },
        ]),
      });
      await warmIndex(h);

      h.seed('fn');
      h.press(' ');

      // No `\` trigger to commit, so the key went on to the replacement.
      expect(h.text()).toBe('function ');
    });
  });
});
