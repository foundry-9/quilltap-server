import { QuickHideState } from '../../data/quick-hide';
import { clearBody } from '../../testing/dom';
import { CharactersSection } from './characters-section';
import { FakeQuickHide, character, mountHome, stubFocusVisible, words } from './spec-fixtures';

/** Enough characters to overflow the unmeasured wall (six abreast, two rows). */
const company = (count: number) => Array.from({ length: count }, (_, i) => character({ id: `char-${i}`, name: `Member ${i}` }));
const portraits = (element: HTMLElement) => [...element.querySelectorAll<HTMLButtonElement>('.qt-character-card-button')];
const everyone = (element: HTMLElement) => element.querySelector('.qt-character-card[data-kind="all"]');

describe('CharactersSection', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    clearBody();
  });

  it('shows every character when they all fit, and no "everyone" tile', () => {
    const { element } = mountHome(CharactersSection, { characters: company(3), total: 3 });
    expect(words(element.querySelector('[data-section="characters"] h2'))).toBe('The Company');
    expect(element.querySelector('.qt-homepage-section-link')?.getAttribute('href')).toBe('/aurora');
    expect(portraits(element)).toHaveLength(3);
    expect(everyone(element)).toBeNull();
  });

  // jsdom lays nothing out, so the wall keeps its unmeasured six columns.
  it('fills two rows and gives the last place to the rest', () => {
    const { element } = mountHome(CharactersSection, { characters: company(20), total: 43 });
    expect(portraits(element)).toHaveLength(11);
    expect([everyone(element)?.getAttribute('href'), words(everyone(element))]).toEqual(['/aurora', 'All 43']);
  });

  it('shows the "everyone" tile when more characters exist than were sent', () => {
    const { element } = mountHome(CharactersSection, { characters: company(4), total: 9 });
    expect(portraits(element)).toHaveLength(4);
    expect(words(everyone(element))).toBe('All 9');
  });

  it('reads the wall from the grid, and again when its width changes', () => {
    let resized: () => void = () => {};
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resized = callback; }
      observe() {}
      disconnect() {}
    });
    const realStyle = window.getComputedStyle;
    let tracks = '100px 100px 100px 100px';
    vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) =>
      target.classList.contains('qt-characters-grid')
        ? ({ gridTemplateColumns: tracks } as CSSStyleDeclaration)
        : realStyle(target, pseudo),
    );
    const { element, fixture } = mountHome(CharactersSection, { characters: company(20), total: 20 });
    fixture.detectChanges();
    expect(portraits(element)).toHaveLength(7);

    // Three abreast is a phone: a third row.
    tracks = '90px 90px 90px';
    resized();
    fixture.detectChanges();
    expect(portraits(element)).toHaveLength(8);
  });

  it('opens cards away from the wall: above the first row, below the last', () => {
    stubFocusVisible(true);
    const { element, fixture } = mountHome(CharactersSection, { characters: company(20), total: 20 });
    const opened = (index: number) => {
      portraits(element)[index]!.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
      fixture.detectChanges();
      const popover = element.querySelector('.qt-character-card-popover');
      const at = [popover?.getAttribute('data-placement'), popover?.getAttribute('data-align')];
      portraits(element)[index]!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      fixture.detectChanges();
      return at;
    };
    expect(opened(0)).toEqual(['above', 'start']);
    expect(opened(10)).toEqual(['below', 'end']);
  });

  it('leaves out characters quick-hide is hiding, and gives no head count while it does', () => {
    const quickHide = new FakeQuickHide();
    const characters = [...company(14), character({ id: 'secret', name: 'Secret', tags: ['hidden'] })];
    const { element, fixture } = mountHome(
      CharactersSection,
      { characters, total: 15 },
      { providers: [{ provide: QuickHideState, useValue: quickHide }] },
    );
    expect(words(everyone(element))).toBe('All 15');
    quickHide.toggleTag('hidden');
    fixture.detectChanges();
    expect(words(everyone(element))).toBe('Everyone');
  });

  it('says so when there is no one', () => {
    const { element } = mountHome(CharactersSection, { characters: [], total: 0 });
    expect(element.querySelector('.qt-characters-grid')).toBeNull();
    const empty = element.querySelector('.qt-homepage-empty')!;
    expect([...empty.children].map(words)).toEqual(['No one has been engaged as yet.', 'Make a character’s acquaintance']);
    expect(empty.querySelector('a')?.getAttribute('href')).toBe('/aurora');
  });
});
