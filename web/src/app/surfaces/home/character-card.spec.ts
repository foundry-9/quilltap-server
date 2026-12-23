import type { ComponentFixture } from '@angular/core/testing';

import type { HomepageCharacter } from '@/lib/services/home-data.types';

import { QuickHideState } from '../../data/quick-hide';
import { clearBody, pressKey, settle } from '../../testing/dom';
import { NewChatDoor } from '../../workspace/doors';
import { CharacterCard } from './character-card';
import { FakeQuickHide, character, mountHome, stubFocusVisible, words } from './spec-fixtures';

const NOW = Date.parse('2026-12-13T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;

/** A progression spanning `startDays`…`endDays` from now. */
function progression(name: string, startDays: number, endDays: number | null, over: Record<string, unknown> = {}) {
  return {
    name,
    startTime: new Date(NOW + startDays * DAY).toISOString(),
    ...(endDays === null ? {} : { endTime: new Date(NOW + endDays * DAY).toISOString() }),
    timeIncrement: 'day',
    percentageReport: true,
    reportFrequency: 'turn',
    onComplete: 'keep',
    public: true,
    ...over,
  };
}
const progressions = (rows: Record<string, unknown>) => rows as HomepageCharacter['progressions'];
const group = (id: string, name: string) => ({ id, name, description: null, color: '#336699', icon: '🎭' });

describe('CharacterCard', () => {
  let fixture: ComponentFixture<CharacterCard>;
  let element: HTMLElement;
  let focusVisible: ReturnType<typeof stubFocusVisible>;
  const newChat = { open: vi.fn() };

  function mountCard(over: Partial<HomepageCharacter> = {}, options: Parameters<typeof mountHome>[2] & { inputs?: Record<string, unknown> } = {}) {
    const mounted = mountHome(
      CharacterCard,
      { character: character(over), ...options.inputs },
      { ...options, providers: [{ provide: NewChatDoor, useValue: newChat }, ...(options.providers ?? [])] },
    );
    fixture = mounted.fixture;
    element = mounted.element;
  }

  const card = () => element.querySelector('.qt-character-card')!;
  const button = () => element.querySelector<HTMLButtonElement>('.qt-character-card-button')!;
  const popover = () => element.querySelector<HTMLElement>('.qt-character-card-popover');
  const bubble = () => document.querySelector('[role="tooltip"]');
  const link = (href: string) => popover()?.querySelector(`a[href="${href}"]`) ?? null;
  const tabTo = (target: Element = button()) => {
    target.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    fixture.detectChanges();
  };
  const leave = (target: Element, relatedTarget: Element) => {
    target.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget }));
    fixture.detectChanges();
  };
  const hover = (target: Element) => {
    target.closest('qt-tooltip')!.dispatchEvent(new MouseEvent('pointerenter'));
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
  };

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    newChat.open.mockClear();
    focusVisible = stubFocusVisible(true);
  });

  afterEach(() => {
    clearBody();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('is one button, named for what it does, that opens the New Chat dialog for the character', () => {
    mountCard({ id: 'char-123' });
    expect(element.querySelectorAll('button')).toHaveLength(1);
    expect(button().getAttribute('aria-label')).toBe('Start a chat with Alice');
    expect(words(button().querySelector('.qt-character-card-name'))).toBe('Alice');
    tabTo();
    button().click();
    fixture.detectChanges();
    expect(newChat.open).toHaveBeenCalledWith({ characterId: 'char-123', characterName: 'Alice' });
    expect(popover()).toBeNull();
  });

  it('marks a favourite with a star and leaves the rest unmarked', () => {
    mountCard({ isFavorite: true });
    expect(card().getAttribute('data-favorite')).toBe('true');
    expect(element.querySelector('.qt-character-card-favorite[title="Favorite"] [data-icon="star"]')).not.toBeNull();
    fixture.componentRef.setInput('character', character());
    fixture.detectChanges();
    expect(card().hasAttribute('data-favorite')).toBe(false);
    expect(element.querySelector('.qt-character-card-favorite')).toBeNull();
  });

  describe('the card that opens on it', () => {
    it('opens on keyboard focus with the title and the way to the character page, and describes the button', () => {
      mountCard({ id: 'char-7', title: 'The Rival' }, { inputs: { align: 'end', placement: 'above' } });
      expect(popover()).toBeNull();
      expect(button().hasAttribute('aria-describedby')).toBe(false);
      tabTo();
      expect(words(popover()!.querySelector('.qt-card-subtitle'))).toBe('The Rival');
      expect(words(link('/aurora/char-7'))).toBe('Open Alice’s page');
      expect(button().getAttribute('aria-describedby')).toBe(popover()!.id);
      expect([popover()!.dataset['align'], popover()!.dataset['placement']]).toEqual(['end', 'above']);
      expect(popover()!.querySelector('.qt-character-card-groups, .qt-character-card-progressions')).toBeNull();
    });

    it('stays shut when focus did not come from the keyboard', () => {
      focusVisible.mockRestore();
      stubFocusVisible(false);
      mountCard();
      tabTo();
      expect(popover()).toBeNull();
    });

    it('opens after the pointer has rested, not as it passes', () => {
      mountCard();
      const pass = (type: string) => element.dispatchEvent(new MouseEvent(type));
      const wait = () => {
        vi.advanceTimersByTime(1000);
        fixture.detectChanges();
      };
      pass('mouseenter');
      pass('mouseleave');
      wait();
      expect(popover()).toBeNull();
      pass('mouseenter');
      wait();
      expect(popover()).not.toBeNull();
      pass('mouseleave');
      fixture.detectChanges();
      expect(popover()).toBeNull();
    });

    it('stays open while focus moves into it and closes when focus leaves', () => {
      mountCard();
      tabTo();
      const page = link('/aurora/char-1')!;
      leave(button(), page);
      expect(popover()).not.toBeNull();
      leave(page, document.body);
      expect(popover()).toBeNull();
    });

    it('closes with its tooltip on one Escape, which goes no further', () => {
      mountCard({ groups: 'ABCDEFG'.split('').map((letter) => group(`g-${letter}`, `Society ${letter}`)) });
      const outside = vi.fn();
      document.addEventListener('keydown', outside);
      tabTo();
      const more = popover()!.querySelector('.qt-group-badge')!;
      tabTo(more);
      expect(bubble()).not.toBeNull();
      pressKey('Escape', more);
      fixture.detectChanges();
      expect(popover()).toBeNull();
      expect(bubble()).toBeNull();
      expect(outside).not.toHaveBeenCalled();
      document.removeEventListener('keydown', outside);
    });

    it('offers the way back into the latest chat, unless quick-hide hides that chat', () => {
      const quickHide = new FakeQuickHide();
      mountCard(
        { latestChat: { id: 'chat-5', title: 'Supper at Eight', characterTags: ['hidden'], conciergeState: 'moderated' } },
        { providers: [{ provide: QuickHideState, useValue: quickHide }] },
      );
      tabTo();
      expect(words(link('/salon/chat-5'))).toBe('Resume Supper at Eight');
      expect(quickHide.asked).toContainEqual({ characterTags: ['hidden'], conciergeState: 'moderated' });
      quickHide.toggleTag('hidden');
      fixture.detectChanges();
      expect(link('/salon/chat-5')).toBeNull();
      expect(link('/aurora/char-1')).not.toBeNull();
    });

    it('shifts itself back inside the viewport and opens below when there is no room above', () => {
      const rects: Record<string, object> = {
        'qt-character-card-popover': { left: 200, right: 520, top: -150, bottom: 50, width: 320, height: 200 },
        'qt-character-card': { left: 200, right: 296, top: 50, bottom: 170, width: 96, height: 120 },
      };
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const found = Object.keys(rects).find((name) => this.classList.contains(name));
        return (found ? rects[found] : { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }) as DOMRect;
      });
      vi.stubGlobal('innerWidth', 400);
      mountCard({}, { inputs: { placement: 'above' } });
      tabTo();
      fixture.detectChanges();
      expect(popover()!.getAttribute('data-placement')).toBe('below');
      expect(popover()!.style.getPropertyValue('--qt-character-card-nudge')).toBe('-128px');
      expect(popover()!.style.getPropertyValue('--qt-character-card-nudge-y')).toBe('0px');
    });
  });

  it('shows the whole profile name without its provider prefix, and the full facts in a tooltip', async () => {
    mountCard(
      { defaultConnectionProfileId: 'prof-1' },
      { routes: { 'GET /api/v1/connection-profiles': { profiles: [{ id: 'prof-1', provider: 'OPENAI', modelName: 'invented-9', name: 'openai/an-evening-model' }] } } },
    );
    vi.useRealTimers();
    await settle(fixture);
    vi.useFakeTimers({ now: NOW, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    tabTo();
    const badge = popover()!.querySelector('.qt-model-badge-wrap')!;
    expect(words(badge.querySelector('.qt-model-badge-wrap-name'))).toBe('an-evening-model');
    expect(badge.hasAttribute('title')).toBe(false);
    hover(badge);
    expect([...bubble()!.querySelectorAll('.block')].map(words)).toEqual(['openai/an-evening-model', 'OPENAI · invented-9']);
  });

  it('draws group badges as links to the group, described in a Quilltap tooltip', () => {
    const society = { ...group('g-1', 'The Clockwork Society'), description: 'Tinkerers of the invented kind.' };
    mountCard({ groups: [society, group('g-2', 'Zeppelin Club')] });
    tabTo();
    const badges = [...popover()!.querySelectorAll('.qt-character-card-groups .qt-group-badge')];
    expect(badges.map((badge) => [words(badge.querySelector('.qt-group-badge-name')), badge.getAttribute('href')])).toEqual([
      ['The Clockwork Society', '/aurora/groups/g-1'],
      ['Zeppelin Club', '/aurora/groups/g-2'],
    ]);
    hover(badges[0]!);
    expect(words(bubble())).toContain('Tinkerers of the invented kind.');
  });

  it('folds the groups past the sixth into one badge that leads to the character page', () => {
    mountCard({ id: 'char-7', groups: 'ABCDEFGH'.split('').map((letter) => group(`g-${letter}`, `Society ${letter}`)) });
    tabTo();
    expect(popover()!.querySelectorAll('.qt-character-card-groups .qt-group-badge')).toHaveLength(7);
    const more = popover()!.querySelector('.qt-character-card-groups .qt-group-badge[data-overflow="true"]')!;
    expect([words(more), more.getAttribute('href'), more.getAttribute('aria-label')]).toEqual([
      '+2',
      '/aurora/char-7',
      '2 more groups: Society G, Society H',
    ]);
    hover(more);
    expect([...bubble()!.querySelectorAll('.block')].map(words)).toEqual(['Society G', 'Society H']);
  });

  it('lists only the progressions under way, soonest end first, the private one locked', () => {
    mountCard({
      progressions: progressions({
        pending: progression('Not yet begun', 2, 10),
        later: progression('Rebuilding the orrery', -5, 20),
        complete: progression('Long finished', -20, -1),
        secret: progression('A quiet errand', -1, 3, { public: false }),
      }),
    });
    tabTo();
    const rows = [...popover()!.querySelectorAll('ul > li.qt-character-card-progression')];
    expect(rows.map((row) => row.querySelector('[role="progressbar"]')?.getAttribute('aria-label'))).toEqual([
      'A quiet errand',
      'Rebuilding the orrery',
    ]);
    expect(rows.map((row) => row.getAttribute('data-private'))).toEqual(['true', null]);
    expect(rows.map((row) => words(row.querySelector('.qt-character-card-progression-name')))).toEqual([
      'Private: A quiet errand',
      'Rebuilding the orrery',
    ]);
    expect(rows.map((row) => row.querySelector('[data-icon="lock"]') !== null)).toEqual([true, false]);
    expect(words(rows[1])).toContain('5/25 days · 20%');
    expect(rows[1]!.querySelector('[role="progressbar"]')!.getAttribute('aria-valuenow')).toBe('20');
    expect(rows[1]!.querySelector<HTMLElement>('.qt-progress-fill')!.style.width).toBe('20%');

    hover(rows[0]!.querySelector('.qt-character-card-progression-body')!);
    const lines = [...bubble()!.querySelectorAll('.block')].map(words);
    expect(lines[0]).toBe('Private: only Alice is told of this.');
    expect(lines[1]).toContain('A quiet errand:');
    expect(lines[2]).toMatch(/^\S.* → \S/);
  });

  it('lists an open-ended progression last, with no meter, as the time since it began', () => {
    mountCard({
      progressions: progressions({
        sea: progression('Years at sea', -800, null, { timeIncrement: 'year' }),
        later: progression('Rebuilding the orrery', -5, 20),
      }),
    });
    tabTo();
    const rows = [...popover()!.querySelectorAll('.qt-character-card-progression')];
    expect(words(rows[1]!.querySelector('.qt-character-card-progression-name'))).toBe('Years at sea');
    expect(rows[1]!.querySelector('[role="progressbar"]')).toBeNull();
    expect(words(rows[1])).toContain('2 years');
    hover(rows[1]!.querySelector('.qt-character-card-progression-body')!);
    expect(words(bubble()!.querySelector('.qt-tooltip-hint'))).toMatch(/^Since \S/);
  });

  it('shows three progressions and links the rest to the character page', () => {
    const five = Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`p${n}`, progression(`Errand ${n}`, -1, n)]));
    mountCard({ id: 'char-7', progressions: progressions(five) });
    tabTo();
    expect(words(popover()!.querySelector('.qt-character-card-progressions-label'))).toBe('Under way');
    expect(popover()!.querySelectorAll('.qt-character-card-progression')).toHaveLength(3);
    expect(words(link('/aurora/char-7?section=details&anchor=progressions'))).toBe('and 2 more under way');
  });
});
