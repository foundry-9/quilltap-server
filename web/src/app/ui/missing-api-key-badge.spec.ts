import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { MissingApiKeyBadge } from './missing-api-key-badge';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MissingApiKeyBadge],
  template: `
    <qt-missing-api-key-badge data-testid="plain" />
    <qt-missing-api-key-badge data-testid="custom" class="ml-2" [message]="message()" />
  `,
})
class Host {
  readonly message = signal('Key Missing');
}

describe('MissingApiKeyBadge', () => {
  afterEach(() => clearBody());

  it('warns that there is no API key', () => {
    const { element } = mount(Host);
    const badge = element.querySelector('[data-testid="plain"]')!;
    expect(badge.textContent).toBe('⚠️ No API Key');
    expect(badge.className).toBe('qt-badge-warning');
  });

  it('takes a custom message and keeps a class written on it', async () => {
    const { fixture, element } = mount(Host);
    const badge = element.querySelector('[data-testid="custom"]')!;
    expect(badge.textContent).toBe('⚠️ Key Missing');
    expect([...badge.classList].sort()).toEqual(['ml-2', 'qt-badge-warning']);

    fixture.componentInstance.message.set('No key for this provider');
    await settle(fixture);
    expect(badge.textContent).toBe('⚠️ No key for this provider');
  });
});
