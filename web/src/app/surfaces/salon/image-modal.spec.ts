import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { ImageModal } from './image-modal';

const REFUSAL = 'Cannot write to the document store "Ottoline Character Vault": it is being written back to a folder. Try again once the conversion has finished.';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ImageModal', () => {
  it('says why an album did not take the picture (L171)', async () => {
    vi.stubGlobal('fetch', routedFetch({
      'POST /api/v1/characters/char-1/photos': () => Response.json({ error: REFUSAL, code: 'CONFLICT' }, { status: 409 }),
    }).fetchImpl);
    configureQueryTestBed(createTestQueryClient());
    const fixture = TestBed.createComponent(ImageModal);
    fixture.componentRef.setInput('view', {
      src: '/files/quay.webp', filename: 'quay.webp', fileId: 'link-1', albums: [{ id: 'char-1', name: 'Ottoline' }], close: () => {},
    });
    fixture.detectChanges();

    document.querySelector<HTMLButtonElement>(`button[aria-label="Save to Ottoline's photo album"]`)!.click();
    await vi.waitFor(() => expect(TestBed.inject(ToastService).toasts().map((toast) => toast.message)).toEqual([REFUSAL]));
  });
});
