import { ChangeDetectionStrategy, Component } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { Modal } from './modal';
import { modalState } from './modal-state';

interface Profile {
  id: string;
  name: string;
}

/** A settings tab with one modal for both "new" and "edit". */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal],
  template: `
    <button type="button" (click)="modal.openModal()">New profile</button>
    <button type="button" (click)="modal.openModal(existing)">Edit profile</button>
    <qt-modal
      [open]="modal.isOpen()"
      [title]="modal.payload() ? 'Edit Profile' : 'New Profile'"
      (closed)="modal.closeModal()"
    >
      <p data-testid="editing">{{ modal.payload()?.name ?? 'nobody' }}</p>
      <button type="button" (click)="modal.handleSuccess(); modal.closeModal()">Save</button>
    </qt-modal>
  `,
})
class Tab {
  readonly existing: Profile = { id: 'p1', name: 'Ottoline Vance' };
  refreshes = 0;
  readonly modal = modalState<Profile>(() => {
    this.refreshes++;
  });
}

describe('modalState', () => {
  afterEach(() => clearBody());

  it('starts closed with no payload', () => {
    const modal = modalState<Profile>();
    expect(modal.isOpen()).toBe(false);
    expect(modal.payload()).toBeNull();
  });

  it('opens with no payload for the create-new case', () => {
    const modal = modalState<Profile>();
    modal.openModal();
    expect(modal.isOpen()).toBe(true);
    expect(modal.payload()).toBeNull();
  });

  it('opens with the item it is editing', () => {
    const modal = modalState<Profile>();
    const profile = { id: 'p1', name: 'Ottoline Vance' };
    modal.openModal(profile);
    expect(modal.isOpen()).toBe(true);
    expect(modal.payload()).toBe(profile);
  });

  it('keeps a falsy payload that is not undefined', () => {
    const modal = modalState<number>();
    modal.openModal(0);
    expect(modal.payload()).toBe(0);
  });

  it('clears the payload when it closes', () => {
    const modal = modalState<Profile>();
    modal.openModal({ id: 'p1', name: 'Ottoline Vance' });
    modal.closeModal();
    expect(modal.isOpen()).toBe(false);
    expect(modal.payload()).toBeNull();
  });

  it('drops the last payload when opened again for a new item', () => {
    const modal = modalState<Profile>();
    modal.openModal({ id: 'p1', name: 'Ottoline Vance' });
    modal.openModal();
    expect(modal.payload()).toBeNull();
  });

  it('runs onSuccess, and leaves the modal as it is', () => {
    const onSuccess = vi.fn();
    const modal = modalState(onSuccess);
    modal.openModal();
    modal.handleSuccess();
    expect(onSuccess).toHaveBeenCalledTimes(1);
    expect(modal.isOpen()).toBe(true);
  });

  it('does nothing on success without an onSuccess', () => {
    const modal = modalState();
    expect(() => modal.handleSuccess()).not.toThrow();
  });

  it('does not wait for, or trip over, an onSuccess that returns a promise', () => {
    const modal = modalState(() => Promise.resolve('refreshed'));
    expect(modal.handleSuccess()).toBeUndefined();
  });

  it('drives a modal for both new and edit', async () => {
    const { fixture } = mount(Tab);
    await settle(fixture);
    expect(document.querySelector('[role="dialog"]')).toBeNull();

    byText('Edit profile').click();
    await settle(fixture);
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(byText('Edit Profile')).toBeTruthy();
    expect(document.querySelector('[data-testid="editing"]')?.textContent).toBe('Ottoline Vance');

    byText('Save').click();
    await settle(fixture);
    expect(fixture.componentInstance.refreshes).toBe(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(fixture.componentInstance.modal.payload()).toBeNull();

    byText('New profile').click();
    await settle(fixture);
    expect(byText('New Profile')).toBeTruthy();
    expect(document.querySelector('[data-testid="editing"]')?.textContent).toBe('nobody');
  });
});
