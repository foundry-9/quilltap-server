import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, nextFrame, settle } from '../testing/dom';
import { CollapsibleCard, CollapsibleCardBadge, CollapsibleCardBody, CollapsibleCardIcon, highlightRuns } from './collapsible-card';
import { HelpTopics } from './help-topic-button';

/**
 * The settings page's shape: open state held above the card. The body flips
 * through loading and data, as a polled query does.
 */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard],
  template: `
    <qt-collapsible-card
      title="Autonomous Rooms"
      sectionId="autonomous-rooms"
      [forceOpen]="forceOpen()"
      [open]="open()"
      (openChange)="open.set($event)"
    >
      @if (loading()) {
        <div>Loading autonomous rooms…</div>
      } @else {
        <ul>
          @for (room of rooms(); track room) {
            <li>{{ room }}</li>
          }
        </ul>
      }
    </qt-collapsible-card>
  `,
})
class ControlledHost {
  readonly forceOpen = signal(false);
  readonly open = signal(false);
  readonly loading = signal(false);
  readonly rooms = signal<string[]>(['A']);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard],
  template: `
    <qt-collapsible-card title="Scheduled Autonomous Rooms" [forceOpen]="forceOpen()" [defaultOpen]="defaultOpen()">
      @if (loading()) {
        <div>Loading autonomous rooms…</div>
      } @else {
        <p>{{ rooms().join(', ') }}</p>
      }
    </qt-collapsible-card>
  `,
})
class UncontrolledHost {
  readonly forceOpen = signal(true);
  readonly defaultOpen = signal(false);
  readonly loading = signal(false);
  readonly rooms = signal<string[]>(['A']);
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard],
  template: `
    <qt-collapsible-card title="API Keys" helpSlug="api-keys-settings"><p>Key list</p></qt-collapsible-card>
    <qt-collapsible-card title="Themes" helpSlug="themes" [open]="true" (openChange)="changes.set(changes() + 1)">
      <p>Theme list</p>
    </qt-collapsible-card>
    <qt-collapsible-card title="Plain"><p>Body</p></qt-collapsible-card>
  `,
})
class HelpHost {
  readonly changes = signal(0);
}

let bodiesMade = 0;

@Component({ selector: 'qt-test-counted-body', changeDetection: ChangeDetectionStrategy.OnPush, template: `Counted` })
class CountedBody {
  constructor() {
    bodiesMade += 1;
  }
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBadge, CollapsibleCardBody, CollapsibleCardIcon, CountedBody],
  template: `
    <qt-collapsible-card
      title="Café Ledger"
      description="Notes on the cafe"
      cardClass="col-span-full"
      sectionId="ledger"
      [highlight]="highlight()"
      [defaultOpen]="defaultOpen"
    >
      <span qtCollapsibleCardIcon data-testid="icon"></span>
      <span qtCollapsibleCardBadge data-testid="badge"></span>
      <ng-template qtCollapsibleCardBody><qt-test-counted-body /></ng-template>
    </qt-collapsible-card>
  `,
})
class DressedHost {
  readonly highlight = signal<string[]>(['cafe']);
  readonly defaultOpen = false;
}

const toggle = (name: RegExp): HTMLButtonElement => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button.qt-collapsible-card-header')].find((button) =>
    name.test(button.textContent ?? ''),
  );
  if (!found) throw new Error(`No card toggle matching ${name}`);
  return found;
};
const headerButton = () => toggle(/Autonomous Rooms/);

/**
 * Open state across re-renders (#462): a card forced open by a deep link must
 * still collapse, and a body that refreshes (a poll, a loading flip, new
 * data) must never reset what the reader chose.
 */
/** The element's classes are exactly these; the order Angular writes them in is not ours. */
const sameClasses = (element: Element | null | undefined, expected: string) =>
  [...(element?.classList ?? [])].sort().join(' ') === expected.split(' ').sort().join(' ');

describe('qt-collapsible-card', () => {
  const scroll = vi.fn();
  let realScroll: typeof Element.prototype.scrollIntoView;

  beforeEach(() => {
    scroll.mockReset();
    realScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
  });
  afterEach(async () => {
    // A forced-open card scrolls a frame later; let that frame pass under this test's stand-in.
    await nextFrame();
    Element.prototype.scrollIntoView = realScroll;
    clearBody();
  });

  describe.each([
    ['controlled, forced open by a deep link', true],
    ['controlled, opened by the reader', false],
  ])('%s', (_label, forceOpen) => {
    it('collapses and stays in the chosen state while the body refreshes', async () => {
      const { fixture } = mount(ControlledHost);
      const host = fixture.componentInstance;
      host.forceOpen.set(forceOpen);
      host.open.set(forceOpen);
      await settle(fixture);
      if (!forceOpen) {
        headerButton().click();
        await settle(fixture);
      }
      expect(headerButton().getAttribute('aria-expanded')).toBe('true');

      // A refresh while open: loading flip, then new data.
      host.loading.set(true);
      await settle(fixture);
      host.loading.set(false);
      host.rooms.set(['A', 'B']);
      await settle(fixture);
      expect(headerButton().getAttribute('aria-expanded')).toBe('true');
      expect(document.querySelector('.qt-collapsible-card-body')?.textContent).toContain('B');

      headerButton().click();
      await settle(fixture);
      expect(headerButton().getAttribute('aria-expanded')).toBe('false');

      // Refreshes while collapsed must not re-open it.
      host.loading.set(true);
      await settle(fixture);
      host.loading.set(false);
      host.rooms.set(['A', 'B', 'C']);
      await settle(fixture);
      expect(headerButton().getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelector('.qt-collapsible-card-body')).toBeNull();
      expect(document.querySelector('.qt-collapsible-card-divider')).toBeNull();

      headerButton().click();
      await settle(fixture);
      expect(headerButton().getAttribute('aria-expanded')).toBe('true');
      headerButton().click();
      await settle(fixture);
      expect(headerButton().getAttribute('aria-expanded')).toBe('false');
    });
  });

  it('uncontrolled: a forced-open card collapses and survives body refreshes', async () => {
    const { fixture } = mount(UncontrolledHost);
    const host = fixture.componentInstance;
    await settle(fixture);
    const button = () => toggle(/Scheduled Autonomous Rooms/);
    expect(button().getAttribute('aria-expanded')).toBe('true');
    button().click();
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    host.loading.set(true);
    await settle(fixture);
    host.loading.set(false);
    host.rooms.set(['A', 'B']);
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('uncontrolled: starts closed, or open with defaultOpen, and toggles', async () => {
    const { fixture } = mount(UncontrolledHost);
    const host = fixture.componentInstance;
    host.forceOpen.set(false);
    host.defaultOpen.set(true);
    await settle(fixture);
    const button = () => toggle(/Scheduled Autonomous Rooms/);
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(scroll).not.toHaveBeenCalled();
    button().click();
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('false');
    // The first state is read once: a later change does not undo the reader's choice.
    host.defaultOpen.set(false);
    host.defaultOpen.set(true);
    await settle(fixture);
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('re-opens and scrolls again when forceOpen turns off and back on', async () => {
    const { fixture } = mount(ControlledHost);
    const host = fixture.componentInstance;
    host.forceOpen.set(true);
    host.open.set(true);
    host.rooms.set([]);
    await settle(fixture);
    await nextFrame();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(scroll).toHaveBeenCalledWith({ behavior: 'smooth', block: 'start' });
    expect(scroll.mock.contexts[0]).toBe(document.querySelector('.qt-collapsible-card'));

    headerButton().click();
    await settle(fixture);
    expect(headerButton().getAttribute('aria-expanded')).toBe('false');

    host.forceOpen.set(false);
    await settle(fixture);
    host.forceOpen.set(true);
    await settle(fixture);
    await nextFrame();
    expect(headerButton().getAttribute('aria-expanded')).toBe('true');
    expect(scroll).toHaveBeenCalledTimes(2);
  });

  describe('help button', () => {
    const openHelpTopic = vi.fn();
    const help = [{ provide: HelpTopics, useValue: { openHelpTopic } }];
    beforeEach(() => openHelpTopic.mockReset());

    it('sits beside the toggle and opens the card’s help page without toggling it', async () => {
      const { fixture } = mount(HelpHost, help);
      await settle(fixture);
      const button = toggle(/^API Keys/);
      const helpButton = document.querySelector('button[aria-label="Help: API Keys"]') as HTMLButtonElement;
      expect(button.contains(helpButton)).toBe(false);
      expect(sameClasses(button, 'qt-collapsible-card-header flex-1 min-w-0')).toBe(true);
      expect(sameClasses(button.parentElement, 'flex items-center gap-1 pr-2')).toBe(true);
      expect(button.parentElement?.contains(helpButton)).toBe(true);
      expect(helpButton.classList.contains('qt-button-icon')).toBe(true);
      expect(helpButton.classList.contains('qt-button-ghost')).toBe(true);
      expect(helpButton.querySelector('[data-icon="help"]')).not.toBeNull();

      helpButton.click();
      await settle(fixture);
      expect(openHelpTopic).toHaveBeenCalledWith('api-keys-settings');
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(document.body.textContent).not.toContain('Key list');
    });

    it('does not toggle a controlled card either', async () => {
      const { fixture } = mount(HelpHost, help);
      await settle(fixture);
      (document.querySelector('button[aria-label="Help: Themes"]') as HTMLButtonElement).click();
      await settle(fixture);
      expect(openHelpTopic).toHaveBeenCalledWith('themes');
      expect(fixture.componentInstance.changes()).toBe(0);
    });

    it('is not drawn without a help page', async () => {
      const { fixture } = mount(HelpHost, help);
      await settle(fixture);
      const plain = toggle(/^Plain/);
      expect(sameClasses(plain, 'qt-collapsible-card-header')).toBe(true);
      const card = plain.closest('.qt-collapsible-card') as HTMLElement;
      expect(plain.parentElement).toBe(card);
      expect(card.querySelectorAll('button')).toHaveLength(1);
    });
  });

  describe('dress', () => {
    it('draws the card, its id, icon, badge, description and chevron', async () => {
      const { fixture } = mount(DressedHost);
      await settle(fixture);
      const card = document.querySelector('.qt-collapsible-card') as HTMLElement;
      expect(sameClasses(card, 'qt-collapsible-card col-span-full')).toBe(true);
      expect(card.id).toBe('ledger');
      expect(card.getAttribute('data-card')).toBe('ledger');
      expect(card.querySelector('.qt-collapsible-card-icon [data-testid="icon"]')).not.toBeNull();
      expect(card.querySelector('button [data-testid="badge"]')).not.toBeNull();
      expect(card.querySelector('.qt-card-description')?.textContent).toBe('Notes on the cafe');
      const chevron = card.querySelector('[data-icon="chevron-down"]') as HTMLElement;
      expect(chevron.classList.contains('qt-collapsible-card-chevron')).toBe(true);
      expect(chevron.classList.contains('qt-collapsible-card-chevron-open')).toBe(false);

      toggle(/Ledger/).click();
      await settle(fixture);
      expect(chevron.classList.contains('qt-collapsible-card-chevron-open')).toBe(true);
    });

    it('marks the highlighted terms, whatever their case and accents', async () => {
      const { fixture } = mount(DressedHost);
      await settle(fixture);
      const title = document.querySelector('.qt-card-title') as HTMLElement;
      expect(title.textContent).toBe('Café Ledger');
      expect([...title.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['Café']);
      const description = document.querySelector('.qt-card-description') as HTMLElement;
      expect([...description.querySelectorAll('mark')].map((mark) => mark.textContent)).toEqual(['cafe']);

      fixture.componentInstance.highlight.set([]);
      await settle(fixture);
      expect(title.querySelector('mark')).toBeNull();
      expect(title.textContent).toBe('Café Ledger');
    });

    it('creates a templated body only while the card is open', async () => {
      bodiesMade = 0;
      const { fixture } = mount(DressedHost);
      await settle(fixture);
      expect(bodiesMade).toBe(0);
      toggle(/Ledger/).click();
      await settle(fixture);
      expect(bodiesMade).toBe(1);
      expect(document.querySelector('.qt-collapsible-card-body')?.textContent).toBe('Counted');
    });
  });

  it('splits text into marked and plain runs', () => {
    expect(highlightRuns('Plain', undefined)).toEqual([{ text: 'Plain', marked: false }]);
    expect(highlightRuns('', ['a'])).toEqual([]);
    expect(highlightRuns('API Keys', [' key ', ''])).toEqual([
      { text: 'API ', marked: false },
      { text: 'Key', marked: true },
      { text: 's', marked: false },
    ]);
  });
});
