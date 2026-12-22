import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { WizardStepIndicator, type WizardIndicatorStep } from './wizard-step-indicator';

const STEPS: WizardIndicatorStep[] = [
  { key: 'a', label: 'First' },
  { key: 'b', label: 'Second' },
  { key: 'c', label: 'Third' },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WizardStepIndicator],
  template: `<qt-wizard-step-indicator [steps]="steps" [current]="current()" />`,
})
class Host {
  readonly steps = STEPS;
  readonly current = signal(1);
}

describe('WizardStepIndicator', () => {
  afterEach(() => clearBody());

  it('draws every step label inside the progress nav', () => {
    const { element } = mount(Host);
    const nav = element.querySelector('nav')!;
    expect(nav.getAttribute('aria-label')).toBe('Wizard progress');
    expect(nav.className).toBe('flex items-center justify-center gap-1 sm:gap-2 mb-6');
    for (const step of STEPS) expect(byText(step.label, nav)).toBeTruthy();
  });

  it('marks only the current step with aria-current', () => {
    const { element } = mount(Host);
    const current = element.querySelectorAll('[aria-current="step"]');
    expect(current).toHaveLength(1);
    expect(current[0].textContent).toBe('2');
  });

  it('numbers the steps after the current one and ticks those before', () => {
    const { element } = mount(Host);
    expect(element.textContent).not.toContain('1');
    expect(element.textContent).toContain('3');
    const tick = element.querySelector('.qt-icon')!;
    expect(tick.getAttribute('data-icon')).toBe('check');
    expect([...tick.classList].sort()).toEqual(['h-4', 'qt-icon', 'w-4']);
    expect(element.querySelectorAll('.qt-icon')).toHaveLength(1);
  });

  it('rings the current step, fills those done and mutes those to come', () => {
    const { element } = mount(Host);
    const circles = [...element.querySelectorAll('.rounded-full')].map((circle) => [...circle.classList]);
    const shared = ['flex', 'items-center', 'justify-center', 'w-8', 'h-8', 'rounded-full', 'qt-label', 'transition-colors'];
    for (const circle of circles) expect(circle).toEqual(expect.arrayContaining(shared));
    expect(circles[0]).toEqual(expect.arrayContaining(['qt-bg-primary', 'qt-text-overlay']));
    expect(circles[1]).toEqual(expect.arrayContaining(['qt-bg-primary/10', 'ring-2', 'qt-ring-brand', 'qt-text-primary']));
    expect(circles[2]).toEqual(expect.arrayContaining(['qt-bg-muted', 'qt-text-muted']));
    expect(circles.map((circle) => circle.length)).toEqual([10, 12, 10]);
  });

  it('sets the current label apart', () => {
    const { element } = mount(Host);
    const labels = STEPS.map((step) => [...byText(step.label, element).classList].sort());
    expect(labels[0]).toEqual(['hidden', 'mt-1', 'qt-text-muted', 'qt-text-xs', 'sm:block']);
    expect(labels[1]).toEqual(['font-medium', 'hidden', 'mt-1', 'qt-text-primary', 'qt-text-xs', 'sm:block']);
    expect(labels[2]).toEqual(labels[0]);
  });

  it('joins the steps with a line, filled up to the current step', () => {
    const { element } = mount(Host);
    const lines = [...element.querySelectorAll('.h-0\\.5')].map((line) => [...line.classList].sort());
    expect(lines).toEqual([
      ['h-0.5', 'mx-1', 'qt-bg-primary', 'sm:w-10', 'transition-colors', 'w-6'],
      ['h-0.5', 'mx-1', 'qt-bg-muted', 'sm:w-10', 'transition-colors', 'w-6'],
    ]);
  });

  it('follows the wizard as it moves on', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.current.set(2);
    await settle(fixture);
    expect(element.querySelector('[aria-current="step"]')!.textContent).toBe('3');
    expect(element.querySelectorAll('.qt-icon')).toHaveLength(2);
  });
});
