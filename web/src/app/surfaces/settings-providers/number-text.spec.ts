import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../testing/dom';
import { NumberText } from './number-text';

@Component({ changeDetection: ChangeDetectionStrategy.OnPush, imports: [NumberText], template: `<input type="number" aria-label="Figure" [qtNumberText]="value()" />` })
class Host {
  readonly value = signal<number | string | null>(0.5);
}

describe('input[qtNumberText]', () => {
  afterEach(() => clearBody());

  it('leaves what was typed alone when it already says the value, and writes any other', async () => {
    const { fixture, element } = mount(Host);
    const box = element.querySelector('input')!;
    await settle(fixture);
    expect(box.value).toBe('0.5');
    box.value = '1.50';
    fixture.componentInstance.value.set(1.5);
    await settle(fixture);
    expect(box.value).toBe('1.50');
    fixture.componentInstance.value.set(2);
    await settle(fixture);
    expect(box.value).toBe('2');
    fixture.componentInstance.value.set(null);
    await settle(fixture);
    expect(box.value).toBe('');
  });
});
