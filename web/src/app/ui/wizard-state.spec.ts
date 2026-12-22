import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { wizardState, type WizardStepConfig } from './wizard-state';

type TestStep = 'start' | 'middle' | 'branch1' | 'branch2' | 'end' | 'error';

const basicSteps: Record<TestStep, WizardStepConfig<TestStep>> = {
  start: { next: ['middle'] },
  middle: { prev: 'start', next: ['end'] },
  end: { prev: 'middle', isTerminal: true },
  branch1: {},
  branch2: {},
  error: { isTerminal: true },
};

const branchSteps: Record<TestStep, WizardStepConfig<TestStep>> = {
  start: { next: ['branch1', 'branch2'] },
  branch1: { prev: 'start', next: ['end'] },
  branch2: { prev: 'start', next: ['end'] },
  end: { isTerminal: true },
  middle: {},
  error: {},
};

/** A wizard at a fixed step, as each React case renders it. */
function at(step: TestStep, steps = basicSteps, onStepChange?: (from: TestStep, to: TestStep) => void) {
  const setStep = vi.fn<(step: TestStep) => void>();
  const wizard = wizardState({ initialStep: 'start', steps, onStepChange }, () => step, setStep);
  return { wizard, setStep };
}

/** A wizard whose footer follows its step, the way a dialog would use the helper. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <p data-testid="step">{{ step() }}</p>
    @if (wizard.canGoBack()) {
      <button type="button" (click)="wizard.goBack()">Back</button>
    }
    @if (wizard.canGoNext()) {
      <button type="button" (click)="wizard.goNext()">Next</button>
    }
    @if (wizard.isTerminal()) {
      <button type="button" (click)="wizard.resetStep()">Start over</button>
    }
  `,
})
class Wizard {
  readonly step = signal<TestStep>('start');
  readonly changes: string[] = [];
  readonly wizard = wizardState<TestStep>(
    { initialStep: 'start', steps: basicSteps, onStepChange: (from, to) => this.changes.push(`${from}>${to}`) },
    this.step,
    (step) => this.step.set(step),
  );
}

describe('wizardState', () => {
  afterEach(() => clearBody());

  describe('initialization', () => {
    it('should return all required methods and properties', () => {
      const { wizard } = at('start');
      expect(typeof wizard.goNext).toBe('function');
      expect(typeof wizard.goBack).toBe('function');
      expect(typeof wizard.goTo).toBe('function');
      expect(typeof wizard.resetStep).toBe('function');
      expect(typeof wizard.getPrevStep).toBe('function');
      expect(typeof wizard.getNextSteps).toBe('function');
      expect(typeof wizard.canGoBack()).toBe('boolean');
      expect(typeof wizard.canGoNext()).toBe('boolean');
      expect(typeof wizard.isTerminal()).toBe('boolean');
    });

    it('should correctly identify terminal steps', () => {
      expect(at('start').wizard.isTerminal()).toBe(false);
      expect(at('end').wizard.isTerminal()).toBe(true);
      expect(at('error').wizard.isTerminal()).toBe(true);
    });
  });

  describe('canGoBack and canGoNext', () => {
    it('should return false for canGoBack when no prev step', () => {
      expect(at('start').wizard.canGoBack()).toBe(false);
    });

    it('should return true for canGoBack when prev step exists', () => {
      expect(at('middle').wizard.canGoBack()).toBe(true);
    });

    it('should return false for canGoNext when no next steps', () => {
      expect(at('end').wizard.canGoNext()).toBe(false);
    });

    it('should return true for canGoNext when next steps exist', () => {
      expect(at('start').wizard.canGoNext()).toBe(true);
    });
  });

  describe('goNext', () => {
    it('should navigate to next step', () => {
      const { wizard, setStep } = at('start');
      wizard.goNext();
      expect(setStep).toHaveBeenCalledWith('middle');
    });

    it('should navigate to first next step when multiple options', () => {
      const { wizard, setStep } = at('start', branchSteps);
      wizard.goNext();
      expect(setStep).toHaveBeenCalledWith('branch1');
    });

    it('should navigate to specific next step when specified', () => {
      const { wizard, setStep } = at('start', branchSteps);
      wizard.goNext('branch2');
      expect(setStep).toHaveBeenCalledWith('branch2');
    });

    it('should not navigate when target step is not in next options', () => {
      const { wizard, setStep } = at('start');
      wizard.goNext('end');
      expect(setStep).not.toHaveBeenCalled();
    });

    it('should not navigate when no next steps', () => {
      const { wizard, setStep } = at('end');
      wizard.goNext();
      expect(setStep).not.toHaveBeenCalled();
    });

    it('should call onStepChange callback', () => {
      const onStepChange = vi.fn();
      const { wizard } = at('start', basicSteps, onStepChange);
      wizard.goNext();
      expect(onStepChange).toHaveBeenCalledWith('start', 'middle');
    });
  });

  describe('goBack', () => {
    it('should navigate to previous step', () => {
      const { wizard, setStep } = at('middle');
      wizard.goBack();
      expect(setStep).toHaveBeenCalledWith('start');
    });

    it('should not navigate when no previous step', () => {
      const { wizard, setStep } = at('start');
      wizard.goBack();
      expect(setStep).not.toHaveBeenCalled();
    });

    it('should call onStepChange callback', () => {
      const onStepChange = vi.fn();
      const { wizard } = at('middle', basicSteps, onStepChange);
      wizard.goBack();
      expect(onStepChange).toHaveBeenCalledWith('middle', 'start');
    });
  });

  describe('goTo', () => {
    it('should navigate to any step directly', () => {
      const { wizard, setStep } = at('start');
      wizard.goTo('error');
      expect(setStep).toHaveBeenCalledWith('error');
    });

    it('should call onStepChange callback', () => {
      const onStepChange = vi.fn();
      const { wizard } = at('start', basicSteps, onStepChange);
      wizard.goTo('end');
      expect(onStepChange).toHaveBeenCalledWith('start', 'end');
    });
  });

  describe('resetStep', () => {
    it('should reset to initial step', () => {
      const { wizard, setStep } = at('end');
      wizard.resetStep();
      expect(setStep).toHaveBeenCalledWith('start');
    });

    it('should work from any step', () => {
      const { wizard, setStep } = at('middle');
      wizard.resetStep();
      expect(setStep).toHaveBeenCalledWith('start');
    });

    it('should not report a reset as a step change', () => {
      const onStepChange = vi.fn();
      const { wizard } = at('end', basicSteps, onStepChange);
      wizard.resetStep();
      expect(onStepChange).not.toHaveBeenCalled();
    });
  });

  describe('getPrevStep and getNextSteps', () => {
    it('should return previous step for a given step', () => {
      const { wizard } = at('start');
      expect(wizard.getPrevStep('middle')).toBe('start');
      expect(wizard.getPrevStep('end')).toBe('middle');
      expect(wizard.getPrevStep('start')).toBeUndefined();
    });

    it('should return next steps for a given step', () => {
      const { wizard } = at('start');
      expect(wizard.getNextSteps('start')).toEqual(['middle']);
      expect(wizard.getNextSteps('middle')).toEqual(['end']);
      expect(wizard.getNextSteps('end')).toEqual([]);
    });

    it('should return multiple next steps', () => {
      const { wizard } = at('start', branchSteps);
      expect(wizard.getNextSteps('start')).toEqual(['branch1', 'branch2']);
    });
  });

  describe('complex branching flows', () => {
    it('should handle error recovery flow', () => {
      const errorSteps: Record<TestStep, WizardStepConfig<TestStep>> = {
        start: { next: ['middle'] },
        middle: { prev: 'start', next: ['end', 'error'] },
        end: { isTerminal: true },
        error: { prev: 'middle', isTerminal: true },
        branch1: {},
        branch2: {},
      };

      const failing = at('middle', errorSteps);
      failing.wizard.goNext('error');
      expect(failing.setStep).toHaveBeenCalledWith('error');

      const failed = at('error', errorSteps);
      expect(failed.wizard.isTerminal()).toBe(true);
      expect(failed.wizard.canGoBack()).toBe(true);
      failed.wizard.goBack();
      expect(failed.setStep).toHaveBeenCalledWith('middle');
    });

    it('should handle multi-branch wizard', () => {
      const start = at('start', branchSteps);
      start.wizard.goNext('branch1');
      expect(start.setStep).toHaveBeenCalledWith('branch1');

      const branch1 = at('branch1', branchSteps);
      branch1.wizard.goBack();
      expect(branch1.setStep).toHaveBeenCalledWith('start');

      const again = at('start', branchSteps);
      again.wizard.goNext('branch2');
      expect(again.setStep).toHaveBeenCalledWith('branch2');
    });
  });

  describe('step updates', () => {
    it('should update state when current step changes', () => {
      const step = signal<TestStep>('start');
      const wizard = wizardState({ initialStep: 'start', steps: basicSteps }, step, (next) => step.set(next));
      expect(wizard.canGoBack()).toBe(false);
      step.set('middle');
      expect(wizard.canGoBack()).toBe(true);
    });

    it('should walk a whole wizard on the caller\'s own step', () => {
      const step = signal<TestStep>('start');
      const wizard = wizardState({ initialStep: 'start', steps: basicSteps }, step, (next) => step.set(next));
      wizard.goNext();
      wizard.goNext();
      expect(step()).toBe('end');
      expect(wizard.isTerminal()).toBe(true);
      expect(wizard.canGoNext()).toBe(false);
      wizard.goBack();
      expect(step()).toBe('middle');
      wizard.resetStep();
      expect(step()).toBe('start');
    });
  });

  describe('on a dialog', () => {
    it('shows the buttons each step allows', async () => {
      const { fixture, element } = mount(Wizard);
      await settle(fixture);
      const buttons = () => [...element.querySelectorAll('button')].map((b) => b.textContent?.trim());
      expect(buttons()).toEqual(['Next']);

      byText('Next', element).click();
      await settle(fixture);
      expect(element.querySelector('[data-testid="step"]')?.textContent).toBe('middle');
      expect(buttons()).toEqual(['Back', 'Next']);

      byText('Next', element).click();
      await settle(fixture);
      expect(buttons()).toEqual(['Back', 'Start over']);

      byText('Start over', element).click();
      await settle(fixture);
      expect(element.querySelector('[data-testid="step"]')?.textContent).toBe('start');
      expect(fixture.componentInstance.changes).toEqual(['start>middle', 'middle>end']);
    });
  });
});
