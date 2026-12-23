import { clearBody } from '../../testing/dom';
import { GroupMembershipBadge } from './group-membership-badge';
import { mountAurora } from './spec-harness';

const GROUP = { id: 'g1', name: 'The Regatta Set', description: ' Idle by the river. ', color: '#336699', icon: '🚣' };

describe('qt-group-membership-badge', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    clearBody();
  });

  it('is a link where it leads somewhere, its colour in one variable and no native title', async () => {
    const { element } = await mountAurora(GroupMembershipBadge, { inputs: { group: GROUP, href: '/aurora/groups/g1' } });
    const badge = element.querySelector<HTMLAnchorElement>('a.qt-group-badge')!;
    expect(badge.getAttribute('href')).toBe('/aurora/groups/g1');
    expect(badge.dataset['groupId']).toBe('g1');
    expect(badge.querySelector<HTMLElement>('.qt-group-badge-swatch')!.style.getPropertyValue('--qt-group-color')).toBe('#336699');
    expect(badge.querySelector('[data-glyph="emoji"]')!.textContent).toBe('🚣');
    expect(badge.querySelector('.qt-group-badge-name')!.textContent).toBe('The Regatta Set');
    expect(element.querySelector('[title]')).toBeNull();
  });

  it('is a plain span without an address, and tells its description and note in the tooltip', async () => {
    const { element, fixture } = await mountAurora(GroupMembershipBadge, { inputs: { group: GROUP, note: 'One of two' } });
    expect(element.querySelector('a')).toBeNull();
    expect(element.querySelector('span.qt-group-badge')).not.toBeNull();
    vi.useFakeTimers();
    element.querySelector('qt-tooltip')!.dispatchEvent(new MouseEvent('pointerenter'));
    vi.advanceTimersByTime(300);
    fixture.detectChanges();
    const lines = [...document.querySelectorAll('.qt-tooltip-body > span')].map((line) => line.textContent);
    expect(lines).toEqual(['The Regatta Set', 'Idle by the river.', 'One of two']);
  });
});
