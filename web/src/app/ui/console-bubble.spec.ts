import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody, mount } from '../testing/dom';
import { ConsoleBubble } from './console-bubble';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConsoleBubble],
  template: `
    <qt-console-bubble side="assistant"><i qtConsoleAvatar>A</i><p>Good evening.</p></qt-console-bubble>
    <qt-console-bubble side="user"><p>Hello.</p></qt-console-bubble>
  `,
})
class Host {}

afterEach(() => clearBody());

it('draws the speaker, the tail and the words, turned about for the person’s own', () => {
  const { element } = mount(Host);
  const [theirs, mine] = element.querySelectorAll('.flex');
  expect([...theirs.children].map((child) => child.localName)).toEqual(['i', 'svg', 'p']);
  expect(theirs.classList.contains('flex-row')).toBe(true);
  expect(theirs.querySelector('svg')!.getAttribute('class')).toBe('qt-help-tail qt-help-tail-assistant');
  expect(mine.classList.contains('flex-row-reverse')).toBe(true);
  expect(mine.querySelector('svg')!.getAttribute('class')).toBe('qt-help-tail qt-help-tail-user');
  expect(theirs.querySelector('path')!.getAttribute('d')).not.toBe(mine.querySelector('path')!.getAttribute('d'));
});
