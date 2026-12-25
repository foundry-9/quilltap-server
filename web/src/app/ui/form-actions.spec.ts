import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { FormActions } from './form-actions';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormActions],
  template: `
    <qt-form-actions
      [submitLabel]="submitLabel()"
      [cancelLabel]="cancelLabel()"
      [loading]="loading()"
      [disabled]="disabled()"
      [type]="type()"
      [submittable]="submittable()"
      (cancelled)="cancels.set(cancels() + 1)"
      (submitted)="submits.set(submits() + 1)"
    />
  `,
})
class Host {
  readonly submitLabel = signal('Save');
  readonly cancelLabel = signal('Cancel');
  readonly loading = signal(false);
  readonly disabled = signal(false);
  readonly type = signal<'button' | 'submit'>('button');
  readonly submittable = signal(true);
  readonly cancels = signal(0);
  readonly submits = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FormActions],
  template: `<qt-form-actions />`,
})
class DefaultHost {}

async function render(set: (host: Host) => void = () => {}) {
  const mounted = mount(Host);
  set(mounted.fixture.componentInstance);
  await settle(mounted.fixture);
  const buttons = [...mounted.element.querySelectorAll('button')];
  return { ...mounted, host: mounted.fixture.componentInstance, cancel: buttons[0], submit: buttons[1] as HTMLButtonElement | undefined };
}

describe('FormActions', () => {
  afterEach(() => clearBody());

  it('renders cancel button', async () => {
    const { cancel } = await render();
    expect(cancel.textContent).toBe('Cancel');
  });

  it('renders submit button when there is a submit action', async () => {
    const { submit } = await render();
    expect(submit!.textContent).toBe('Save');
  });

  it('does not render submit button when there is no submit action and type is not submit', async () => {
    const { element, submit } = await render((host) => host.submittable.set(false));
    expect(submit).toBeUndefined();
    expect(element.querySelectorAll('button')).toHaveLength(1);
  });

  it('renders submit button when type="submit" even without a submit action', async () => {
    const { submit } = await render((host) => {
      host.submittable.set(false);
      host.type.set('submit');
      host.submitLabel.set('Create');
    });
    expect(submit!.textContent).toBe('Create');
  });

  it('emits cancelled when cancel button is clicked', async () => {
    const { host, cancel } = await render();
    cancel.click();
    expect(host.cancels()).toBe(1);
  });

  it('emits submitted when submit button is clicked', async () => {
    const { host, submit } = await render();
    submit!.click();
    expect(host.submits()).toBe(1);
  });

  it('uses custom submit label', async () => {
    const { submit } = await render((host) => host.submitLabel.set('Create'));
    expect(submit!.textContent).toBe('Create');
  });

  it('uses custom cancel label', async () => {
    const { cancel } = await render((host) => host.cancelLabel.set('Close'));
    expect(cancel.textContent).toBe('Close');
  });

  it('uses default labels', () => {
    const { element } = mount(DefaultHost);
    expect([...element.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel', 'Save']);
  });

  it('disables buttons when loading', async () => {
    const { cancel, submit } = await render((host) => host.loading.set(true));
    expect(cancel.disabled).toBe(true);
    expect(submit!.disabled).toBe(true);
  });

  it('disables only the submit button when disabled', async () => {
    const { cancel, submit } = await render((host) => host.disabled.set(true));
    // Cancel button only disables during loading, not when form is invalid
    expect(cancel.disabled).toBe(false);
    expect(submit!.disabled).toBe(true);
  });

  it('shows loading state on submit button', async () => {
    const { submit } = await render((host) => host.loading.set(true));
    expect(submit!.disabled).toBe(true);
    expect(submit!.textContent).toBe('Save');
    const wrap = submit!.querySelector('span')!;
    expect(wrap.className).toBe('flex items-center gap-2');
    expect(wrap.querySelector('span.qt-spinner-sm')).not.toBeNull();
  });

  it('draws no spinner when it is not loading', async () => {
    const { submit } = await render();
    expect(submit!.querySelector('span')).toBeNull();
  });

  it('applies qt-button-secondary to cancel button', async () => {
    const { cancel } = await render();
    expect(cancel.className).toBe('qt-button-secondary');
  });

  it('applies qt-button-primary to submit button', async () => {
    const { submit } = await render();
    expect(submit!.className).toBe('qt-button-primary');
  });

  it('renders cancel button with type="button"', async () => {
    const { cancel } = await render((host) => host.type.set('submit'));
    expect(cancel.getAttribute('type')).toBe('button');
  });

  it('renders submit button with default type="button"', async () => {
    const { submit } = await render();
    expect(submit!.getAttribute('type')).toBe('button');
  });

  it('renders submit button with type="submit" when specified', async () => {
    const { submit } = await render((host) => host.type.set('submit'));
    expect(submit!.getAttribute('type')).toBe('submit');
  });

  it('prevents interaction when loading', async () => {
    const { host, cancel, submit } = await render((h) => h.loading.set(true));
    cancel.click();
    submit!.click();
    expect(host.cancels()).toBe(0);
    expect(host.submits()).toBe(0);
  });

  it('uses gap-2 for spacing between buttons', async () => {
    const { element } = await render();
    expect(element.querySelector('.flex')!.classList.contains('gap-2')).toBe(true);
  });

  it('aligns buttons to the end, on the host itself', async () => {
    const { element } = await render();
    const wrapper = element.querySelector('.flex')!;
    expect(wrapper.tagName).toBe('QT-FORM-ACTIONS');
    expect(wrapper.className).toBe('flex gap-2 justify-end');
  });
});
