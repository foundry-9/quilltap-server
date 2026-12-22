import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { FirstRunStepNumber } from '@/lib/ui/first-run/first-run-step';

import { clearBody, mount } from '../testing/dom';
import { FirstRunStep } from './first-run-step';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FirstRunStep],
  template: `<qt-first-run-step [step]="step()" />`,
})
class Host {
  readonly step = signal<FirstRunStepNumber>(1);
}

describe('qt-first-run-step', () => {
  afterEach(() => clearBody());

  it('says which of the three steps this is', () => {
    const { fixture, element } = mount(Host);
    const line = element.querySelector('p');

    expect(line?.textContent).toBe('Step 1 of 3');
    expect(line?.className).toBe('qt-text-small qt-text-muted');

    fixture.componentInstance.step.set(3);
    fixture.detectChanges();
    expect(element.querySelector('p')?.textContent).toBe('Step 3 of 3');
  });
});
