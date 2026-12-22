import { signal, type Signal } from '@angular/core';

/** What `modalState` returns. */
export interface ModalState<T> {
  readonly isOpen: Signal<boolean>;
  /** The item the modal is editing; null for the create-new case and while closed. */
  readonly payload: Signal<T | null>;
  openModal: (payload?: T) => void;
  closeModal: () => void;
  handleSuccess: () => void;
}

/**
 * Settings-tab modal state: the port of `useModalState`
 * (`hooks/useModalState.ts`). It captures the common pattern of "open, close,
 * refresh after success", with an optional payload that is cleared on close.
 *
 * Use the type parameter when the modal needs to know *which* item it is
 * editing: `openModal(item)` keeps it, `closeModal()` clears it. Pass nothing
 * to `openModal()` for the create-new case.
 *
 * @example
 * // Open and close, with a refresh on success
 * protected readonly modal = modalState(() => this.refresh());
 *
 * @example
 * // With an "edit this item" payload
 * protected readonly modal = modalState<Profile>(() => this.refresh());
 * // this.modal.openModal(existingProfile)  edit
 * // this.modal.openModal()                 create
 * // template: <qt-modal [open]="modal.isOpen()" (closed)="modal.closeModal()">
 */
export function modalState<T = void>(onSuccess?: () => unknown): ModalState<T> {
  const isOpen = signal(false);
  const payload = signal<T | null>(null);

  const openModal = (p?: T) => {
    payload.set(p === undefined ? null : p);
    isOpen.set(true);
  };

  const closeModal = () => {
    isOpen.set(false);
    payload.set(null);
  };

  const handleSuccess = () => {
    if (onSuccess) void onSuccess();
  };

  return { isOpen: isOpen.asReadonly(), payload: payload.asReadonly(), openModal, closeModal, handleSuccess };
}
