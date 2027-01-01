import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount, nextFrame, pressKey, settle } from '../testing/dom';
import { MemoryCascadeDialog, type MemoryCascadeAction, type MemoryCascadeChoice } from './memory-cascade-dialog';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MemoryCascadeDialog],
  template: `
    <qt-memory-cascade-dialog
      [open]="open()"
      [act]="act()"
      [memoryCount]="memoryCount()"
      [memoryCountBeyondLine]="beyond()"
      [savedAction]="savedAction()"
      [memorySource]="memorySource()"
      [rereadable]="rereadable()"
      [busy]="busy()"
      [isSwipeGroup]="isSwipeGroup()"
      [swipeCount]="swipeCount()"
      (closed)="closes.set(closes() + 1)"
      (confirmed)="confirmations.set(confirmations().concat($event))"
    />
  `,
})
class Host {
  readonly open = signal(true);
  readonly act = signal<'delete' | 'regenerate'>('delete');
  readonly memoryCount = signal(2);
  readonly beyond = signal(0);
  readonly savedAction = signal<MemoryCascadeAction | null>(null);
  readonly memorySource = signal<'turn' | 'carina'>('turn');
  readonly rereadable = signal(true);
  readonly busy = signal(false);
  readonly isSwipeGroup = signal(false);
  readonly swipeCount = signal(1);
  readonly closes = signal(0);
  readonly confirmations = signal<MemoryCascadeChoice[]>([]);
}

/** A caller that gives no swipe count. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MemoryCascadeDialog],
  template: `<qt-memory-cascade-dialog [open]="true" [memoryCount]="2" [isSwipeGroup]="true" />`,
})
class UncountedHost {}

const dialog = () => document.querySelector<HTMLElement>('[data-qt-modal]');
const radios = () => [...document.querySelectorAll<HTMLInputElement>('input[type="radio"][name="cascadeAction"]')];
const tickBox = () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
const button = (name: string) => byText(name, dialog()!) as HTMLButtonElement;

function choose(input: HTMLInputElement): void {
  input.click();
}

describe('MemoryCascadeDialog', () => {
  afterEach(() => clearBody());

  async function show(setup: (host: Host) => void = () => {}) {
    const mounted = mount(Host);
    setup(mounted.fixture.componentInstance);
    await settle(mounted.fixture);
    return mounted;
  }

  it('is an alert dialog named by its title', async () => {
    await show();
    const shell = dialog()!;
    expect(shell.getAttribute('role')).toBe('alertdialog');
    expect(shell.classList.contains('max-w-md')).toBe(true);
    expect(shell.classList.contains('p-6')).toBe(true);
    const title = byText('Delete Message', shell);
    expect(title.tagName).toBe('H2');
    expect([...title.classList].sort()).toEqual(['mb-4', 'qt-heading-sm']);
    expect(shell.getAttribute('aria-labelledby')).toBe(title.id);
    expect(shell.querySelector('.qt-dialog-header')).toBeNull();
    expect(shell.querySelector('.qt-dialog-body')!.classList.contains('overflow-y-auto')).toBe(true);
  });

  it('draws nothing while closed', async () => {
    await show((host) => host.open.set(false));
    expect(dialog()).toBeNull();
    expect(document.body.textContent).not.toContain('Delete Message');
  });

  it('says the count is the turn\'s', async () => {
    const { fixture } = await show();
    expect(dialog()!.textContent).toContain('the turn this line belongs to');

    fixture.componentInstance.memorySource.set('carina');
    await settle(fixture);
    expect(byText('The Commonplace Book holds 2 memories drawn from this answer.')).toBeTruthy();
  });

  it('counts the memories and singularises one', async () => {
    const { fixture } = await show();
    expect(byText('The Commonplace Book holds 2 memories drawn from the turn this line belongs to.').className).toBe('qt-text-small mb-4');

    fixture.componentInstance.memoryCount.set(1);
    await settle(fixture);
    expect(byText('The Commonplace Book holds 1 memory drawn from the turn this line belongs to.')).toBeTruthy();
    expect(byText('What would you like to do with the memories?').className).toBe('qt-text-small mb-4');
  });

  it('counts the swipes and singularises one (#281)', async () => {
    const { fixture } = await show((host) => {
      host.isSwipeGroup.set(true);
      host.swipeCount.set(3);
    });
    expect(byText('This message has 3 swipes. The Commonplace Book holds 2 memories drawn from the turn this line belongs to.')).toBeTruthy();

    fixture.componentInstance.memoryCount.set(1);
    fixture.componentInstance.swipeCount.set(1);
    await settle(fixture);
    expect(byText('This message has 1 swipe. The Commonplace Book holds 1 memory drawn from the turn this line belongs to.')).toBeTruthy();
  });

  it('takes a swipe group with no count given as one swipe', async () => {
    await settle(mount(UncountedHost).fixture);
    expect(byText('This message has 1 swipe. The Commonplace Book holds 2 memories drawn from the turn this line belongs to.')).toBeTruthy();
  });

  it('offers the three actions, each named and explained, with deletion chosen', async () => {
    await show();
    expect(radios().map((radio) => radio.value)).toEqual(['DELETE_MEMORIES', 'KEEP_MEMORIES', 'REGENERATE_MEMORIES']);
    expect(radios().map((radio) => radio.checked)).toEqual([true, false, false]);
    expect(radios().every((radio) => radio.className === 'mt-0.5')).toBe(true);
    const labels = radios().map((radio) => radio.closest('label')!);
    expect(labels.map((label) => label.querySelector('span')!.textContent)).toEqual([
      'Delete memories too',
      'Keep memories',
      'Delete and regenerate',
    ]);
    expect(labels.map((label) => label.querySelector('p')!.textContent!.trim())).toEqual([
      'Permanently remove every one of them',
      'Memories will be orphaned (no link to source message)',
      'Delete old memories and extract new ones from what is left of the turn',
    ]);
    expect(radios()[0].closest('label')!.className).toBe(
      'flex items-start gap-3 cursor-pointer p-2 rounded-lg hover:qt-bg-surface-hover transition-colors',
    );
    expect(byText('Keep memories').className).toBe('qt-text-small font-medium');
    expect(byText('Permanently remove every one of them').className).toBe('qt-text-xs qt-text-secondary mt-0.5');

    expect(tickBox().checked).toBe(false);
    expect(tickBox().closest('label')!.textContent!.trim()).toBe(
      'Remember this choice: whenever I delete a message, strike out every memory of its whole turn, those of its other lines included, ' +
        'and do not ask me again (can be changed in Settings)',
    );
    expect(tickBox().closest('label')!.className).toBe(
      'flex items-start gap-2 cursor-pointer mb-6 p-2 rounded-lg hover:qt-bg-surface-hover transition-colors',
    );
  });

  it('offers no reread when nothing would be left to read, and says why', async () => {
    const { fixture } = await show();
    choose(radios()[2]);
    await settle(fixture);
    fixture.componentInstance.rereadable.set(false);
    await settle(fixture);
    expect(radios().map((radio) => radio.value)).toEqual(['DELETE_MEMORIES', 'KEEP_MEMORIES']);
    expect(radios()[0].checked).toBe(true);
    expect(dialog()!.textContent).toContain('With this line struck out, nothing remains from which fresh memories might be drawn.');
    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()).toEqual([{ action: 'DELETE_MEMORIES', rememberChoice: false }]);
  });

  it('takes no second click while the deletion is under way, and can still be left', async () => {
    const { fixture } = await show((host) => host.busy.set(true));
    expect(button('Deleting…').disabled).toBe(true);
    expect(button('Cancel').disabled).toBe(false);
    button('Deleting…').click();
    expect(fixture.componentInstance.closes()).toBe(0);
    button('Cancel').click();
    pressKey('Escape');
    await settle(fixture);
    expect(fixture.componentInstance.confirmations()).toEqual([]);
    expect(fixture.componentInstance.closes()).toBe(2);
  });

  it('confirms with the default action and nothing remembered', async () => {
    const { fixture } = await show();
    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()).toEqual([{ action: 'DELETE_MEMORIES', rememberChoice: false }]);
    expect(fixture.componentInstance.closes()).toBe(0);
  });

  it('confirms with the chosen action and the remembered tick', async () => {
    const { fixture } = await show();
    choose(radios()[2]);
    tickBox().click();
    await settle(fixture);
    expect(radios().map((radio) => radio.checked)).toEqual([false, false, true]);

    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()).toEqual([{ action: 'REGENERATE_MEMORIES', rememberChoice: true }]);

    choose(radios()[1]);
    tickBox().click();
    await settle(fixture);
    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()[1]).toEqual({ action: 'KEEP_MEMORIES', rememberChoice: false });
  });

  it('has the destructive footer: Cancel focused, and a red button that names the deed', async () => {
    const { fixture } = await show();
    await nextFrame();
    await settle(fixture);
    expect(button('Delete message').className).toBe('qt-button-destructive');
    expect(button('Cancel').className).toBe('qt-button-secondary');
    expect(document.activeElement).toBe(button('Cancel'));
  });

  it('closes on Cancel and on Escape, without asking about the choice made', async () => {
    const { fixture } = await show();
    await nextFrame();
    choose(radios()[1]);
    await settle(fixture);

    button('Cancel').click();
    expect(fixture.componentInstance.closes()).toBe(1);

    pressKey('Escape');
    await settle(fixture);
    expect(fixture.componentInstance.closes()).toBe(2);
    expect(fixture.componentInstance.confirmations()).toEqual([]);
    expect(document.body.textContent).not.toContain('Discard changes');
  });

  const warning = () => document.querySelector<HTMLElement>('[data-testid="memory-cascade-warning"]');

  it('warns only when memories of other lines would go, and says how many', async () => {
    const { fixture } = await show((host) => host.memoryCount.set(30));
    expect(warning()).toBeNull();

    const host = fixture.componentInstance;
    const says = async (all: number, others: number) => {
      host.memoryCount.set(all);
      host.beyond.set(others);
      await settle(fixture);
      return warning()!.textContent;
    };
    expect(await says(30, 29)).toBe(
      'Take heed: a turn is remembered all of a piece, and its memories all go together. 29 of these 30 belong to other lines of the turn, ' +
        'not to the one you are deleting, and would be struck out too, unless you keep the memories.',
    );
    expect(warning()!.classList.contains('qt-alert-warning')).toBe(true);
    expect(await says(2, 1)).toContain('1 of these 2 belongs to another line');
    expect(await says(2, 2)).toContain('All 2 belong to other lines');
    expect(await says(1, 1)).toContain('This one belongs to another line');
  });

  it('opens on the saved choice each time it is asked in spite of one, and marks it', async () => {
    const { fixture } = await show((host) => {
      host.beyond.set(1);
      host.savedAction.set('REGENERATE_MEMORIES');
    });
    expect(radios().map((radio) => radio.checked)).toEqual([false, false, true]);
    expect(radios().map((radio) => radio.closest('label')!.textContent!.includes('(your standing instruction)'))).toEqual([false, false, true]);

    choose(radios()[1]);
    tickBox().click();
    fixture.componentInstance.open.set(false);
    await settle(fixture);
    fixture.componentInstance.open.set(true);
    await settle(fixture);
    expect(radios().map((radio) => radio.checked)).toEqual([false, false, true]);
    expect(tickBox().checked).toBe(true);
  });

  it('asked in spite of a saved choice, it says why, and is ticked to confirm that choice and no other', async () => {
    const { fixture } = await show((host) => {
      host.beyond.set(1);
      host.savedAction.set('DELETE_MEMORIES');
    });
    expect(document.querySelector('[data-testid="memory-cascade-standing"]')!.textContent).toContain('before such instructions were made to cover the whole turn');
    expect(tickBox().checked).toBe(true);

    choose(radios()[1]);
    await settle(fixture);
    expect(tickBox().checked).toBe(false);
    expect(tickBox().closest('label')!.textContent).toContain('keep the memories and do not ask me again');

    choose(radios()[0]);
    await settle(fixture);
    tickBox().click();
    await settle(fixture);
    button('Delete message').click();
    expect(fixture.componentInstance.confirmations()).toEqual([{ action: 'DELETE_MEMORIES', rememberChoice: false }]);
  });

  describe('for a regenerate', () => {
    it('names the deed, offers what a regenerate can do, and says what a remembered choice covers', async () => {
      const { fixture } = await show((host) => {
        host.act.set('regenerate');
        host.memoryCount.set(3);
        host.beyond.set(2);
        host.isSwipeGroup.set(true);
      });
      expect(byText('Regenerate Reply', dialog()!).tagName).toBe('H2');
      expect(radios().map((radio) => [radio.value, radio.checked])).toEqual([['REGENERATE_MEMORIES', true], ['KEEP_MEMORIES', false]]);
      expect(warning()!.textContent).toContain('2 of these 3 belong to other lines of the turn, not to the one you are regenerating');
      expect(dialog()!.textContent).not.toContain('swipe');
      expect(tickBox().closest('label')!.textContent).toContain(
        'whenever I regenerate a reply, strike out every memory of its whole turn, those of its other lines included',
      );
      button('Regenerate reply').click();
      expect(fixture.componentInstance.confirmations()).toEqual([{ action: 'REGENERATE_MEMORIES', rememberChoice: false }]);
    });

    it('does not take over a tick given for a delete', async () => {
      const { fixture } = await show();
      tickBox().click();
      fixture.componentInstance.open.set(false);
      await settle(fixture);
      fixture.componentInstance.act.set('regenerate');
      fixture.componentInstance.open.set(true);
      await settle(fixture);
      expect(tickBox().checked).toBe(false);
    });
  });

  it('keeps the last choice while it stays on the page, closed and reopened', async () => {
    const { fixture } = await show();
    choose(radios()[1]);
    tickBox().click();
    fixture.componentInstance.open.set(false);
    await settle(fixture);
    expect(dialog()).toBeNull();

    fixture.componentInstance.open.set(true);
    await settle(fixture);
    expect(radios().map((radio) => radio.checked)).toEqual([false, true, false]);
    expect(tickBox().checked).toBe(true);
  });
});
