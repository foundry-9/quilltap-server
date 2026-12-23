import { clearBody } from '../../testing/dom';
import { mountHome, words } from './spec-fixtures';
import { WelcomeSection } from './welcome-section';

describe('WelcomeSection', () => {
  afterEach(clearBody);

  it('greets the operator by name, in one h1 line', () => {
    const { element } = mountHome(WelcomeSection, { displayName: 'Ottoline' });
    const heading = element.querySelector('.qt-homepage-welcome > h1.qt-heading-2');
    expect(words(heading)).toBe('Welcome back, Ottoline!');
    expect(heading?.querySelector('span.qt-text-brand')?.textContent).toBe('Ottoline');
    expect(element.querySelector('p')).toBeNull();
  });

  it('greets a first visit without the "back"', () => {
    const { element } = mountHome(WelcomeSection, { displayName: 'Ottoline', firstVisit: true });
    expect(words(element.querySelector('h1'))).toBe('Welcome to Quilltap, Ottoline!');
  });
});
