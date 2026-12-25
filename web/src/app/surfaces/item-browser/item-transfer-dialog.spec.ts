import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { byText, clearBody, mount, settle } from '../../testing/dom';
import { ToastService } from '../../ui/toast.service';
import { ItemTransferDialog, type ItemTransferWording } from './item-transfer-dialog';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemTransferDialog],
  template: `
    <qt-item-transfer-dialog
      mode="copy"
      [from]="{ scope: 'character', id: 'c1' }"
      [catalogue]="catalogue"
      [wording]="wording"
      note="A copy travels."
      [transfer]="transfer"
      (closed)="closed()"
    />
  `,
})
class Host {
  readonly catalogue = {
    characters: [
      { id: 'c1', name: 'Bertram' },
      { id: 'c2', name: 'Percival' },
    ],
    projects: [],
    groups: [],
  };
  readonly wording: ItemTransferWording = {
    title: (verb) => `${verb} "Lantern" to another atlas`,
    selectId: 'transfer-target',
    generalName: 'Quilltap General',
    placeholder: 'Choose an atlas',
    done: (mode) => `${mode} done`,
    describeError: (_error, fallback) => `refused: ${fallback}`,
    failed: (mode) => `it would not ${mode}`,
  };
  readonly transfer = vi.fn(async (_to: WardrobeContainer): Promise<unknown> => ({}));
  readonly closed = vi.fn();
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
const select = () => document.querySelector<HTMLSelectElement>('select')!;
const submit = () => document.querySelector<HTMLButtonElement>('.qt-dialog-footer .qt-button-primary')!;

async function choose(value: string) {
  select().value = value;
  select().dispatchEvent(new Event('change', { bubbles: true }));
  await settle(fixture);
}

beforeEach(async () => {
  ({ fixture } = mount(Host, [{ provide: ToastService, useValue: toasts }]));
  await settle(fixture);
});

afterEach(() => {
  clearBody();
  vi.clearAllMocks();
});

describe('ItemTransferDialog', () => {
  it('offers every tier but the item’s own, and waits for a choice', async () => {
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Copy "Lantern" to another atlas');
    expect(document.querySelector('label')!.htmlFor).toBe(select().id);
    expect([...select().options].map((option) => option.textContent)).toEqual([
      'Choose an atlas',
      'Percival',
      'Quilltap General',
    ]);
    expect(submit().disabled).toBe(true);
    await choose('character:c2');
    expect(submit().disabled).toBe(false);
  });

  it('sends the transfer, says so and closes', async () => {
    await choose('general:');
    submit().click();
    await vi.waitFor(() => expect(fixture.componentInstance.closed).toHaveBeenCalled());
    expect(fixture.componentInstance.transfer).toHaveBeenCalledWith({ scope: 'general', id: null });
    expect(toasts.success).toHaveBeenCalledWith('copy done');
  });

  it('says it is copying, and stays open on a refusal', async () => {
    let refuse: (error: Error) => void = () => {};
    fixture.componentInstance.transfer.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    await choose('character:c2');
    submit().click();
    fixture.detectChanges();
    expect(submit().textContent).toBe('Copying…');
    expect((byText('Cancel') as HTMLButtonElement).disabled).toBe(true);
    refuse(new Error('no'));
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('refused: it would not copy'));
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
  });
});
