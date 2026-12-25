import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FileInfo } from '@/lib/library/preview-file';

import { clearBody } from '../../testing/dom';
import { FilePreviewPdf } from './file-preview-pdf';

const FILE = { id: 'f1', filename: 'tide-tables.pdf', originalFilename: 'tide-tables.pdf' } as FileInfo;

/** A two-page document that draws nothing. */
const pdf = {
  numPages: 2,
  getPage: async () => ({ getViewport: () => ({ width: 400, height: 600 }), render: () => ({ promise: Promise.resolve(), cancel: () => {} }) }),
  loadingTask: { destroy: async () => {} },
};

beforeEach(() => {
  vi.spyOn(FilePreviewPdf.prototype as unknown as { open(): Promise<unknown> }, 'open').mockResolvedValue(pdf);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  clearBody();
});

const button = (label: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;

describe('qt-file-preview-pdf', () => {
  it('hands the focus to the opposite button when the one pressed has reached its limit (#853)', async () => {
    const fixture = TestBed.createComponent(FilePreviewPdf);
    document.body.append(fixture.nativeElement);
    fixture.componentRef.setInput('file', FILE);
    fixture.componentRef.setInput('fileUrl', '/files/tide-tables.pdf');
    fixture.detectChanges();
    await vi.waitFor(() => expect(button('Next page')).toBeTruthy());
    const press = async (label: string) => {
      button(label).focus();
      button(label).click();
      await fixture.whenStable();
    };

    await press('Next page');
    expect(button('Next page').disabled).toBe(true);
    expect(document.activeElement).toBe(button('Previous page'));
    await press('Previous page');
    expect(document.activeElement).toBe(button('Next page'));

    await press('Zoom in');
    expect(document.activeElement).toBe(button('Zoom in'));
    while (!button('Zoom in').disabled) await press('Zoom in');
    expect(document.activeElement).toBe(button('Zoom out'));
  });
});
