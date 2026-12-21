import { TestBed } from '@angular/core/testing';
import { provideTanStackQuery, QueryClient } from '@tanstack/angular-query';

import type { SystemStatusResponse } from '@/lib/api/contract/responses/system';
import { queryKeys } from '@/lib/query/keys';

import { App } from './app';

const STATUS: SystemStatusResponse = {
  service: 'quilltap',
  version: '5.0.0-test.1',
  uptimeSeconds: 12,
  ready: true,
  locked: false,
  lock: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('App', () => {
  let queryClient: QueryClient;
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>;

  function render() {
    TestBed.configureTestingModule({
      imports: [App],
      providers: [provideTanStackQuery(() => queryClient)],
    });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    return fixture;
  }

  beforeEach(() => {
    // No retry: a refused request settles at once.
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    queryClient.clear();
    vi.unstubAllGlobals();
  });

  it('asks the status route and shows the version it answers', async () => {
    fetchMock.mockResolvedValue(jsonResponse(STATUS));
    const fixture = render();
    const element = fixture.nativeElement as HTMLElement;

    expect(element.querySelector('[role="status"]')?.textContent).toContain('Enquiring after the version');

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.textContent).toContain('Version 5.0.0-test.1');
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/system/status');
    expect(fetchMock.mock.calls[0]?.[1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it('keeps the answer under the query key from the shared factory', async () => {
    fetchMock.mockResolvedValue(jsonResponse(STATUS));
    const fixture = render();

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(queryClient.getQueryData(queryKeys.system.status)).toEqual(STATUS);
    });
  });

  it('shows the sentence the server sent when the request is refused', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: 'Failed to get server status' }, 500));
    const fixture = render();
    const element = fixture.nativeElement as HTMLElement;

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="alert"]')?.textContent).toContain('Failed to get server status');
    });
    expect(element.textContent).not.toContain('Version');
  });

  it('says what it could not learn when the refusal carries no sentence', async () => {
    fetchMock.mockResolvedValue(new Response('nope', { status: 502 }));
    const fixture = render();
    const element = fixture.nativeElement as HTMLElement;

    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="alert"]')?.textContent).toContain(
        'The server would not say which version it is.',
      );
    });
  });

  it('emits only qt-* classes', () => {
    fetchMock.mockResolvedValue(jsonResponse(STATUS));
    const element = render().nativeElement as HTMLElement;
    const classes = [...element.querySelectorAll('[class]')].flatMap((node) => [...node.classList]);

    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((name) => !name.startsWith('qt-'))).toEqual([]);
  });
});
