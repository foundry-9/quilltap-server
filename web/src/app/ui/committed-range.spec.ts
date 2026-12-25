import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { CommittedRangeInput, committedRange } from './committed-range';

/** A volume slider that saves when the operator lets go. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CommittedRangeInput],
  template: `
    <input type="range" min="0" max="100" aria-label="Volume" [qtCommittedRange]="volume" />
    <span data-testid="label">{{ volume.value() }}</span>
  `,
})
class Slider {
  readonly persisted = signal(40);
  commit = vi.fn<(value: number) => void | Promise<unknown>>();
  readonly volume = committedRange({
    persisted: this.persisted,
    commit: (value) => this.commit(value),
  });
}

describe('committedRange', () => {
  afterEach(() => clearBody());

  /** The event a slider sends for each step, carrying its value. */
  function step(value: string): Event {
    const input = document.createElement('input');
    input.value = value;
    const event = new Event('input');
    Object.defineProperty(event, 'target', { value: input });
    return event;
  }

  it('shows the persisted value while nothing is pending', () => {
    const persisted = signal(40);
    const range = committedRange({ persisted, commit: vi.fn() });
    expect(range.value()).toBe(40);
    persisted.set(55);
    expect(range.value()).toBe(55);
  });

  it('shows each step live without saving it', () => {
    const commit = vi.fn();
    const range = committedRange({ persisted: () => 40, commit });
    range.change(step('41'));
    range.change(step('42'));
    expect(range.value()).toBe(42);
    expect(commit).not.toHaveBeenCalled();
  });

  it('saves once on release, however many release events fire', () => {
    const commit = vi.fn();
    const range = committedRange({ persisted: () => 40, commit });
    range.change(step('60'));
    // One release: pointerup, mouseup, then blur.
    range.flush();
    range.flush();
    range.flush();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith(60);
  });

  it('does nothing on a release with no change pending', () => {
    const commit = vi.fn();
    const range = committedRange({ persisted: () => 40, commit });
    range.flush();
    expect(commit).not.toHaveBeenCalled();
    expect(range.value()).toBe(40);
  });

  it('does not save a value dragged back to where it was', () => {
    const commit = vi.fn();
    const range = committedRange({ persisted: () => 40, commit });
    range.change(step('70'));
    range.change(step('40'));
    range.flush();
    expect(commit).not.toHaveBeenCalled();
    expect(range.value()).toBe(40);
  });

  it('follows the persisted value again after a synchronous save', () => {
    const persisted = signal(40);
    const range = committedRange({ persisted, commit: (value) => persisted.set(value) });
    range.change(step('60'));
    range.flush();
    expect(range.value()).toBe(60);
    persisted.set(10);
    expect(range.value()).toBe(10);
  });

  it('keeps the committed value on screen until the save settles', async () => {
    const persisted = signal(40);
    let finish: () => void = () => {};
    const range = committedRange({
      persisted,
      commit: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    range.change(step('60'));
    range.flush();
    expect(range.value()).toBe(60);

    persisted.set(60);
    finish();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(range.value()).toBe(60);
    persisted.set(15);
    expect(range.value()).toBe(15);
  });

  it('snaps back when the save fails', async () => {
    const range = committedRange({ persisted: () => 40, commit: () => Promise.reject(new Error('no')) });
    range.change(step('60'));
    range.flush();
    expect(range.value()).toBe(60);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(range.value()).toBe(40);
  });

  it('snaps back when the save throws at once', () => {
    const range = committedRange({
      persisted: () => 40,
      commit: () => {
        throw new Error('no');
      },
    });
    range.change(step('60'));
    expect(() => range.flush()).not.toThrow();
    expect(range.value()).toBe(40);
  });

  it('keeps a newer change on screen when an older save settles', async () => {
    let finish: () => void = () => {};
    const range = committedRange({
      persisted: () => 40,
      commit: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    range.change(step('60'));
    range.flush();
    range.change(step('75'));
    finish();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(range.value()).toBe(75);
  });

  it('clamps or snaps each step through normalize', () => {
    const commit = vi.fn();
    const range = committedRange({
      persisted: () => 40,
      commit,
      normalize: (value) => Math.min(50, Math.round(value / 5) * 5),
    });
    range.change(step('43'));
    expect(range.value()).toBe(45);
    range.change(step('98'));
    expect(range.value()).toBe(50);
    range.flush();
    expect(commit).toHaveBeenCalledWith(50);
  });

  it('ignores a step that is not a number', () => {
    const commit = vi.fn();
    const range = committedRange({ persisted: () => 40, commit });
    range.change(step('abc'));
    range.flush();
    expect(range.value()).toBe(40);
    expect(commit).not.toHaveBeenCalled();
  });

  describe('on its input', () => {
    function slide(input: HTMLInputElement, value: string): void {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }

    it('shows the value on the slider and its label, live', async () => {
      const { fixture, element } = mount(Slider);
      await settle(fixture);
      const input = element.querySelector('input')!;
      const label = element.querySelector('[data-testid="label"]')!;
      expect(input.value).toBe('40');
      expect(label.textContent).toBe('40');

      slide(input, '63');
      await settle(fixture);
      expect(label.textContent).toBe('63');
      expect(fixture.componentInstance.commit).not.toHaveBeenCalled();
    });

    it.each(['pointerup', 'mouseup', 'touchend', 'keyup', 'blur'])('saves on %s', async (release) => {
      const { fixture, element } = mount(Slider);
      await settle(fixture);
      const input = element.querySelector('input')!;
      slide(input, '63');
      input.dispatchEvent(new Event(release, { bubbles: true }));
      expect(fixture.componentInstance.commit).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.commit).toHaveBeenCalledWith(63);
    });

    it('puts the slider back when a save throws at once', async () => {
      const { fixture, element } = mount(Slider);
      fixture.componentInstance.commit.mockImplementation(() => {
        throw new Error('no');
      });
      await settle(fixture);
      const input = element.querySelector('input')!;
      // The step and the release land before anything is drawn again.
      slide(input, '63');
      input.dispatchEvent(new Event('pointerup', { bubbles: true }));
      await settle(fixture);
      expect(input.value).toBe('40');
    });

    it('follows the persisted value', async () => {
      const { fixture, element } = mount(Slider);
      await settle(fixture);
      fixture.componentInstance.persisted.set(72);
      await settle(fixture);
      expect(element.querySelector('input')!.value).toBe('72');
      expect(element.querySelector('[data-testid="label"]')!.textContent).toBe('72');
    });

    it('saves a keyboard step the way it saves a drag (#259)', async () => {
      const { fixture, element } = mount(Slider);
      await settle(fixture);
      const input = element.querySelector('input')!;
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      slide(input, '41');
      input.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
      expect(fixture.componentInstance.commit).toHaveBeenCalledWith(41);
    });

    it('puts the slider back when a save fails', async () => {
      const { fixture, element } = mount(Slider);
      fixture.componentInstance.commit.mockReturnValue(Promise.reject(new Error('no')));
      await settle(fixture);
      const input = element.querySelector('input')!;
      slide(input, '63');
      input.dispatchEvent(new Event('pointerup', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await settle(fixture);
      expect(input.value).toBe('40');
      expect(element.querySelector('[data-testid="label"]')!.textContent).toBe('40');
    });
  });
});
