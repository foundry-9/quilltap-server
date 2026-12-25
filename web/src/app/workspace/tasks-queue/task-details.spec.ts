import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import type { BackgroundJob } from '@/lib/schemas/job.types';

import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { TaskDetails } from './task-details';

function job(overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    id: 'job-oilcan',
    type: 'TITLE_UPDATE',
    status: 'FAILED',
    payload: { chatId: 'chat-brass', attempt: 2 },
    priority: 300,
    attempts: 2,
    maxAttempts: 3,
    lastError: 'The provider hung up',
    scheduledAt: '2026-03-01T11:57:00.000Z',
    createdAt: '2026-03-01T11:00:00.000Z',
    updatedAt: '2026-03-01T11:57:00.000Z',
    ...overrides,
  } as BackgroundJob;
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TaskDetails],
  template: `
    <qt-task-details
      [job]="job()"
      [open]="open()"
      [jobActionLoading]="loading()"
      [formatDate]="formatDate"
      (closed)="events.push('closed')"
      (deleteRequested)="events.push('delete')"
    />
  `,
})
class Host {
  readonly job = signal(job());
  readonly open = signal(true);
  readonly loading = signal<string | null>(null);
  readonly events: string[] = [];
  readonly formatDate = (dateString: string) => `formatted ${dateString}`;
}

describe('qt-task-details', () => {
  afterEach(() => clearBody());

  async function show(overrides: Partial<BackgroundJob> = {}) {
    const mounted = mount(Host);
    mounted.fixture.componentInstance.job.set(job(overrides));
    await settle(mounted.fixture);
    const dialog = document.querySelector<HTMLElement>('.qt-dialog')!;
    return { fixture: mounted.fixture, host: mounted.fixture.componentInstance, dialog };
  }

  /** The value drawn under a caption in the metadata grid. */
  function field(dialog: HTMLElement, caption: string): HTMLElement {
    const label = [...dialog.querySelectorAll<HTMLElement>('span.qt-text-xs')].find(
      (span) => span.textContent?.trim() === caption,
    );
    if (!label) throw new Error(`No field captioned “${caption}”`);
    return label.nextElementSibling as HTMLElement;
  }

  const button = (dialog: HTMLElement, label: string) =>
    [...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;

  it('is a dialog named Job Details, drawn with the card’s own classes', async () => {
    const { dialog } = await show();
    expect(dialog.getAttribute('role')).toBe('dialog');
    const title = document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')!;
    expect(title.textContent?.trim()).toBe('Job Details');
    expect(title.className).toBe('qt-heading-4 qt-text');
    const classes = (of: Element) => (of.getAttribute('class') ?? '').split(/\s+/);
    expect(classes(dialog)).toEqual(
      expect.arrayContaining(['qt-dialog', 'max-w-2xl', 'w-full', 'mx-4', '!max-h-[80cqh]', 'overflow-hidden']),
    );
    expect(classes(dialog.querySelector('.qt-dialog-body')!).sort()).toEqual(
      ['flex', 'flex-1', 'flex-col', 'min-h-0', 'qt-dialog-body'].sort(),
    );
    expect(classes(dialog.querySelector('.qt-dialog-footer')!).sort()).toEqual(
      ['border-t', 'flex', 'items-center', 'justify-between', 'p-4', 'qt-bg-muted/30', 'qt-dialog-footer'].sort(),
    );
    expect(dialog.querySelector('p.qt-text-small')!.textContent?.trim()).toBe('TITLE_UPDATE');
  });

  it('shows status, lane, attempts, schedule, the last error and the parameters', async () => {
    const { dialog } = await show();
    expect(field(dialog, 'Status').textContent?.trim()).toBe('FAILED');
    expect(field(dialog, 'Status').className.split(' ').sort()).toEqual(['font-medium', 'qt-text-destructive']);
    expect(field(dialog, 'Lane').textContent?.trim()).toBe('The Card Catalogue');
    expect(field(dialog, 'Lane').title).toBe(
      'Rendering and indexing, that the stacks may be searched. Brisk work, done second.',
    );
    expect(field(dialog, 'Attempts').textContent?.trim()).toBe('2 / 3');
    expect(field(dialog, 'Scheduled').textContent?.trim()).toBe('formatted 2026-03-01T11:57:00.000Z');
    expect(field(dialog, 'Last Error').textContent?.trim()).toBe('The provider hung up');
    expect(field(dialog, 'Job Parameters').tagName).toBe('PRE');
    expect(field(dialog, 'Job Parameters').textContent).toBe(JSON.stringify({ chatId: 'chat-brass', attempt: 2 }, null, 2));
  });

  it('draws a dash for a priority no lane uses, and no error block without an error', async () => {
    const { dialog } = await show({ priority: 0, lastError: null });
    expect(field(dialog, 'Lane').textContent?.trim()).toBe('—');
    expect(field(dialog, 'Lane').hasAttribute('title')).toBe(false);
    expect(dialog.textContent).not.toContain('Last Error');
  });

  it.each([
    ['CHARACTER_AVATAR_GENERATION', 'Waiting for the next turn'],
    ['EMBEDDING_GENERATE', 'Waiting for an API key'],
  ] as const)('a held %s job reads %s as its status and its schedule', async (type, label) => {
    const { dialog } = await show({ status: 'HELD', type });
    expect(field(dialog, 'Status').textContent?.trim()).toBe(label);
    expect(field(dialog, 'Status').className.split(' ').sort()).toEqual(['font-medium', 'qt-text-warning']);
    expect(field(dialog, 'Scheduled').textContent?.trim()).toBe(label);
  });

  it('Close, the cross and Escape report closed; Delete Job reports its own', async () => {
    const { dialog, host } = await show();
    button(dialog, 'Close').click();
    dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    dialog.focus();
    pressKey('Escape', dialog);
    expect(host.events).toEqual(['closed', 'closed', 'closed']);

    button(dialog, 'Delete Job').click();
    expect(host.events).toEqual(['closed', 'closed', 'closed', 'delete']);
    expect(button(dialog, 'Delete Job').className).toBe('qt-button qt-button-secondary hover:qt-text-destructive');
  });

  it('offers no delete for a job that is running', async () => {
    const { dialog } = await show({ status: 'PROCESSING' });
    expect(button(dialog, 'Delete Job')).toBeUndefined();
    expect(button(dialog, 'Close')).toBeDefined();
  });

  it('disables Delete Job and spins while this job’s action is in flight', async () => {
    const { fixture, dialog, host } = await show();
    expect(button(dialog, 'Delete Job').disabled).toBe(false);
    expect(button(dialog, 'Delete Job').querySelector('[data-icon="trash"]')).not.toBeNull();

    host.loading.set('job-oilcan');
    await settle(fixture);
    expect(button(dialog, 'Delete Job').disabled).toBe(true);
    expect(button(dialog, 'Delete Job').querySelector('svg.animate-spin')).not.toBeNull();
  });

  it('draws nothing while closed', async () => {
    const { fixture, host } = await show();
    host.open.set(false);
    await settle(fixture);
    expect(document.querySelector('.qt-dialog')).toBeNull();
  });
});
