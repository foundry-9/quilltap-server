import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody, mount } from '../testing/dom';
import { BrandName } from './brand-name';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrandName],
  template: `<h1>About <qt-brand-name /></h1><p><qt-brand-name class="text-lg" /></p>`,
})
class Host {}

describe('BrandName', () => {
  afterEach(() => clearBody());

  it('writes the name in the brand font', () => {
    const { element } = mount(Host);
    const name = element.querySelector('h1 qt-brand-name')!;
    expect(name.textContent).toBe('Quilltap');
    expect(name.className).toBe('qt-font-brand');
    expect(element.querySelector('h1')!.textContent).toBe('About Quilltap');
  });

  it('keeps a class written on it beside the brand font', () => {
    const { element } = mount(Host);
    const name = element.querySelector('p qt-brand-name')!;
    expect([...name.classList].sort()).toEqual(['qt-font-brand', 'text-lg']);
  });
});
