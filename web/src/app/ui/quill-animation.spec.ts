import { ChangeDetectionStrategy, Component } from '@angular/core';
import { afterEach, describe, expect, it } from 'vitest';

import { clearBody, mount } from '../testing/dom';
import { QuillAnimation } from './quill-animation';

@Component({
  selector: 'qt-quill-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [QuillAnimation],
  template: `
    <qt-quill-animation id="plain" />
    <qt-quill-animation id="silent" size="sm" class="ml-2" [label]="null" />
  `,
})
class Host {}

afterEach(clearBody);

describe('qt-quill-animation', () => {
  it('is a large quill named “Writing…” unless told otherwise', () => {
    const { element } = mount(Host);
    const frame = element.querySelector('#plain')!;
    expect([...frame.classList].sort()).toEqual(['h-12', 'inline-flex', 'items-center', 'justify-center', 'w-12']);
    const glyph = frame.querySelector('.qt-thinking-indicator')!;
    expect(glyph.getAttribute('data-icon')).toBe('thinking');
    expect(glyph.getAttribute('role')).toBe('img');
    expect(glyph.getAttribute('aria-label')).toBe('Writing…');
    expect(glyph.classList.contains('w-12')).toBe(true);
  });

  it('is decorative with a null label, and keeps the classes written on it', () => {
    const { element } = mount(Host);
    const frame = element.querySelector('#silent')!;
    expect(frame.classList.contains('ml-2')).toBe(true);
    expect(frame.classList.contains('w-4')).toBe(true);
    const glyph = frame.querySelector('.qt-thinking-indicator')!;
    expect(glyph.getAttribute('aria-hidden')).toBe('true');
    expect(glyph.hasAttribute('aria-label')).toBe(false);
  });
});
