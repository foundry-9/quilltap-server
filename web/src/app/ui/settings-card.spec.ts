import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import {
  SettingsCard,
  SettingsCardHeaderExtra,
  type SettingsCardAction,
  type SettingsCardBadge,
  type SettingsCardDeleteConfig,
  type SettingsCardMetadata,
  type SettingsCardStatusMessage,
} from './settings-card';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SettingsCard, SettingsCardHeaderExtra],
  template: `
    <ng-template #star><span data-testid="star"></span></ng-template>
    <ng-template #model><span class="font-mono text-sm qt-text">gpt-4</span></ng-template>
    <qt-settings-card
      title="My Profile"
      [subtitle]="subtitle()"
      [badges]="[
        { text: 'Default', variant: 'default', icon: star },
        { text: 'Cheap', variant: 'cheap' },
        { text: 'Default Cheap', variant: 'cheapDefault' },
        { text: 'Uncensored', variant: 'destructive' },
        { text: 'Quiet', variant: 'muted' },
      ]"
      [metadata]="withMetadata() ? [
        { label: 'API Key', value: 'my-key' },
        { label: 'Model', value: model },
        { label: 'Notes', value: 'small print', small: true },
      ] : []"
      [metadataColumns]="columns()"
      [actions]="actions()"
      [actionsPosition]="position()"
      [statusMessage]="status()"
      [deleteConfig]="deleteConfig()"
      (deleteConfirmingChange)="confirming.set($event)"
      (deleteConfirmed)="deleted.set(deleted() + 1)"
    >
      @if (extra()) {
        <span qtSettingsCardHeaderExtra data-testid="health">Healthy</span>
      }
      <p data-testid="custom">Custom content</p>
    </qt-settings-card>
  `,
})
class Host {
  readonly subtitle = signal<string | undefined>('OPENAI - gpt-4');
  readonly withMetadata = signal(true);
  readonly columns = signal<1 | 2 | 3 | 4>(2);
  readonly edits = signal(0);
  readonly actions = signal<SettingsCardAction[]>([
    { label: 'Edit', run: () => this.edits.set(this.edits() + 1), variant: 'secondary' },
    { label: 'Test', run: () => {}, variant: 'primary', loading: true, loadingLabel: 'Testing...' },
    { label: 'Sync', run: () => {}, loading: true },
    { label: 'Export', run: () => {}, disabled: true },
  ]);
  readonly position = signal<'inline' | 'footer'>('inline');
  readonly status = signal<SettingsCardStatusMessage | undefined>(undefined);
  readonly extra = signal(false);
  readonly confirming = signal(false);
  readonly deleting = signal(false);
  readonly withDelete = signal(true);
  readonly message = signal<string | undefined>(undefined);
  readonly deleted = signal(0);
  deleteConfig(): SettingsCardDeleteConfig | undefined {
    return this.withDelete()
      ? { confirming: this.confirming(), confirmLabel: 'Delete profile', deleting: this.deleting(), message: this.message() }
      : undefined;
  }
}

// The exported shapes are what a settings tab builds its rows from.
const _shapes: [SettingsCardBadge['variant'], SettingsCardMetadata['label']] = ['info', 'Model'];
void _shapes;

const card = () => document.querySelector('qt-settings-card > div') as HTMLElement;
const buttonNamed = (name: string) => byText(name, card()).closest('button') as HTMLButtonElement;

/** The element's classes are exactly these; the order Angular writes them in is not ours. */
const sameClasses = (element: Element | null | undefined, expected: string) =>
  [...(element?.classList ?? [])].sort().join(' ') === expected.split(' ').sort().join(' ');

describe('qt-settings-card', () => {
  afterEach(() => clearBody());

  it('draws the card, its title, subtitle and badges', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    expect(sameClasses(card(), 'qt-border rounded-lg p-4 qt-bg-card qt-shadow-sm space-y-3')).toBe(true);
    expect(document.querySelector('qt-settings-card')?.hasAttribute('title')).toBe(false);
    const title = card().querySelector('h3') as HTMLElement;
    expect(sameClasses(title, 'qt-card-title truncate')).toBe(true);
    expect(title.textContent).toBe('My Profile');
    const subtitle = card().querySelector('p.qt-card-description') as HTMLElement;
    expect(sameClasses(subtitle, 'qt-card-description mt-1')).toBe(true);
    expect(subtitle.textContent).toBe('OPENAI - gpt-4');

    const badges = [...(title.parentElement as HTMLElement).querySelectorAll('span.flex')];
    expect(badges.map((badge) => badge.textContent?.trim())).toEqual(['Default', 'Cheap', 'Default Cheap', 'Uncensored', 'Quiet']);
    const hooks = ['qt-badge-success', 'qt-badge-warning', 'qt-badge-info', 'qt-badge-destructive', 'qt-badge-secondary'];
    badges.forEach((badge, index) => {
      expect(sameClasses(badge, `${hooks[index]} flex items-center gap-1`)).toBe(true);
    });
    expect(badges[0]?.querySelector('[data-testid="star"]')).not.toBeNull();

    fixture.componentInstance.subtitle.set(undefined);
    await settle(fixture);
    expect(card().querySelector('p.qt-card-description')).toBeNull();
  });

  it('draws the metadata grid, plain and templated values', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    const grid = card().querySelector('.grid') as HTMLElement;
    expect(sameClasses(grid, 'grid grid-cols-2 gap-4 qt-text-small')).toBe(true);
    const rows = [...grid.children];
    expect(rows).toHaveLength(3);
    expect(sameClasses(rows[0]?.children[0], 'qt-text-xs uppercase')).toBe(true);
    expect(rows[0]?.children[0]?.textContent).toBe('API Key');
    expect(sameClasses(rows[0]?.children[1], 'text-sm qt-text')).toBe(true);
    expect(rows[0]?.children[1]?.textContent?.trim()).toBe('my-key');
    expect(rows[1]?.children[1]?.querySelector('span.font-mono')?.textContent).toBe('gpt-4');
    expect(sameClasses(rows[2]?.children[1], 'qt-text-small')).toBe(true);

    fixture.componentInstance.columns.set(4);
    await settle(fixture);
    expect(sameClasses(grid, 'grid grid-cols-4 gap-4 qt-text-small')).toBe(true);

    fixture.componentInstance.withMetadata.set(false);
    await settle(fixture);
    expect(card().querySelector('.grid')).toBeNull();
  });

  it('draws inline actions in the header, with their states', async () => {
    const { fixture } = mount(Host);
    await settle(fixture);
    const edit = buttonNamed('Edit');
    expect(sameClasses(edit.parentElement, 'flex gap-2 ml-4 flex-shrink-0')).toBe(true);
    expect(sameClasses(edit, 'qt-button-secondary qt-button-sm')).toBe(true);
    expect(edit.disabled).toBe(false);
    edit.click();
    expect(fixture.componentInstance.edits()).toBe(1);

    const test = buttonNamed('Testing...');
    expect(sameClasses(test, 'qt-button-primary qt-button-sm')).toBe(true);
    expect(test.disabled).toBe(true);
    expect(buttonNamed('Loading...').disabled).toBe(true);
    expect(buttonNamed('Export').disabled).toBe(true);
    expect(card().querySelector('.border-t')).toBeNull();
  });

  it('draws footer actions at the bottom instead', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.position.set('footer');
    await settle(fixture);
    const footer = buttonNamed('Edit').parentElement as HTMLElement;
    expect(sameClasses(footer, 'flex flex-wrap gap-2 mt-4 pt-4 border-t qt-border-default')).toBe(true);
    expect(footer).toBe(card().lastElementChild);
    expect(card().querySelector('.ml-4')).toBeNull();
    expect(footer.contains(buttonNamed('Delete'))).toBe(true);
  });

  it('draws no action row with neither actions nor a delete', async () => {
    const { fixture } = mount(Host);
    fixture.componentInstance.actions.set([]);
    fixture.componentInstance.withDelete.set(false);
    await settle(fixture);
    expect(card().querySelector('button')).toBeNull();
    expect(card().querySelector('.ml-4')).toBeNull();
  });

  it('confirms a delete in a popover the quiet Delete button controls', async () => {
    const { fixture } = mount(Host);
    const host = fixture.componentInstance;
    await settle(fixture);
    const toggle = buttonNamed('Delete');
    expect(sameClasses(toggle, 'qt-button-secondary qt-button-sm hover:qt-text-destructive')).toBe(true);
    expect(sameClasses(toggle.parentElement, 'relative')).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();

    toggle.click();
    await settle(fixture);
    expect(host.confirming()).toBe(true);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const popover = document.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(toggle.getAttribute('aria-controls')).toBe(popover.id);
    expect(popover.id).not.toBe('');
    expect(popover.getAttribute('aria-label')).toBe('Delete this item?');
    expect(toggle.parentElement?.contains(popover)).toBe(true);

    byText('Cancel', popover).click();
    await settle(fixture);
    expect(host.confirming()).toBe(false);
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();

    host.message.set('Delete this profile for good?');
    toggle.click();
    await settle(fixture);
    const again = document.querySelector('[role="alertdialog"]') as HTMLElement;
    expect(again.getAttribute('aria-label')).toBe('Delete this profile for good?');
    byText('Delete profile', again).click();
    expect(host.deleted()).toBe(1);

    host.deleting.set(true);
    await settle(fixture);
    expect(again.textContent).toContain('Deleting...');

    // A second press on the toggle asks to close it.
    toggle.click();
    await settle(fixture);
    expect(host.confirming()).toBe(false);
  });

  it('draws the status message, header extra and custom content', async () => {
    const { fixture } = mount(Host);
    const host = fixture.componentInstance;
    await settle(fixture);
    expect(card().querySelector('[data-testid="custom"]')?.parentElement).toBe(card());
    expect(card().querySelector('.flex-shrink-0.ml-2')).toBeNull();
    expect(card().querySelector('.rounded.text-sm')).toBeNull();

    host.extra.set(true);
    host.status.set({ text: 'Connection successful', variant: 'success', details: '45ms' });
    await settle(fixture);
    const extra = card().querySelector('[data-testid="health"]')?.parentElement as HTMLElement;
    expect(sameClasses(extra, 'flex-shrink-0 ml-2')).toBe(true);
    const status = card().querySelector('.rounded.text-sm') as HTMLElement;
    expect(sameClasses(status, 'p-2 rounded text-sm qt-alert-success')).toBe(true);
    expect(status.textContent).toContain('Connection successful');
    const details = status.querySelector('span') as HTMLElement;
    expect(sameClasses(details, 'ml-2 text-xs opacity-75')).toBe(true);
    expect(details.textContent).toBe('(45ms)');

    for (const [variant, hook] of [['error', 'qt-alert-error'], ['warning', 'qt-alert-warning'], ['info', 'qt-alert-info']] as const) {
      host.status.set({ text: 'Result', variant });
      await settle(fixture);
      const message = card().querySelector('.rounded.text-sm') as HTMLElement;
      expect(message.classList.contains(hook)).toBe(true);
      expect(message.querySelector('span')).toBeNull();
    }
  });
});
