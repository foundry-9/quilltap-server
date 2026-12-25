import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, pressKey, pressMouse, settle } from '../testing/dom';
import { ModalTitleIcon } from './modal';
import { WizardFooter, WizardModal, wizardStep, type WizardPrimaryAction } from './wizard-modal';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WizardModal],
  template: `
    <qt-wizard-modal
      [open]="open()"
      title="Export Data"
      [description]="description()"
      [step]="step()"
      [busy]="busy()"
      [dirty]="dirty()"
      [done]="done()"
      [handleDone]="handleDone()"
      [showBack]="showBack()"
      [backDisabled]="backDisabled()"
      [primary]="primary()"
      [hideActions]="hideActions()"
      [cancelLabel]="cancelLabel()"
      [noFooter]="noFooter()"
      (closed)="closes.set(closes() + 1)"
      (finished)="finishes.set(finishes() + 1)"
      (back)="backs.set(backs() + 1)"
      (primaryClicked)="forwards.set(forwards() + 1)"
    >
      <p>Choose what to export</p>
    </qt-wizard-modal>
  `,
})
class Host {
  readonly open = signal(true);
  readonly description = signal('');
  readonly step = signal<{ current: number; total: number } | undefined>(undefined);
  readonly busy = signal(false);
  readonly dirty = signal(false);
  readonly done = signal(false);
  readonly handleDone = signal(false);
  readonly showBack = signal(false);
  readonly backDisabled = signal(false);
  readonly primary = signal<WizardPrimaryAction | null | undefined>(undefined);
  readonly hideActions = signal(false);
  readonly cancelLabel = signal('Cancel');
  readonly noFooter = signal(false);
  readonly closes = signal(0);
  readonly finishes = signal(0);
  readonly backs = signal(0);
  readonly forwards = signal(0);
}

/** A wizard with a footer of its own, and the inputs a destructive wizard sets. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WizardModal, WizardFooter],
  template: `
    <qt-wizard-modal
      title="Delete Data"
      role="alertdialog"
      maxWidth="lg"
      bodyClass="flex flex-1 min-h-0"
      [done]="done()"
      [showBack]="true"
      [primary]="{ label: 'Next' }"
    >
      <p>Everything goes</p>
      <ng-container qtWizardFooter><button type="button">Run the report</button></ng-container>
    </qt-wizard-modal>
  `,
})
class Custom {
  readonly done = signal(false);
}

const dialog = () => document.querySelector<HTMLElement>('[data-qt-modal]');
const footer = () => document.querySelector<HTMLElement>('.qt-dialog-footer');
const footerButtons = () => [...(footer()?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
const labels = () => footerButtons().map((button) => button.textContent?.trim());
const classesOf = (element: Element | null) => [...(element?.classList ?? [])].sort();

describe('qt-wizard-modal', () => {
  afterEach(() => clearBody());

  describe('the shell', () => {
    it('is a modal with the wizard width, a close button and the default body', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(dialog()?.getAttribute('role')).toBe('dialog');
      expect(dialog()?.getAttribute('aria-modal')).toBe('true');
      expect(classesOf(dialog())).toEqual(['flex', 'flex-col', 'max-w-2xl', 'qt-dialog', 'qt-dialog-max-height', 'w-[90cqw]']);
      expect(document.querySelector('.qt-dialog-title')?.textContent).toBe('Export Data');
      expect(document.querySelector('.qt-dialog-close')?.getAttribute('aria-label')).toBe('Close');
      expect(classesOf(document.querySelector('.qt-dialog-body'))).toEqual([
        'flex-1',
        'overflow-y-auto',
        'qt-dialog-body',
        'qt-dialog-body-default',
      ]);
      expect(document.querySelector('.qt-dialog-body')?.textContent).toContain('Choose what to export');
      expect(document.querySelector('.qt-dialog-overlay')?.parentElement).toBe(document.body);
    });

    it('keeps role and title off its own host element', async () => {
      const { fixture, element } = mount(Custom);
      await settle(fixture);
      const host = element.querySelector('qt-wizard-modal')!;
      expect(host.hasAttribute('role')).toBe(false);
      expect(host.hasAttribute('title')).toBe(false);
      expect(host.className).toBe('contents');
    });

    it('passes role, width and body classes through', async () => {
      const { fixture } = mount(Custom);
      await settle(fixture);
      expect(dialog()?.getAttribute('role')).toBe('alertdialog');
      expect(dialog()?.classList.contains('max-w-lg')).toBe(true);
      expect(dialog()?.classList.contains('w-[90cqw]')).toBe(true);
      expect(classesOf(document.querySelector('.qt-dialog-body'))).toEqual(['flex', 'flex-1', 'min-h-0', 'qt-dialog-body']);
    });

    it('draws nothing while closed', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.open.set(false);
      await settle(fixture);
      expect(document.querySelector('.qt-dialog-overlay')).toBeNull();
    });
  });

  describe('the line under the title', () => {
    it('has none without a step or a description', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(document.querySelector('.qt-dialog-description')).toBeNull();
      expect(dialog()?.hasAttribute('aria-describedby')).toBe(false);
    });

    it('draws "Step N of M" for a step, and the dialog is described by it', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.step.set({ current: 2, total: 5 });
      await settle(fixture);
      const line = document.querySelector('.qt-dialog-description')!;
      expect(line.textContent).toBe('Step 2 of 5');
      expect(dialog()?.getAttribute('aria-describedby')).toBe(line.id);
    });

    it('draws the description when there is no step', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.description.set('Everything you have made, in one file.');
      await settle(fixture);
      expect(document.querySelector('.qt-dialog-description')?.textContent).toBe('Everything you have made, in one file.');
    });

    it('the step wins over the description', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.description.set('Everything you have made, in one file.');
      fixture.componentInstance.step.set({ current: 1, total: 3 });
      await settle(fixture);
      expect(document.querySelector('.qt-dialog-description')?.textContent).toBe('Step 1 of 3');
    });

    it('wizardStep counts a step from one, and an unlisted step as the first', () => {
      const order = ['choose', 'confirm', 'run'] as const;
      expect(wizardStep(order, 'confirm')).toEqual({ current: 2, total: 3 });
      expect(wizardStep<string>(order, 'elsewhere')).toEqual({ current: 1, total: 3 });
    });
  });

  describe('the standard footer', () => {
    it('draws Cancel alone by default', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      expect(labels()).toEqual(['Cancel']);
      expect(footerButtons()[0]!.className).toBe('qt-button qt-button-secondary');
      expect(footerButtons()[0]!.type).toBe('button');
      expect(classesOf(footer())).toEqual(['flex', 'flex-shrink-0', 'gap-3', 'qt-dialog-footer', 'qt-dialog-footer-default']);
    });

    it('Cancel asks to close', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      byText('Cancel').click();
      expect(fixture.componentInstance.closes()).toBe(1);
    });

    it('takes another label for Cancel', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.cancelLabel.set('Not now');
      await settle(fixture);
      expect(labels()).toEqual(['Not now']);
    });

    it('shows Back at the left when asked, and spreads the footer', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.showBack.set(true);
      await settle(fixture);
      expect(labels()).toEqual(['Back', 'Cancel']);
      expect(footerButtons()[0]!.className).toBe('qt-button qt-button-secondary');
      expect(footer()?.classList.contains('justify-between')).toBe(true);
      byText('Back').click();
      expect(fixture.componentInstance.backs()).toBe(1);
      expect(fixture.componentInstance.closes()).toBe(0);
    });

    it('backDisabled holds Back only', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.showBack.set(true);
      fixture.componentInstance.backDisabled.set(true);
      await settle(fixture);
      expect(footerButtons().map((button) => button.disabled)).toEqual([true, false]);
    });

    it('draws the forward action last, as the primary button', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.showBack.set(true);
      fixture.componentInstance.primary.set({ label: 'Next' });
      await settle(fixture);
      expect(labels()).toEqual(['Back', 'Cancel', 'Next']);
      const next = byText('Next') as HTMLButtonElement;
      expect(next.className).toBe('qt-button qt-button-primary');
      expect(next.disabled).toBe(false);
      next.click();
      expect(fixture.componentInstance.forwards()).toBe(1);
    });

    it('a disabled forward action cannot be pressed', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.primary.set({ label: 'Export', disabled: true });
      await settle(fixture);
      const forward = byText('Export') as HTMLButtonElement;
      expect(forward.disabled).toBe(true);
      forward.click();
      expect(fixture.componentInstance.forwards()).toBe(0);
    });

    it('draws a spinner before a working action’s label', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.primary.set({ label: 'Exporting...', disabled: true, spinner: 'w-6 h-6' });
      await settle(fixture);
      const forward = footerButtons().at(-1)!;
      expect(forward.textContent?.trim()).toBe('Exporting...');
      expect(forward.querySelector('svg.animate-spin')?.classList.contains('w-6')).toBe(true);
    });

    it('a guarded action is a button of its own, and focus waits on the dialog', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.primary.set({ label: 'Next' });
      await settle(fixture);
      const next = byText('Next') as HTMLButtonElement;
      next.focus();
      fixture.componentInstance.primary.set({ label: 'Start Restore', guarded: true });
      await settle(fixture);
      expect(next.isConnected).toBe(false);
      expect(document.activeElement).toBe(dialog());
    });

    it.each<[string, (host: Host) => void]>([
      ['hidden', (host) => host.hideActions.set(true)],
      ['disabled while the work runs', (host) => host.primary.set({ label: 'Importing...', disabled: true })],
      ['no longer offered', (host) => host.primary.set(null)],
      ['turned into Close', (host) => host.done.set(true)],
    ])('focus stays in the dialog when the button pressed is %s, so Escape still reaches it', async (_what, change) => {
      const { fixture } = mount(Host);
      fixture.componentInstance.primary.set({ label: 'Next' });
      await settle(fixture);
      byText('Next').focus();
      change(fixture.componentInstance);
      await settle(fixture);
      expect(document.activeElement).toBe(dialog());
      pressKey('Escape', document.activeElement!);
      expect(fixture.componentInstance.closes()).toBe(1);
    });

    it('leaves focus where it is when it was not on the button replaced', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.primary.set({ label: 'Next' });
      await settle(fixture);
      byText('Cancel').focus();
      fixture.componentInstance.primary.set({ label: 'Start Restore', guarded: true });
      await settle(fixture);
      expect(document.activeElement).toBe(byText('Cancel'));
    });

    it('the second half of a double click runs a plain action and not a guarded one', async () => {
      const { fixture } = mount(Host);
      const second = () => new MouseEvent('click', { bubbles: true, detail: 2 });
      fixture.componentInstance.primary.set({ label: 'Next' });
      await settle(fixture);
      byText('Next').dispatchEvent(second());
      expect(fixture.componentInstance.forwards()).toBe(1);
      fixture.componentInstance.primary.set({ label: 'Start Restore', guarded: true });
      await settle(fixture);
      byText('Start Restore').dispatchEvent(second());
      expect(fixture.componentInstance.forwards()).toBe(1);
      byText('Start Restore').click();
      expect(fixture.componentInstance.forwards()).toBe(2);
    });

    it('a null forward action shows none', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.primary.set(null);
      await settle(fixture);
      expect(labels()).toEqual(['Cancel']);
    });

    it('hideActions hides Cancel and the forward action, and keeps Back', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.showBack.set(true);
      fixture.componentInstance.primary.set({ label: 'Next' });
      fixture.componentInstance.hideActions.set(true);
      await settle(fixture);
      expect(labels()).toEqual(['Back']);
    });

    it('noFooter shows no footer at all', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.noFooter.set(true);
      await settle(fixture);
      expect(footer()).toBeNull();
    });
  });

  describe('a finished wizard', () => {
    it('turns the footer into one full-width Close button', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.showBack.set(true);
      fixture.componentInstance.primary.set({ label: 'Next' });
      fixture.componentInstance.done.set(true);
      await settle(fixture);
      expect(labels()).toEqual(['Close']);
      expect(footerButtons()[0]!.className).toBe('flex-1 qt-button qt-button-primary');
      expect(footerButtons()[0]!.type).toBe('button');
      expect(footer()?.classList.contains('justify-between')).toBe(true);
    });

    it('spreads the footer even without Back', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.done.set(true);
      await settle(fixture);
      expect(footer()?.classList.contains('justify-between')).toBe(true);
    });

    it('Close asks to close by default', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.done.set(true);
      await settle(fixture);
      footerButtons()[0]!.click();
      expect(fixture.componentInstance.closes()).toBe(1);
      expect(fixture.componentInstance.finishes()).toBe(0);
    });

    it('Close emits finished instead when the wizard handles its own ending', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.done.set(true);
      fixture.componentInstance.handleDone.set(true);
      await settle(fixture);
      footerButtons()[0]!.click();
      expect(fixture.componentInstance.finishes()).toBe(1);
      expect(fixture.componentInstance.closes()).toBe(0);
    });
  });

  describe('a footer of its own', () => {
    it('replaces the whole standard footer', async () => {
      const { fixture } = mount(Custom);
      await settle(fixture);
      expect(labels()).toEqual(['Run the report']);
    });

    it('replaces the Close button of a finished wizard too', async () => {
      const { fixture } = mount(Custom);
      fixture.componentInstance.done.set(true);
      await settle(fixture);
      expect(labels()).toEqual(['Run the report']);
    });
  });

  describe('the busy guard', () => {
    it('while busy, Escape, the backdrop and the close button do nothing, and Back and Cancel are disabled', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.showBack.set(true);
      fixture.componentInstance.primary.set({ label: 'Next' });
      fixture.componentInstance.busy.set(true);
      await settle(fixture);
      expect(dialog()?.getAttribute('aria-busy')).toBe('true');
      pressKey('Escape', document.body);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      const close = document.querySelector<HTMLButtonElement>('.qt-dialog-close')!;
      expect(close.disabled).toBe(true);
      close.click();
      expect(fixture.componentInstance.closes()).toBe(0);
      // The forward action answers to its own `disabled` only.
      expect(footerButtons().map((button) => button.disabled)).toEqual([true, true, false]);
    });

    it('idle, Escape, the backdrop and the close button each ask to close', async () => {
      const { fixture } = mount(Host);
      await settle(fixture);
      pressKey('Escape', document.body);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      document.querySelector<HTMLButtonElement>('.qt-dialog-close')!.click();
      expect(fixture.componentInstance.closes()).toBe(3);
    });

    it('dirty, the backdrop is ignored and Escape asks before discarding', async () => {
      const { fixture } = mount(Host);
      fixture.componentInstance.dirty.set(true);
      await settle(fixture);
      pressMouse(document.querySelector('.qt-dialog-overlay')!);
      expect(fixture.componentInstance.closes()).toBe(0);
      byText('Cancel').focus();
      pressKey('Escape');
      const question = () => document.querySelector<HTMLElement>('.qt-dialog[role="alertdialog"]');
      await vi.waitFor(() => expect(question()).not.toBeNull());
      await settle(fixture);
      expect(fixture.componentInstance.closes()).toBe(0);
      byText('Discard changes', question()!).click();
      await vi.waitFor(() => expect(fixture.componentInstance.closes()).toBe(1));
    });
  });
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ModalTitleIcon, WizardModal],
  template: `<qt-wizard-modal title="Delete All Data"><span qtModalTitleIcon class="qt-text-destructive">!</span><p>Body</p></qt-wizard-modal>`,
})
class WithIcon {}

describe('an icon before the title', () => {
  afterEach(() => clearBody());

  it('stands in the heading, which still names the dialog', async () => {
    const { fixture } = mount(WithIcon);
    await settle(fixture);
    const title = document.querySelector('.qt-dialog-title')!;
    expect(title.querySelector('.qt-text-destructive')?.textContent).toBe('!');
    expect(title.querySelector('.qt-text')?.textContent).toBe('Delete All Data');
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-labelledby')).toBe(title.id);
  });
});
