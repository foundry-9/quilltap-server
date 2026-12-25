import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { PaneState, WorkspaceTab } from '@/lib/workspace/types';

import { clearBody, mount, pressKey, settle } from '../testing/dom';
import { TabStrip } from './tab-strip';

const TABS: Record<string, WorkspaceTab> = {
  home: { id: 'home', kind: 'home', title: 'Home', icon: 'brand' },
  chat: { id: 'chat', kind: 'salon', title: 'The Lighthouse Ledger', icon: 'chat', payload: { chatId: 'c-1' } },
  files: { id: 'files', kind: 'files', title: 'Files' },
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabStrip],
  template: `
    <qt-tab-strip
      pane="left"
      [paneState]="paneState()"
      [tabs]="tabs()"
      [draggingId]="draggingId()"
      (selected)="select($event)"
      (closed)="record('closed', $event)"
      (dragStarted)="record('dragStarted', $event)"
      (dragEnded)="record('dragEnded', null)"
      (moved)="record('moved', $event)"
    />
  `,
})
class Host {
  readonly paneState = signal<PaneState>({ order: ['home', 'chat', 'files'], activeTabId: 'chat' });
  readonly tabs = signal(TABS);
  readonly draggingId = signal<string | null>(null);
  readonly events: [string, unknown][] = [];

  record(name: string, value: unknown): void {
    this.events.push([name, value]);
  }

  /** As the workspace does: a selection becomes the pane's active tab. */
  select(id: string): void {
    this.record('selected', id);
    this.paneState.update((pane) => ({ ...pane, activeTabId: id }));
  }
}

const strip = () => document.querySelector<HTMLElement>('qt-tab-strip') as HTMLElement;
const tabButtons = () => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
const tabButton = (title: string) => tabButtons().find((button) => button.textContent?.trim() === title) as HTMLButtonElement;
const cells = () => [...document.querySelectorAll<HTMLElement>('.qt-tab')];
const closeButton = (title: string) =>
  document.querySelector<HTMLButtonElement>(`button.qt-tab-close[aria-label="Close ${title}"]`) as HTMLButtonElement;

/** jsdom has no DragEvent: a plain bubbling event with a stand-in `dataTransfer`. */
function drag(type: string, target: EventTarget) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const dataTransfer = { effectAllowed: 'none', setData: vi.fn() };
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
  return { event, dataTransfer };
}

describe('qt-tab-strip', () => {
  let fixture: ComponentFixture<Host>;
  let host: Host;

  beforeEach(async () => {
    fixture = mount(Host).fixture;
    host = fixture.componentInstance;
    await settle(fixture);
  });

  afterEach(() => {
    clearBody();
  });

  it('is a tablist named for its pane, holding one tab per id in the pane’s order', () => {
    expect(strip().getAttribute('role')).toBe('tablist');
    expect(strip().classList.contains('qt-tab-strip')).toBe(true);
    expect(strip().getAttribute('data-pane')).toBe('left');
    expect(tabButtons().map((button) => button.textContent?.trim())).toEqual(['Home', 'The Lighthouse Ledger', 'Files']);
    expect(cells().map((cell) => cell.getAttribute('data-tab-kind'))).toEqual(['home', 'salon', 'files']);
    expect(cells().every((cell) => cell.getAttribute('role') === 'presentation' && cell.draggable)).toBe(true);
  });

  it('skips an id the store no longer holds', async () => {
    host.paneState.set({ order: ['home', 'gone', 'files'], activeTabId: 'home' });
    await settle(fixture);
    expect(tabButtons().map((button) => button.textContent?.trim())).toEqual(['Home', 'Files']);
  });

  it('marks the active tab as selected and the only Tab stop', () => {
    expect(tabButtons().map((button) => button.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
    expect(tabButtons().map((button) => button.getAttribute('tabindex'))).toEqual(['-1', '0', '-1']);
    expect(cells().map((cell) => cell.classList.contains('qt-tab-active'))).toEqual([false, true, false]);
  });

  it('carries the whole title as a tooltip and names the close keys', () => {
    const chat = tabButton('The Lighthouse Ledger');
    expect(chat.getAttribute('title')).toBe('The Lighthouse Ledger');
    expect(chat.getAttribute('aria-keyshortcuts')).toBe('Delete Backspace');
    expect(chat.getAttribute('type')).toBe('button');
  });

  it('draws an icon only for a tab that has one', () => {
    expect(tabButton('Home').querySelector('.qt-tab-icon')).not.toBeNull();
    expect(tabButton('Files').querySelector('.qt-tab-icon')).toBeNull();
  });

  it('selects a tab when it is clicked', async () => {
    tabButton('Files').click();
    await settle(fixture);
    expect(host.events).toEqual([['selected', 'files']]);
    expect(tabButton('Files').getAttribute('aria-selected')).toBe('true');
    expect(tabButton('Files').getAttribute('tabindex')).toBe('0');
    expect(tabButton('The Lighthouse Ledger').getAttribute('tabindex')).toBe('-1');
  });

  describe('the close cross', () => {
    it('is a pointer convenience: named, hidden from assistive technology and out of the Tab order', () => {
      const cross = closeButton('Files');
      expect(cross.getAttribute('title')).toBe('Close Files');
      expect(cross.getAttribute('aria-hidden')).toBe('true');
      expect(cross.getAttribute('tabindex')).toBe('-1');
      expect(cross.getAttribute('type')).toBe('button');
    });

    it('closes its tab without selecting it', () => {
      closeButton('Files').click();
      expect(host.events).toEqual([['closed', 'files']]);
    });

    it('keeps a press on it from reaching the tab (so it never starts a drag or a selection)', () => {
      const seen = vi.fn();
      cells()[2]?.addEventListener('pointerdown', seen);
      closeButton('Files').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      expect(seen).not.toHaveBeenCalled();
    });

    // The strip has no rule of its own for Home: every tab is drawn the same,
    // cross included. What closing the last tab does is the reducer's.
    it('is drawn for the Home tab as for any other', () => {
      expect(closeButton('Home')).not.toBeNull();
      closeButton('Home').click();
      expect(host.events).toEqual([['closed', 'home']]);
    });
  });

  describe('keyboard', () => {
    const focusChat = () => {
      const chat = tabButton('The Lighthouse Ledger');
      chat.focus();
      return chat;
    };

    it('moves to the next tab with the right arrow, selecting and focusing it', async () => {
      const event = pressKey('ArrowRight', focusChat());
      await settle(fixture);
      expect(event.defaultPrevented).toBe(true);
      expect(host.events).toEqual([['selected', 'files']]);
      expect(document.activeElement).toBe(tabButton('Files'));
      expect(tabButton('Files').getAttribute('tabindex')).toBe('0');
    });

    it('moves to the previous tab with the left arrow', () => {
      pressKey('ArrowLeft', focusChat());
      expect(host.events).toEqual([['selected', 'home']]);
      expect(document.activeElement).toBe(tabButton('Home'));
    });

    it('wraps round both ends', () => {
      tabButton('Files').focus();
      pressKey('ArrowRight');
      expect(host.events.at(-1)).toEqual(['selected', 'home']);
      expect(document.activeElement).toBe(tabButton('Home'));

      pressKey('ArrowLeft');
      expect(host.events.at(-1)).toEqual(['selected', 'files']);
      expect(document.activeElement).toBe(tabButton('Files'));
    });

    it('goes to the first tab on Home and the last on End', () => {
      pressKey('End', focusChat());
      expect(host.events.at(-1)).toEqual(['selected', 'files']);
      expect(document.activeElement).toBe(tabButton('Files'));

      pressKey('Home');
      expect(host.events.at(-1)).toEqual(['selected', 'home']);
      expect(document.activeElement).toBe(tabButton('Home'));
    });

    it('closes the focused tab on Delete', () => {
      const event = pressKey('Delete', focusChat());
      expect(event.defaultPrevented).toBe(true);
      expect(host.events).toEqual([['closed', 'chat']]);
    });

    it('closes the focused tab on Backspace, which a Mac’s delete key reports', () => {
      const event = pressKey('Backspace', focusChat());
      expect(event.defaultPrevented).toBe(true);
      expect(host.events).toEqual([['closed', 'chat']]);
    });

    it('does not close on a close key held with a modifier', () => {
      const event = pressKey('Delete', focusChat(), { ctrlKey: true });
      expect(event.defaultPrevented).toBe(false);
      expect(host.events).toEqual([]);
    });

    it('leaves every other key alone', () => {
      const chat = focusChat();
      for (const key of ['ArrowDown', 'ArrowUp', 'a', 'Enter', 'Tab']) {
        expect(pressKey(key, chat).defaultPrevented).toBe(false);
      }
      expect(host.events).toEqual([]);
    });
  });

  describe('dragging', () => {
    it('starts a drag with the tab’s id as its data', () => {
      const { dataTransfer } = drag('dragstart', cells()[1] as HTMLElement);
      expect(dataTransfer.effectAllowed).toBe('move');
      expect(dataTransfer.setData).toHaveBeenCalledWith('text/plain', 'chat');
      expect(host.events).toEqual([['dragStarted', 'chat']]);
    });

    it('reports the end of a drag', () => {
      drag('dragend', cells()[1] as HTMLElement);
      expect(host.events).toEqual([['dragEnded', null]]);
    });

    it('marks the tab being dragged', async () => {
      host.draggingId.set('chat');
      await settle(fixture);
      expect(cells().map((cell) => cell.classList.contains('qt-tab-dragging'))).toEqual([false, true, false]);
    });

    it('accepts a drop only while a tab is being dragged', async () => {
      expect(drag('dragover', cells()[0] as HTMLElement).event.defaultPrevented).toBe(false);
      expect(drag('dragover', strip()).event.defaultPrevented).toBe(false);
      drag('drop', cells()[0] as HTMLElement);
      drag('drop', strip());
      expect(host.events).toEqual([]);

      host.draggingId.set('files');
      await settle(fixture);
      expect(drag('dragover', cells()[0] as HTMLElement).event.defaultPrevented).toBe(true);
      expect(drag('dragover', strip()).event.defaultPrevented).toBe(true);
    });

    it('moves the dragged tab to the place of the tab it is dropped on, once', async () => {
      host.draggingId.set('files');
      await settle(fixture);
      const { event } = drag('drop', cells()[0] as HTMLElement);
      expect(event.defaultPrevented).toBe(true);
      // The strip's own drop handler must not answer too.
      expect(host.events).toEqual([
        ['moved', { id: 'files', toIndex: 0 }],
        ['dragEnded', null],
      ]);
    });

    it('counts the index in the pane’s own order, as the store does', async () => {
      host.paneState.set({ order: ['home', 'gone', 'files'], activeTabId: 'home' });
      host.draggingId.set('chat');
      await settle(fixture);
      drag('drop', cells()[1] as HTMLElement);
      expect(host.events[0]).toEqual(['moved', { id: 'chat', toIndex: 2 }]);
    });

    it('moves a tab dropped on the strip’s empty space to the end', async () => {
      host.draggingId.set('visitor');
      await settle(fixture);
      const { event } = drag('drop', strip());
      expect(event.defaultPrevented).toBe(true);
      expect(host.events).toEqual([
        ['moved', { id: 'visitor', toIndex: 3 }],
        ['dragEnded', null],
      ]);
    });
  });

  it('keeps the active tab in view when the strip scrolls sideways', async () => {
    const scrollIntoView = vi.fn();
    (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView = scrollIntoView;
    try {
      host.select('files');
      await settle(fixture);
      expect(scrollIntoView).toHaveBeenCalledWith({ inline: 'nearest', block: 'nearest' });
      expect(scrollIntoView.mock.contexts.at(-1)).toBe(cells()[2]);
    } finally {
      delete (HTMLElement.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });
});
