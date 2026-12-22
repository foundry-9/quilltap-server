import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { HelpTopicButton, HelpTopics } from './help-topic-button';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HelpTopicButton],
  template: `<qt-help-topic-button slug="api-keys-settings" topic="API Keys" />`,
})
class Host {}

describe('qt-help-topic-button', () => {
  afterEach(() => clearBody());

  it('is a named icon button that opens its help page', async () => {
    const openHelpTopic = vi.fn();
    const { fixture, element } = mount(Host, [{ provide: HelpTopics, useValue: { openHelpTopic } }]);
    await settle(fixture);

    const button = element.querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('type')).toBe('button');
    expect(button.className).toBe('qt-button-icon qt-button-ghost flex-shrink-0');
    expect(button.getAttribute('aria-label')).toBe('Help: API Keys');
    expect(button.getAttribute('title')).toBe('Help: API Keys');
    const icon = button.querySelector('[data-icon="help"]');
    expect(icon?.classList.contains('w-4')).toBe(true);
    expect(icon?.classList.contains('h-4')).toBe(true);

    button.click();
    expect(openHelpTopic).toHaveBeenCalledTimes(1);
    expect(openHelpTopic).toHaveBeenCalledWith('api-keys-settings');
  });

  it('draws nothing where no help is provided', async () => {
    const { fixture, element } = mount(Host);
    await settle(fixture);
    expect(element.querySelector('button')).toBeNull();
  });
});
