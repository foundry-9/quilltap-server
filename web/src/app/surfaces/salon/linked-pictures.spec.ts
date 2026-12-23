import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { LinkedPictures } from './linked-pictures';

afterEach(() => clearBody());

describe('LinkedPictures', () => {
  it('shows the picture a link names over the window, only to be looked at', async () => {
    const pictures = TestBed.inject(LinkedPictures);
    const viewer = () => document.querySelector('[role="dialog"]');
    const settled = (check: () => void) =>
      vi.waitFor(() => {
        TestBed.tick();
        check();
      });
    pictures.open({ src: '/map.png', filename: 'map.png' });
    await settled(() => expect(viewer()?.querySelector('img')?.getAttribute('src')).toBe('/map.png'));
    expect(viewer()!.querySelector('[aria-label="Delete image"]')).toBeNull();
    viewer()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    await settled(() => expect(viewer()).toBeNull());
  });
});
