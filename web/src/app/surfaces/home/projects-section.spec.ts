import { clearBody } from '../../testing/dom';
import { ProjectsSection } from './projects-section';
import { mountHome, project, words } from './spec-fixtures';

describe('ProjectsSection', () => {
  afterEach(clearBody);

  it('draws a tile for each project, with the way in and a new chat in it', () => {
    const projects = [project({ id: 'p-1', name: 'One', chatCount: 1 }), project({ id: 'p-2', name: 'Two', description: null, color: null })];
    const { element } = mountHome(ProjectsSection, { projects });
    expect(element.querySelector('section')?.getAttribute('data-section')).toBe('projects');
    expect(words(element.querySelector('h2'))).toBe('Projects');
    expect(element.querySelector('.qt-homepage-section-link')?.getAttribute('href')).toBe('/prospero');

    const [one, two] = [...element.querySelectorAll('.qt-homepage-row')];
    const [open, chat] = [...one!.querySelectorAll('a')];
    expect([open!.getAttribute('href'), open!.getAttribute('title')]).toEqual(['/prospero/p-1', 'A test project']);
    expect(words(one!.querySelector('.qt-card-title'))).toBe('One');
    expect(words(one!.querySelector('.qt-meta'))).toBe('1 chat · just now');
    expect(one!.querySelector<HTMLElement>('[data-icon="folder"]')!.style.color).toBe('rgb(255, 0, 0)');
    expect([chat!.getAttribute('href'), chat!.getAttribute('title'), chat!.getAttribute('aria-label')]).toEqual([
      '/salon/new?projectId=p-1',
      'Start a new chat in One',
      'Start a new chat in One',
    ]);

    expect(two!.querySelector('a')!.hasAttribute('title')).toBe(false);
    expect(words(two!.querySelector('.qt-meta'))).toBe('5 chats · just now');
    expect(two!.querySelector<HTMLElement>('[data-icon="folder"]')!.style.color).toBe('');
  });

  it('draws nothing when there are no projects', () => {
    const { element } = mountHome(ProjectsSection, { projects: [] });
    expect(element.children).toHaveLength(0);
  });
});
