import { clearBody } from '../../testing/dom';
import { ResumeCard } from './resume-card';
import { mountHome, recentChat, words } from './spec-fixtures';

describe('ResumeCard', () => {
  afterEach(clearBody);

  it('shows the title in full as a link, and one Resume button named for the chat', () => {
    const { element } = mountHome(ResumeCard, { chat: recentChat({ id: 'chat-9', title: 'Supper' }) });
    expect(element.querySelector('section')?.getAttribute('data-section')).toBe('resume');
    expect(words(element.querySelector('h2.qt-homepage-section-title'))).toBe('Where You Left Off');
    const title = element.querySelector('h3.qt-homepage-resume-title a');
    expect([title?.getAttribute('href'), title?.textContent]).toEqual(['/salon/chat-9', 'Supper']);
    const resume = element.querySelector('.qt-homepage-resume-actions a.qt-button-primary');
    expect([resume?.getAttribute('href'), resume?.getAttribute('aria-label'), words(resume)]).toEqual([
      '/salon/chat-9',
      'Resume Supper',
      'Resume',
    ]);
  });

  it('hangs the story background when the chat has one, out of the tab order and the accessibility tree', () => {
    const { element } = mountHome(ResumeCard, { chat: recentChat({ storyBackgroundUrl: '/files/bg.webp' }) });
    const picture = element.querySelector('.qt-homepage-resume-picture')!;
    expect(picture.querySelector('img')?.getAttribute('src')).toBe('/files/bg.webp');
    expect(picture.querySelector('img')?.getAttribute('alt')).toBe('');
    expect(picture.querySelector('qt-avatar-stack')).toBeNull();
    expect([picture.getAttribute('tabindex'), picture.getAttribute('aria-hidden')]).toEqual(['-1', 'true']);
  });

  it('shows the cast instead when there is no story background', () => {
    const { element } = mountHome(ResumeCard, { chat: recentChat() });
    expect(words(element.querySelector('.qt-homepage-resume-picture qt-avatar-stack'))).toBe('A');
  });

  it('says who is in it, where it is filed, how long it runs and where things stand', () => {
    const chat = recentChat({
      project: { id: 'p1', name: 'The Estate' },
      _count: { messages: 1 },
      summaryExcerpt: 'The bridge is down and the ford is rising.',
    });
    const { element, fixture } = mountHome(ResumeCard, { chat });
    expect(words(element.querySelector('.qt-card-subtitle'))).toBe('Alice · The Estate');
    expect(words(element.querySelector('.qt-homepage-resume-actions .qt-meta'))).toBe('1 message');
    expect(words(element.querySelector('.qt-homepage-section-header .qt-meta'))).toBe('just now');
    expect(words(element.querySelector('p.qt-homepage-resume-excerpt'))).toBe('The bridge is down and the ford is rising.');

    fixture.componentRef.setInput('chat', recentChat());
    fixture.detectChanges();
    expect(words(element.querySelector('.qt-card-subtitle'))).toBe('Alice');
    expect(element.querySelector('.qt-homepage-resume-excerpt')).toBeNull();
  });
});
