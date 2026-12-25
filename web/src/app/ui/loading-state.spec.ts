import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { LoadingState } from './loading-state';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LoadingState],
  template: `<qt-loading-state />`,
})
class DefaultHost {}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LoadingState],
  template: `<qt-loading-state class="custom-class" [message]="message()" />`,
})
class Host {
  readonly message = signal('Loading');
}

describe('LoadingState', () => {
  afterEach(() => clearBody());

  it('renders a spinner by default', () => {
    const { element } = mount(DefaultHost);
    expect(element.querySelector('div.qt-spinner')).not.toBeNull();
  });

  it('renders default message', () => {
    const { element } = mount(DefaultHost);
    expect(byText('Loading...', element).tagName).toBe('P');
  });

  it('renders custom message', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.message.set('Saving your changes...');
    await settle(fixture);
    expect(byText('Saving your changes...', element)).toBeTruthy();
  });

  it('renders the spinner beside the message', () => {
    const { element } = mount(Host);
    const column = element.querySelector('qt-loading-state > div')!;
    expect(column.className).toBe('flex flex-col items-center gap-3');
    expect(column.querySelector('.qt-spinner')).not.toBeNull();
    expect(byText('Loading', column)).toBeTruthy();
  });

  it('applies a class written on it to the container', () => {
    const { element } = mount(Host);
    const wrapper = element.firstElementChild!;
    expect(wrapper.classList.contains('custom-class')).toBe(true);
    expect(wrapper.classList.contains('qt-loading-state')).toBe(true);
  });

  it('centres content with the loading-state layout by default', () => {
    const { element } = mount(DefaultHost);
    expect(element.firstElementChild!.className).toBe('qt-loading-state');
  });

  it('applies qt-text-secondary to message', () => {
    const { element } = mount(Host);
    expect(byText('Loading', element).className).toBe('text-sm qt-text-secondary');
  });

  it('applies the brand colour to spinner', () => {
    const { element } = mount(DefaultHost);
    expect(element.querySelector('.qt-spinner')!.className).toBe('qt-spinner qt-text-brand');
  });

  it('does not render message when it is empty', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.message.set('');
    await settle(fixture);
    expect(element.querySelector('.qt-spinner')).not.toBeNull();
    expect(element.querySelector('p')).toBeNull();
  });
});
