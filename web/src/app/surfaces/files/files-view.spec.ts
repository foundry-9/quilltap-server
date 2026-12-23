import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { WorkspaceBackdropRegistry, provideSubsystemBackdropReporter } from '../../workspace/workspace-backdrop';
import { WorkspaceTabRef } from '../../workspace/workspace-tab';
import { FilesView } from './files-view';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe('FilesView', () => {
  it('is Quilltap Uploads in the Library browser, with what the page is for', async () => {
    vi.stubGlobal(
      'fetch',
      routedFetch({
        'GET /api/v1/mount-points?action=stray-files': { strayCount: 0, duplicateCount: 0, uniqueCount: 0, totalSize: 0, uniqueSize: 0, waitingForStartupFiling: false },
        'GET /api/v1/mount-points': { mountPoints: [{ id: 'mp-u', name: 'Quilltap Uploads', isUploadsStore: true }] },
        'GET /api/v1/mount-points/mp-u': { mountPoint: { id: 'mp-u', name: 'Quilltap Uploads', mountType: 'database' } },
        'GET /api/v1/mount-points/mp-u/files': { files: [], folders: [] },
      }).fetchImpl,
    );
    TestBed.configureTestingModule({ providers: [provideTanStackQuery(() => createTestQueryClient()), fakeSession().provider, provideSubsystemBackdropReporter(), { provide: WorkspaceTabRef, useValue: { id: 'tab-files' } }] });
    const fixture = TestBed.createComponent(FilesView);
    const element = fixture.nativeElement as HTMLElement;
    fixture.detectChanges();
    const text = () => element.textContent!.replace(/\s+/g, ' ');
    expect(element.querySelector('h1')!.textContent).toContain('Files');
    await vi.waitFor(() => expect(text()).toContain('Nothing filed here yet.'));
    expect(text()).toContain("Files inside a project are browsed from the project's own page");
    expect(text()).toContain("choose the project's store");
    expect(TestBed.inject(WorkspaceBackdropRegistry).entries()).toEqual({ 'tab-files': { url: '/images/commonplace_book.webp', isSalon: false } });
  });
});
