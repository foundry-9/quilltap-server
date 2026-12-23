import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { StrayFileSurvey } from '@/lib/files/stray-files.types';

import { clearBody } from '../../testing/dom';
import { createTestQueryClient, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { StrayFilesNotice } from './stray-files-notice';

const confirm = vi.fn(async (_options: unknown) => true);
const SURVEY: StrayFileSurvey = { strayCount: 3, duplicateCount: 1, uniqueCount: 2, totalSize: 3072, uniqueSize: 2048, waitingForStartupFiling: false };
const STRAYS = 'GET /api/v1/mount-points?action=stray-files';
const SETTLE = 'POST /api/v1/mount-points?action=settle-stray-files';

function open(routes: Record<string, RouteAnswer>) {
  const stub = routedFetch(routes);
  vi.stubGlobal('fetch', stub.fetchImpl);
  TestBed.configureTestingModule({ providers: [provideTanStackQuery(() => createTestQueryClient()), { provide: DialogService, useValue: { confirm } }] });
  const fixture = TestBed.createComponent(StrayFilesNotice);
  document.body.appendChild(fixture.nativeElement as HTMLElement);
  fixture.detectChanges();
  return { fixture, element: fixture.nativeElement as HTMLElement, requests: stub.requests };
}
const text = (element: HTMLElement) => element.textContent!.replace(/\s+/g, ' ').trim();
const button = (element: HTMLElement, name: string) => [...element.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;

beforeEach(() => confirm.mockClear());
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('StrayFilesNotice', () => {
  it('counts the strays, the copies and the ones that are nowhere else', async () => {
    const { element } = open({ [STRAYS]: SURVEY });
    await vi.waitFor(() =>
      expect(text(element)).toContain(
        '3 stray files (3.0 KB) turned up loose in the files directory, belonging to no store at all. One is a copy of something already on file, and will simply be cleared away. 2 exist nowhere else, and may be filed here under recovered/ or thrown out.',
      ),
    );
  });

  it.each([
    ['there are none', { ...SURVEY, strayCount: 0 }],
    ['the start-up filing is still going', { ...SURVEY, waitingForStartupFiling: true }],
  ])('draws nothing when %s', async (_when, survey) => {
    const { element, requests, fixture } = open({ [STRAYS]: survey });
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await fixture.whenStable();
    expect(text(element)).toBe('');
  });

  it('files them, and says what was done', async () => {
    const { element, requests } = open({ [STRAYS]: SURVEY, [SETTLE]: { ...SURVEY, mode: 'file', filed: 2, discarded: 1, errors: [] } });
    await vi.waitFor(() => expect(button(element, 'File them')).toBeTruthy());
    button(element, 'File them').click();
    await vi.waitFor(() => expect(TestBed.inject(ToastService).toasts()[0]?.message).toBe('Strays settled: 2 files filed under recovered/, 1 file discarded.'));
    expect(requests.find((r) => r.method === 'POST')?.body).toEqual({ mode: 'file' });
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks before a discard, saying what is lost for good, and stops on a no', async () => {
    confirm.mockResolvedValueOnce(false);
    const { element, requests } = open({ [STRAYS]: SURVEY });
    await vi.waitFor(() => expect(button(element, 'Discard them')).toBeTruthy());
    button(element, 'Discard them').click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalled());
    expect(confirm.mock.calls[0][0]).toMatchObject({ body: 'Discard 3 stray files? 2 files (2.0 KB) exist nowhere else and will be gone for good.', confirmLabel: 'Discard files', tone: 'danger' });
    expect(requests.some((r) => r.method === 'POST')).toBe(false);
  });
});
