import { TestBed } from '@angular/core/testing';

import { clearBody } from '../../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../../testing/query-harness';
import { ToastService } from '../../../ui/toast.service';
import { button, hasButton, mountSettings } from '../../settings/spec-harness';
import { SPOKEN } from '../card-spec-harness';
import { AlmanackRun } from './almanack-run';
import { CapabilitiesReportCard } from './capabilities-report-card';

const TOOLS = '/api/v1/system/tools?action=capabilities-report-';
const REPORT = { reportId: 'r1', filename: 'almanack.md', content: '# The House\n\n| Room | Lamps |\n|---|---|\n| Attic | 2 |\n\n<script>x</script>' };

/** An answer whose body the spec sends when it likes. */
function held() {
  let body!: ReadableStreamDefaultController<Uint8Array>;
  const answer = new Response(new ReadableStream<Uint8Array>({ start: (controller) => void (body = controller) }));
  const finish = (json: unknown) => {
    body.enqueue(new TextEncoder().encode(JSON.stringify(json)));
    body.close();
  };
  return { finish, answer };
}
const card = (routes: Record<string, RouteAnswer>) =>
  mountSettings(CapabilitiesReportCard, { providers: [SPOKEN], routes: { [`GET ${TOOLS}list`]: { reports: [] }, ...routes } });
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the Almanack', () => {
  it('keeps its run apart from the card, and is shown when it is bound', async () => {
    const { finish, answer } = held();
    const { until } = await card({ [`POST ${TOOLS}generate`]: () => answer });
    await until(() => expect(hasButton('Compile the Almanack')).toBe(true));
    button('Compile the Almanack').click();
    await until(() => expect(button('Compiling the Almanack…').disabled).toBe(true));
    expect(TestBed.inject(AlmanackRun).state().running).toBe(true);
    finish(REPORT);
    await until(() => expect(dialog()).not.toBeNull());
    await until(() => expect(dialog()?.querySelector('table')?.textContent ?? '').toContain('Attic'));
    // Raw HTML in a report is shown as words, never run.
    expect(dialog()!.querySelector('script')).toBeNull();
    expect(dialog()!.textContent).toContain('<script>x</script>');
    expect(dialog()!.querySelector('a[download]')?.getAttribute('href')).toContain('reportId=r1&download=true');
    button('Close', dialog()!.querySelector('.qt-dialog-footer-default')!).click();
    await until(() => expect(dialog()).toBeNull());
    expect(TestBed.inject(AlmanackRun).state().finished).toBeNull();
  });

  it('is shown by the next card to open when it was finished with none', async () => {
    const { until } = await card({});
    // As a run leaves it that ended while the card was folded.
    (TestBed.inject(AlmanackRun) as unknown as { patch: (change: object) => void }).patch({ finished: { id: 'r1', filename: 'almanack.md', content: '# Kept' } });
    await until(() => expect(dialog()?.textContent).toContain('Kept'));
  });

  it('says why it could not be compiled', async () => {
    const { element, until } = await card({ [`POST ${TOOLS}generate`]: () => jsonResponse({ error: 'The binder is out.' }, 500) });
    await until(() => expect(hasButton('Compile the Almanack')).toBe(true));
    button('Compile the Almanack').click();
    await until(() => expect(element.textContent).toContain('The binder is out.'));
    expect(TestBed.inject(ToastService).toasts().map((toast) => toast.message)).toContain('The binder is out.');
    expect(button('Compile the Almanack').disabled).toBe(false);
  });

  it('reads and burns an earlier edition', async () => {
    const { requests, until } = await card({
      [`GET ${TOOLS}list`]: { reports: [{ id: 'old', filename: 'old.md', createdAt: '2026-10-13T10:00:00.000Z', size: 2048 }] },
      [`GET ${TOOLS}get&reportId=old`]: { content: '# Older' },
      [`POST ${TOOLS}delete`]: { success: true },
    });
    await until(() => expect(hasButton('View Report')).toBe(true));
    button('View Report').click();
    await until(() => expect(dialog()?.querySelector('h1')?.textContent).toBe('Older'));
    button('Close', dialog()!.querySelector('.qt-dialog-footer-default')!).click();
    await until(() => expect(dialog()).toBeNull());
    button('Delete Report').click();
    // The confirmation is the workspace's own dialog; without it here, nothing is deleted unasked.
    expect(requests.some((one) => one.url === `${TOOLS}delete`)).toBe(false);
  });
});
