import { clearBody } from '../../testing/dom';
import { RecentChatItem } from './recent-chat-item';
import { mountHome, recentChat, seat, words } from './spec-fixtures';

describe('RecentChatItem', () => {
  afterEach(clearBody);

  it('is one link to the chat, with its title, cast, project, time and count', () => {
    const chat = recentChat({ id: 'chat-123', title: 'A long evening', project: { id: 'p1', name: 'The Estate' }, _count: { messages: 1 } });
    const { element } = mountHome(RecentChatItem, { chat });
    const row = element.querySelector('a.qt-homepage-row')!;
    expect(row.getAttribute('href')).toBe('/salon/chat-123');
    expect(words(row.querySelector('.qt-homepage-row-title'))).toBe('A long evening');
    expect(row.querySelector('.qt-homepage-row-title')!.classList.contains('truncate')).toBe(false);
    expect(words(row.querySelector('.qt-card-subtitle'))).toBe('Alice · The Estate');
    // "1 msgs" is the wording as it stands.
    expect([...row.querySelectorAll('.qt-meta')].map(words)).toEqual(['just now', '1 msgs']);
  });

  it('shows the story background when there is one, else the cast', () => {
    const { element, fixture } = mountHome(RecentChatItem, { chat: recentChat({ storyBackgroundUrl: '/files/bg.webp' }) });
    expect(element.querySelector('.qt-homepage-row-picture img')?.getAttribute('src')).toBe('/files/bg.webp');
    fixture.componentRef.setInput('chat', recentChat());
    fixture.detectChanges();
    expect(element.querySelector('.qt-homepage-row-picture')?.getAttribute('data-kind')).toBe('avatars');
    expect(element.querySelector('qt-avatar-stack')).not.toBeNull();
  });

  it('names the active cast in seat order, and counts a crowd rather than listing it', () => {
    const seats = [seat('Bob', { displayOrder: 1 }), seat('Alice', { displayOrder: 0 }), seat('Gone', { isActive: false })];
    const { element, fixture } = mountHome(RecentChatItem, { chat: recentChat({ participants: seats }) });
    const cast = () => words(element.querySelector('.qt-card-subtitle'));
    expect(cast()).toBe('Alice + Bob');

    const crowd = ['Ada', 'Bea', 'Cyril', 'Dora', 'Edgar', 'Flora'].map((name, displayOrder) => seat(name, { displayOrder }));
    fixture.componentRef.setInput('chat', recentChat({ participants: crowd }));
    fixture.detectChanges();
    expect(cast()).toBe('Ada + Bea + Cyril + Dora + 2 more');

    fixture.componentRef.setInput('chat', recentChat({ participants: [] }));
    fixture.detectChanges();
    expect(cast()).toBe('Unknown');
  });
});
