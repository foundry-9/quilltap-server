import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { ConversationMatch } from '@/lib/chat/conversation-search';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { ConversationMatches, formatWhen } from './conversation-matches';

const MATCHES: ConversationMatch[] = [
  {
    messageId: 'm-2',
    speaker: 'Ottoline',
    isAnnouncement: false,
    snippet: 'The lantern was lit before the lantern-man came.',
    occurrences: 2,
    createdAt: '2026-03-04T09:15:00.000Z',
  },
  {
    messageId: 'm-1',
    speaker: null,
    isAnnouncement: true,
    snippet: 'A lantern has been added to the hall.',
    occurrences: 1,
    createdAt: 'not a date',
  },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConversationMatches],
  template: `
    <qt-conversation-matches
      [matches]="matches()"
      [total]="total()"
      [query]="query()"
      listboxId="box"
      [activeOptionId]="active()"
      (selected)="picked.set($event)"
    />
  `,
})
class Host {
  readonly matches = signal(MATCHES);
  readonly total = signal(2);
  readonly query = signal(' lantern ');
  readonly active = signal<string | null>(null);
  readonly picked = signal<string | null>(null);
}

describe('formatWhen', () => {
  it('gives nothing for a date that cannot be read', () => {
    expect(formatWhen('not a date')).toBe('');
  });

  it('gives a short date and time', () => {
    const when = new Date('2026-03-04T09:15:00.000Z');
    expect(formatWhen(when.toISOString())).toBe(
      when.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }),
    );
  });
});

describe('qt-conversation-matches', () => {
  afterEach(() => clearBody());

  it('draws the group with its count and one option per match', () => {
    const { element } = mount(Host);
    const group = element.querySelector('[role="group"]') as HTMLElement;
    expect(group.getAttribute('aria-label')).toBe('Matches in this conversation');
    expect(group.firstElementChild?.textContent?.trim()).toBe('🔖 This conversation (2)');

    const options = [...element.querySelectorAll<HTMLElement>('[role="option"]')];
    expect(options.map((option) => option.id)).toEqual(['box-conversation-m-2', 'box-conversation-m-1']);
    expect(options[0].getAttribute('tabindex')).toBe('-1');
    expect(options[0].className).toBe(
      'block w-full text-left p-3 qt-hover-accent rounded-lg transition-colors cursor-pointer',
    );
    expect(options[0].textContent).toContain('Ottoline');
    expect(options[0].textContent).toContain('×2');
    expect(options[0].textContent).not.toContain('Announcement');
  });

  it('names an unknown speaker, marks an announcement and shows no count for one occurrence', () => {
    const { element } = mount(Host);
    const second = element.querySelectorAll<HTMLElement>('[role="option"]')[1];
    expect(second.textContent).toContain('Unknown speaker');
    expect(byText('Announcement', second).className).toBe('text-xs px-1.5 py-0.5 rounded qt-badge-info');
    expect(second.textContent).not.toContain('×');
  });

  it('marks the trimmed query in the snippet', () => {
    const { element } = mount(Host);
    const first = element.querySelector('[role="option"]') as HTMLElement;
    expect([...first.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['lantern', 'lantern']);
    expect(first.querySelector('p')?.textContent?.trim()).toBe(MATCHES[0].snippet);
  });

  it('marks a query typed with its emphasis marks, which the snippet has not', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.query.set('*lantern*');
    await settle(fixture);
    const first = element.querySelector('[role="option"]') as HTMLElement;
    expect([...first.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['lantern', 'lantern']);
  });

  it('marks a query with its marks where the snippet holds them', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.query.set('__init__');
    fixture.componentInstance.matches.set([{ ...MATCHES[0], snippet: 'The initial call is __init__ here.' }]);
    await settle(fixture);
    expect([...element.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['__init__']);
  });

  it('shows the shown matches against the whole count when there are more', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.total.set(7);
    await settle(fixture);
    expect(element.querySelector('[role="group"]')?.firstElementChild?.textContent?.trim()).toBe(
      '🔖 This conversation (2/7)',
    );
  });

  it('says so when the conversation holds no match', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.matches.set([]);
    fixture.componentInstance.total.set(0);
    await settle(fixture);
    expect(element.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(element.querySelector('p')?.textContent).toBe('Not a whisper of " lantern " in this conversation');
  });

  it('paints the option the keyboard has made active', async () => {
    const { fixture, element } = mount(Host);
    const [first, second] = element.querySelectorAll<HTMLElement>('[role="option"]');
    expect(first.getAttribute('aria-selected')).toBe('false');
    expect(first.hasAttribute('data-keyboard-active')).toBe(false);

    fixture.componentInstance.active.set('box-conversation-m-1');
    await settle(fixture);
    expect(second.getAttribute('aria-selected')).toBe('true');
    expect(second.getAttribute('data-keyboard-active')).toBe('true');
    expect(first.getAttribute('aria-selected')).toBe('false');
  });

  it('reports the picked message', async () => {
    const { fixture, element } = mount(Host);
    element.querySelectorAll<HTMLElement>('[role="option"]')[1].click();
    await settle(fixture);
    expect(fixture.componentInstance.picked()).toBe('m-1');
  });
});
