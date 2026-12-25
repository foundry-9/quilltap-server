import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { EmptyState, EmptyStateIcon, EmptyStatePanel } from './empty-state';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, EmptyStateIcon],
  template: `
    <qt-empty-state
      title="No items found"
      [description]="description()"
      [actionLabel]="actionLabel()"
      [variant]="variant()"
      (acted)="acts.set(acts() + 1)"
    >
      @if (withIcon()) {
        <div qtEmptyStateIcon data-testid="custom-icon">📭</div>
      }
    </qt-empty-state>
  `,
})
class Host {
  readonly description = signal<string | undefined>(undefined);
  readonly actionLabel = signal<string | undefined>(undefined);
  readonly variant = signal<'default' | 'dashed' | 'muted'>('default');
  readonly withIcon = signal(false);
  readonly acts = signal(0);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyStatePanel],
  template: `<qt-empty-state-panel [rootClass]="rootClass()" [spacious]="spacious()"><p>No chats yet</p></qt-empty-state-panel>`,
})
class PanelHost {
  readonly rootClass = signal('');
  readonly spacious = signal(false);
}

async function render(set: (host: Host) => void = () => {}) {
  const mounted = mount(Host);
  set(mounted.fixture.componentInstance);
  await settle(mounted.fixture);
  return { ...mounted, root: mounted.element.querySelector<HTMLElement>('.qt-empty-state')! };
}

describe('EmptyState', () => {
  afterEach(() => clearBody());

  it('renders title', async () => {
    const { element } = await render();
    expect(byText('No items found', element).tagName).toBe('H3');
  });

  it('renders description when provided', async () => {
    const description = "You haven't created any items yet.";
    const { element } = await render((host) => host.description.set(description));
    expect(byText(description, element).tagName).toBe('P');
  });

  it('does not render description when not provided', async () => {
    const { element } = await render();
    expect(element.querySelector('.qt-empty-state-description')).toBeNull();
    expect(element.textContent).not.toContain("You haven't created any items yet.");
  });

  it('renders icon when provided', async () => {
    const { element } = await render((host) => host.withIcon.set(true));
    expect(element.querySelector('[data-testid="custom-icon"]')).not.toBeNull();
  });

  it('renders action button when provided', async () => {
    const { element } = await render((host) => host.actionLabel.set('Create Item'));
    const button = byText('Create Item', element);
    expect(button.tagName).toBe('BUTTON');
    expect(button.getAttribute('type')).toBe('button');
    expect(button.className).toBe('qt-button-primary qt-button-sm');
  });

  it('calls action handler when button is clicked', async () => {
    const { fixture, element } = await render((host) => host.actionLabel.set('Create Item'));
    byText('Create Item', element).click();
    expect(fixture.componentInstance.acts()).toBe(1);
  });

  it('draws no action without a label', async () => {
    const { element } = await render();
    expect(element.querySelector('.qt-empty-state-action')).toBeNull();
    expect(element.querySelector('button')).toBeNull();
  });

  it('applies default variant classes', async () => {
    const { root } = await render((host) => host.variant.set('default'));
    expect([...root.classList]).toEqual(expect.arrayContaining(['rounded-lg', 'qt-bg-muted', 'border', 'qt-border-default']));
  });

  it('applies dashed variant classes', async () => {
    const { root } = await render((host) => host.variant.set('dashed'));
    expect([...root.classList]).toEqual(expect.arrayContaining(['border', 'border-dashed', 'qt-border-default', 'bg-transparent']));
    expect(root.classList.contains('qt-bg-muted')).toBe(false);
  });

  it('applies muted variant classes', async () => {
    const { root } = await render((host) => host.variant.set('muted'));
    expect(root.classList.contains('qt-bg-muted/50')).toBe(true);
    expect(root.classList.contains('border')).toBe(false);
  });

  it('applies qt-empty-state class, on the host itself', async () => {
    const { root } = await render();
    expect(root.tagName).toBe('QT-EMPTY-STATE');
  });

  it('keeps the title input off the host as a tooltip', async () => {
    const { root } = await render();
    expect(root.hasAttribute('title')).toBe(false);
  });

  it('applies qt-empty-state-title class to title', async () => {
    const { element } = await render();
    expect(element.querySelector('.qt-empty-state-title')!.textContent).toBe('No items found');
  });

  it('applies qt-empty-state-description class to description', async () => {
    const { element } = await render((host) => host.description.set('Try creating one'));
    expect(element.querySelector('.qt-empty-state-description')!.textContent).toBe('Try creating one');
  });

  it('applies qt-empty-state-icon class to icon', async () => {
    const { element } = await render((host) => host.withIcon.set(true));
    expect(element.querySelector('.qt-empty-state-icon > [data-testid="custom-icon"]')).not.toBeNull();
  });

  it('draws no icon frame without an icon', async () => {
    const { element } = await render();
    expect(element.querySelector('.qt-empty-state-icon')).toBeNull();
  });

  it('applies qt-empty-state-action class to action container', async () => {
    const { element } = await render((host) => host.actionLabel.set('Create'));
    expect(element.querySelector('.qt-empty-state-action > button')).not.toBeNull();
  });
});

describe('EmptyStatePanel', () => {
  afterEach(() => clearBody());

  const BASE = 'mt-12 rounded-2xl border border-dashed qt-border-default/70 qt-bg-card/80 px-8 py-12 text-center qt-shadow-sm';

  it('frames what it is given in the dashed card', () => {
    const { element } = mount(PanelHost);
    const panel = element.querySelector('qt-empty-state-panel > div')!;
    expect([...panel.classList].sort()).toEqual(BASE.split(' ').sort());
    expect(panel.querySelector('p')!.textContent).toBe('No chats yet');
  });

  it('takes taller padding when spacious', async () => {
    const { fixture, element } = mount(PanelHost);
    fixture.componentInstance.spacious.set(true);
    await settle(fixture);
    const panel = element.querySelector('qt-empty-state-panel > div')!;
    expect(panel.classList.contains('py-16')).toBe(true);
    expect(panel.classList.contains('py-12')).toBe(false);
  });

  it('takes extra classes beside its own', async () => {
    const { fixture, element } = mount(PanelHost);
    fixture.componentInstance.rootClass.set('chat-empty-state');
    await settle(fixture);
    const classes = [...element.querySelector('qt-empty-state-panel > div')!.classList].sort();
    expect(classes).toEqual(['chat-empty-state', ...BASE.split(' ')].sort());
  });
});
