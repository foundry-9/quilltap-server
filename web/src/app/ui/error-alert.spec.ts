import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { ErrorAlert } from './error-alert';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ErrorAlert],
  template: `<qt-error-alert [message]="message()" [retryable]="retryable()" [rootClass]="rootClass()" (retried)="retries.set(retries() + 1)" />`,
})
class Host {
  readonly message = signal('Something went wrong');
  readonly retryable = signal(false);
  readonly rootClass = signal('');
  readonly retries = signal(0);
}

async function render(set: (host: Host) => void = () => {}) {
  const mounted = mount(Host);
  set(mounted.fixture.componentInstance);
  await settle(mounted.fixture);
  return mounted;
}

describe('ErrorAlert', () => {
  afterEach(() => clearBody());

  it('renders error message', async () => {
    const { element } = await render();
    expect(byText('Something went wrong', element)).toBeTruthy();
  });

  it('does not render retry button when it is not retryable', async () => {
    const { element } = await render();
    expect(element.querySelector('button')).toBeNull();
  });

  it('renders retry button when retryable', async () => {
    const { element } = await render((host) => host.retryable.set(true));
    const button = byText('Retry', element);
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
  });

  it('emits retried when retry button is clicked', async () => {
    const { fixture, element } = await render((host) => host.retryable.set(true));
    byText('Retry', element).click();
    expect(fixture.componentInstance.retries()).toBe(1);
  });

  it('applies qt-alert-error class', async () => {
    const { element } = await render();
    expect(element.querySelector('qt-error-alert > div.qt-alert-error')).not.toBeNull();
  });

  it('applies custom class to the alert', async () => {
    const { element } = await render((host) => host.rootClass.set('custom-class'));
    expect(element.querySelector('.qt-alert-error')!.classList.contains('custom-class')).toBe(true);
  });

  it('applies qt-button-ghost class to retry button', async () => {
    const { element } = await render((host) => host.retryable.set(true));
    expect(element.querySelector('button')!.className).toBe('qt-button-ghost qt-button-sm flex-shrink-0');
  });

  it('displays message as semantic label text', async () => {
    const { element } = await render((host) => host.message.set('Error occurred'));
    const paragraph = element.querySelector('p.qt-label')!;
    expect(paragraph.textContent).toBe('Error occurred');
    expect(paragraph.parentElement!.className).toBe('flex-1');
  });

  it('renders with long error message', async () => {
    const longMessage =
      'This is a very long error message that explains what went wrong in detail and provides helpful information to the user';
    const { element } = await render((host) => host.message.set(longMessage));
    expect(byText(longMessage, element)).toBeTruthy();
  });

  it('renders with special characters in message', async () => {
    const message = 'Failed to save: "user data" (error 404)';
    const { element } = await render((host) => host.message.set(message));
    expect(element.querySelector('.qt-label')!.textContent).toBe(message);
  });

  it('allows multiple retry attempts', async () => {
    const { fixture, element } = await render((host) => host.retryable.set(true));
    const button = byText('Retry', element);
    button.click();
    button.click();
    button.click();
    expect(fixture.componentInstance.retries()).toBe(3);
  });

  it('maintains flex layout for content alignment', async () => {
    const { element } = await render((host) => host.retryable.set(true));
    expect(element.querySelector('.qt-alert-error > div')!.className).toBe('flex items-center justify-between gap-4');
  });
});
