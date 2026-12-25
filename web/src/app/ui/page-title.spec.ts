import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { DEFAULT_TAB_META } from '@/lib/workspace/tab-meta';
import type { TabKind } from '@/lib/workspace/types';

import { clearBody, mount, settle } from '../testing/dom';
import { HelpTopics } from './help-topic-button';
import { PageTitle, PageTitleLeading } from './page-title';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PageTitle, PageTitleLeading],
  template: `
    <qt-page-title [kind]="kind()" [headingClass]="headingClass()" [visuallyHidden]="hidden()">
      @if (leading()) {
        <span qtPageTitleLeading data-testid="leading"></span>
      }
    </qt-page-title>
  `,
})
class Host {
  readonly kind = signal<TabKind>('settings');
  readonly headingClass = signal('qt-heading-1');
  readonly leading = signal(false);
  readonly hidden = signal(false);
}

/** S13.P6: the help button sits beside the `<h1>`, never inside it. */
describe('qt-page-title', () => {
  const openHelpTopic = vi.fn();
  const help = [{ provide: HelpTopics, useValue: { openHelpTopic } }];

  beforeEach(() => openHelpTopic.mockReset());
  afterEach(() => clearBody());

  it('draws the button beside the heading and opens the row’s help page', async () => {
    const { fixture, element } = mount(Host, help);
    await settle(fixture);

    const heading = element.querySelector('h1') as HTMLElement;
    expect(heading.className).toBe('qt-heading-1');
    expect(heading.textContent).toBe('Settings · The Foundry');
    expect(heading.querySelector('.qt-page-title-house')?.textContent).toBe('· The Foundry');

    const button = element.querySelector('button[aria-label="Help: Settings"]') as HTMLButtonElement;
    expect(heading.contains(button)).toBe(false);
    expect(button.parentElement?.parentElement?.className).toBe('flex items-center gap-2 min-w-0');
    expect(heading.parentElement).toBe(button.parentElement?.parentElement);
    expect(button.classList.contains('qt-button-icon')).toBe(true);
    expect(button.classList.contains('qt-button-ghost')).toBe(true);
    expect(button.querySelector('[data-icon="help"]')).not.toBeNull();

    button.click();
    expect(openHelpTopic).toHaveBeenCalledWith('settings');
  });

  it('draws no button for a row with no help page', async () => {
    expect(DEFAULT_TAB_META['generate-image'].help).toBeUndefined();
    const { fixture, element } = mount(Host, help);
    fixture.componentInstance.kind.set('generate-image');
    fixture.componentInstance.headingClass.set('qt-heading-2');
    await settle(fixture);

    const heading = element.querySelector('h1') as HTMLElement;
    expect(heading.textContent).toBe('Generate Image');
    expect(heading.className).toBe('qt-heading-2');
    expect(heading.querySelector('.qt-page-title-house')).toBeNull();
    expect(heading.parentElement?.tagName).toBe('QT-PAGE-TITLE');
    expect(element.querySelector('button')).toBeNull();
  });

  it('draws no button where no help is provided', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.kind.set('aurora');
    fixture.componentInstance.headingClass.set('qt-page-title');
    await settle(fixture);

    expect(element.querySelector('h1')?.textContent).toBe('Characters · Aurora');
    expect(element.querySelector('button')).toBeNull();
  });

  it('draws the heading alone, for a screen reader, when visually hidden', async () => {
    const { fixture, element } = mount(Host, help);
    fixture.componentInstance.hidden.set(true);
    await settle(fixture);

    const headings = element.querySelectorAll('h1');
    expect(headings).toHaveLength(1);
    expect(headings[0].className).toBe('sr-only');
    expect(headings[0].textContent).toBe('Settings · The Foundry');
    expect(element.querySelector('button')).toBeNull();
  });

  it('draws what leads inside the heading, before the label', async () => {
    const { fixture, element } = mount(Host, help);
    fixture.componentInstance.leading.set(true);
    await settle(fixture);

    const heading = element.querySelector('h1') as HTMLElement;
    expect(heading.firstElementChild?.getAttribute('data-testid')).toBe('leading');
    expect(heading.textContent).toBe('Settings · The Foundry');
  });
});
