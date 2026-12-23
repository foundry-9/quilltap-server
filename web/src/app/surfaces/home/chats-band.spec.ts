import { QuickHideState } from '../../data/quick-hide';
import { clearBody } from '../../testing/dom';
import { ChatsBand } from './chats-band';
import { RECENT_CHAT_ROWS } from './recent-chats-section';
import { FakeQuickHide, mountHome, recentChat, seat, words } from './spec-fixtures';

const band = (element: HTMLElement, section: string) => element.querySelector(`[data-section="${section}"]`);
const resumeTitle = (element: HTMLElement) => words(element.querySelector('.qt-homepage-resume-title'));
const rowTitles = (element: HTMLElement) => [...element.querySelectorAll('.qt-homepage-row-title')].map(words);

describe('ChatsBand', () => {
  afterEach(clearBody);

  it('gives the newest chat the resume card and lists the rest', () => {
    const chats = ['Newest', 'Older', 'Oldest'].map((title, i) => recentChat({ id: `chat-${i}`, title }));
    const { element } = mountHome(ChatsBand, { chats });
    expect(resumeTitle(element)).toBe('Newest');
    expect(rowTitles(element)).toEqual(['Older', 'Oldest']);
    expect(element.querySelector('.qt-homepage-chats')!.hasAttribute('data-solo')).toBe(false);
    expect(words(band(element, 'chats')!.querySelector('h2'))).toBe('Recent Conversations');
    const all = band(element, 'chats')!.querySelector('.qt-homepage-section-link');
    expect([all?.getAttribute('href'), words(all)]).toEqual(['/salon', 'View all →']);
  });

  it('lets a lone chat take the row, with no empty list beside it', () => {
    const { element } = mountHome(ChatsBand, { chats: [recentChat()] });
    expect(element.querySelector('.qt-homepage-chats')?.getAttribute('data-solo')).toBe('true');
    expect(band(element, 'chats')).toBeNull();
  });

  it('shows no more rows than stand level with the resume card', () => {
    const chats = Array.from({ length: RECENT_CHAT_ROWS + 4 }, (_, i) => recentChat({ id: `chat-${i}`, title: `Chat ${i}` }));
    const { element } = mountHome(ChatsBand, { chats });
    expect(rowTitles(element)).toHaveLength(RECENT_CHAT_ROWS);
  });

  it('invites a first chat when there are none', () => {
    const { element } = mountHome(ChatsBand, { chats: [] });
    const empty = band(element, 'resume')!.querySelector('.qt-homepage-empty')!;
    expect(words(empty)).toBe(
      'The salon stands ready No conversation is under way. Choose a companion, or begin one from a blank page. Start your first chat',
    );
    expect(empty.querySelector('a')?.getAttribute('href')).toBe('/salon/new');
  });

  it('never resumes into a chat quick-hide is hiding, and follows a switch', () => {
    const quickHide = new FakeQuickHide();
    const chats = [
      recentChat({ id: 'a', title: 'Hidden newest', conciergeState: 'unmoderated' }),
      recentChat({ id: 'b', title: 'Shown second' }),
      recentChat({ id: 'c', title: 'Tagged third', participants: [seat('Bob', { tags: ['secret'] })] }),
      recentChat({ id: 'd', title: 'Locked fourth', conciergeState: 'locked' }),
    ];
    const { element, fixture } = mountHome(ChatsBand, { chats }, { providers: [{ provide: QuickHideState, useValue: quickHide }] });
    expect(resumeTitle(element)).toBe('Hidden newest');

    quickHide.toggleHideDangerousChats();
    quickHide.toggleTag('secret');
    fixture.detectChanges();
    expect(resumeTitle(element)).toBe('Shown second');
    expect(rowTitles(element)).toEqual(['Locked fourth']);
  });

  it('shows the invitation when quick-hide hides every chat', () => {
    const quickHide = new FakeQuickHide();
    quickHide.toggleTag('secret');
    const { element } = mountHome(
      ChatsBand,
      { chats: [recentChat({ participants: [seat('Bob', { tags: ['secret'] })] })] },
      { providers: [{ provide: QuickHideState, useValue: quickHide }] },
    );
    expect(element.querySelector('.qt-homepage-empty')).not.toBeNull();
  });

  it('asks quick-hide about every character in the chat and its Concierge state', () => {
    const quickHide = new FakeQuickHide();
    const chats = [recentChat({ participants: [seat('Alice', { tags: ['a', 'b'] }), seat('Bob', { tags: ['c'] })] })];
    mountHome(ChatsBand, { chats }, { providers: [{ provide: QuickHideState, useValue: quickHide }] });
    expect(quickHide.asked).toContainEqual({ characterTags: ['a', 'b', 'c'], conciergeState: 'moderated' });
  });
});
