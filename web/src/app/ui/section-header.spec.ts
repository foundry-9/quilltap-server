import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { SectionHeader, SectionHeaderIcon } from './section-header';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SectionHeader, SectionHeaderIcon],
  template: `
    <qt-section-header
      title="Characters"
      [count]="count()"
      [level]="level()"
      [actionLabel]="actionLabel()"
      [showAction]="showAction()"
      [secondaryActionLabel]="secondaryActionLabel()"
      [showSecondaryAction]="showSecondaryAction()"
      (acted)="acts.set(acts() + 1)"
      (secondaryActed)="secondaryActs.set(secondaryActs() + 1)"
    >
      <span qtSectionHeaderIcon data-testid="refresh-icon"></span>
    </qt-section-header>
  `,
})
class Host {
  readonly count = signal<number | undefined>(undefined);
  readonly level = signal<'h2' | 'h3'>('h3');
  readonly actionLabel = signal<string | undefined>(undefined);
  readonly showAction = signal(true);
  readonly secondaryActionLabel = signal<string | undefined>(undefined);
  readonly showSecondaryAction = signal(true);
  readonly acts = signal(0);
  readonly secondaryActs = signal(0);
}

async function render(set: (host: Host) => void = () => {}) {
  const mounted = mount(Host);
  set(mounted.fixture.componentInstance);
  await settle(mounted.fixture);
  return { ...mounted, host: mounted.fixture.componentInstance };
}

describe('SectionHeader', () => {
  afterEach(() => clearBody());

  it('renders title', async () => {
    const { element } = await render();
    expect(byText('Characters', element)).toBeTruthy();
  });

  it('renders count in parentheses after title', async () => {
    const { element } = await render((host) => host.count.set(5));
    expect(byText('Characters (5)', element)).toBeTruthy();
  });

  it('renders a count of zero', async () => {
    const { element } = await render((host) => host.count.set(0));
    expect(byText('Characters (0)', element)).toBeTruthy();
  });

  it('renders without count when not provided', async () => {
    const { element } = await render();
    expect(element.querySelector('h3')!.textContent).toBe('Characters');
  });

  it('renders h3 by default', async () => {
    const { element } = await render();
    expect(element.querySelector('h3')!.textContent).toBe('Characters');
    expect(element.querySelector('h2')).toBeNull();
  });

  it('renders h2 when specified', async () => {
    const { element } = await render((host) => host.level.set('h2'));
    expect(element.querySelector('h2')!.textContent).toBe('Characters');
    expect(element.querySelector('h3')).toBeNull();
  });

  it('renders action button when provided', async () => {
    const { element } = await render((host) => host.actionLabel.set('Add Character'));
    const button = byText('Add Character', element);
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
  });

  it('emits acted when button is clicked', async () => {
    const { host, element } = await render((h) => h.actionLabel.set('Add Character'));
    byText('Add Character', element).click();
    expect(host.acts()).toBe(1);
    expect(host.secondaryActs()).toBe(0);
  });

  it('hides action button when showAction is false', async () => {
    const { element } = await render((host) => {
      host.actionLabel.set('Add Character');
      host.showAction.set(false);
    });
    expect(element.querySelector('button')).toBeNull();
  });

  it('shows action button when showAction is true', async () => {
    const { element } = await render((host) => {
      host.actionLabel.set('Add Character');
      host.showAction.set(true);
    });
    expect(byText('Add Character', element)).toBeTruthy();
  });

  it('draws no action button without a label', async () => {
    const { element } = await render();
    expect(element.querySelector('button')).toBeNull();
  });

  it('applies qt-text-section class', async () => {
    const { element } = await render();
    expect(element.querySelector('.qt-text-section')!.className).toBe('qt-text-section qt-text flex-1');
  });

  it('applies qt-button-secondary class to action button', async () => {
    const { element } = await render((host) => host.actionLabel.set('Add'));
    expect(element.querySelector('button')!.className).toBe('qt-button-secondary qt-button-sm');
  });

  it('renders with title and count together', async () => {
    const { element } = await render((host) => host.count.set(3));
    expect(byText('Characters (3)', element)).toBeTruthy();
  });

  it('renders with all inputs', async () => {
    const { element } = await render((host) => {
      host.count.set(5);
      host.level.set('h2');
      host.actionLabel.set('Add');
    });
    expect(byText('Characters (5)', element).tagName).toBe('H2');
    expect(element.querySelectorAll('button')).toHaveLength(1);
  });

  it('is the header row itself, without the title as a tooltip', async () => {
    const { element } = await render();
    const header = element.querySelector('qt-section-header')!;
    expect(header.className).toBe('flex items-center justify-between gap-4 mb-4');
    expect(header.hasAttribute('title')).toBe(false);
    expect(header.querySelector(':scope > div')!.className).toBe('flex items-center gap-2 flex-shrink-0');
  });

  it('draws the secondary action as a named icon button before the action', async () => {
    const { host, element } = await render((h) => {
      h.actionLabel.set('Add');
      h.secondaryActionLabel.set('Refresh');
    });
    const [secondary, action] = [...element.querySelectorAll('button')];
    expect(secondary.getAttribute('title')).toBe('Refresh');
    expect(secondary.getAttribute('aria-label')).toBe('Refresh');
    expect(secondary.className).toBe('qt-button-secondary qt-button-sm !px-2');
    expect(secondary.querySelector('[data-testid="refresh-icon"]')).not.toBeNull();
    expect(action.textContent).toBe('Add');

    secondary.click();
    expect(host.secondaryActs()).toBe(1);
    expect(host.acts()).toBe(0);
  });

  it('hides the secondary action when showSecondaryAction is false', async () => {
    const { element } = await render((host) => {
      host.secondaryActionLabel.set('Refresh');
      host.showSecondaryAction.set(false);
    });
    expect(element.querySelector('button')).toBeNull();
  });
});
