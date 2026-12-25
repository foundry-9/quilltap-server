import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { Spinner } from './spinner';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Spinner],
  template: `<span class="qt-text-brand"><qt-spinner [svgClass]="svgClass()" /></span>`,
})
class Host {
  readonly svgClass = signal('');
}

describe('Spinner', () => {
  afterEach(() => clearBody());

  it('draws a turning ring and arc that take the colour of the text around them', () => {
    const { element } = mount(Host);
    const svg = element.querySelector('svg')!;
    expect(svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg.getAttribute('class')).toBe('animate-spin');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');

    const circle = svg.querySelector('circle')!;
    expect(circle.getAttribute('class')).toBe('opacity-25');
    expect(circle.getAttribute('stroke')).toBe('currentColor');
    expect(circle.getAttribute('stroke-width')).toBe('4');
    expect(['cx', 'cy', 'r'].map((name) => circle.getAttribute(name))).toEqual(['12', '12', '10']);

    const path = svg.querySelector('path')!;
    expect(path.getAttribute('class')).toBe('opacity-75');
    expect(path.getAttribute('fill')).toBe('currentColor');
    expect(path.getAttribute('d')).toMatch(/^M4 12a8 8 0 018-8V0C5\.373/);
  });

  it('puts the size and colour classes on the drawing, after animate-spin', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.svgClass.set('w-5 h-5 qt-text-brand');
    await settle(fixture);
    const classes = [...element.querySelector('svg')!.classList];
    expect(classes).toEqual(expect.arrayContaining(['animate-spin', 'w-5', 'h-5', 'qt-text-brand']));
    expect(classes).toHaveLength(4);
  });

  it('holds the drawing in a host with no box of its own', () => {
    const { element } = mount(Host);
    expect(element.querySelector('qt-spinner')!.className).toBe('contents');
  });
});
