import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { AtlasContainer } from '@/lib/atlas/container';
import type { AtlasLoreDraft } from '@/lib/atlas/lore-draft/request-schema';
import { ENDED_WITHOUT_REASON_DRAFT_WARNING } from '@/lib/ui/salon/stream-helpers';

import { expectDiscardQuestion } from '../../testing/discard-question';
import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { atlasFetch } from './atlas-fixtures';
import { AtlasLoreWizard } from './atlas-lore-wizard';


const DRAFT: AtlasLoreDraft = { name: 'The Convertible', aliases: ['the roadster'], graphicPrompt: 'A cream roadster.', knowledge: 'Won at cards.' };
const PROFILES = [
  { id: 'p-default', name: 'The Usual', isDefault: true },
  { id: 'p-brahma', name: 'Brahma Engine', isDefault: false, allowToolUse: true },
  { id: 'p-notools', name: 'Cheap', isDefault: false, allowToolUse: false },
];

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasLoreWizard],
  template: `
    <qt-atlas-lore-wizard [container]="container" containerLabel="Project: Ashfall" (closed)="closed()" (drafted)="drafted($event)" />
  `,
})
class Host {
  readonly container: AtlasContainer = { scope: 'project', id: 'p1' };
  readonly closed = vi.fn();
  readonly drafted = vi.fn();
}

let fixture: ComponentFixture<Host>;
let server: ReturnType<typeof atlasFetch>;
const warning = vi.fn();

/** Each run is answered with the next of `runs`; a run given null stays open. */
async function show(...runs: (object[] | null)[]) {
  const encoder = new TextEncoder();
  server = atlasFetch({
    'GET /api/v1/connection-profiles': { profiles: PROFILES },
    'GET /api/v1/atlas?action=lore-defaults&scope=project&id=p1': { brahmaProfileId: 'p-brahma' },
  });
  const requests: { body: unknown }[] = [];
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (!String(url).includes('draft-from-lore')) return server.fetchImpl(url, init);
    requests.push({ body: JSON.parse(String(init?.body)) });
    const frames = runs.shift();
    // Hand-made, for a clone of a stream would hold the original open.
    return new Response(
      new ReadableStream({
        start(controller) {
          for (const frame of frames ?? []) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
          if (frames) controller.close();
          init?.signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
        },
      }),
    );
  });
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: { warning } }]);
  ({ fixture } = mount(Host));
  await vi.waitFor(async () => {
    await settle(fixture);
    expect(select().value).toBe('p-brahma');
  });
  return requests;
}
const select = () => document.querySelector('select')!;
const labelled = (label: string) =>
  document.getElementById([...document.querySelectorAll('label')].find((l) => l.textContent!.trim() === label)!.htmlFor) as HTMLInputElement;
const button = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent!.trim() === name)!;
async function type(target: HTMLInputElement, value: string) {
  target.value = value;
  target.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
}
const sees = (words: string) =>
  vi.waitFor(async () => {
    await settle(fixture);
    expect(document.body.textContent!.replace(/\s+/g, ' ')).toContain(words);
  });
const done = (draft: AtlasLoreDraft = DRAFT, structured = true) => ({ kind: 'agentResult', result: { draft, structured } });
const SUBJECT = 'What shall Brahma write up?';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  warning.mockReset();
});

describe('AtlasLoreWizard', () => {
  it('needs a subject, and preselects Brahma’s profile without offering a tool-less one', async () => {
    await show();
    expect(button('Draft the entry').disabled).toBe(true);
    expect([...select().options].map((option) => option.textContent)).toEqual(['The Usual (Default)', "Brahma Engine (Brahma's)"]);
    await sees('profiles with tool use switched off are not offered');
    await type(labelled(SUBJECT), 'the Convertible');
    expect(button('Draft the entry').disabled).toBe(false);
    document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
    await sees('Brahma will work from what you write below and nothing else.');
  });

  it('sends the subject, target and profile, shows the draft, and hands it to the editor', async () => {
    const requests = await show([
      { kind: 'toolsDetected', names: ['search'], arguments: [{ query: 'convertible' }] },
      { kind: 'toolResult', index: 0, name: 'search', success: true },
      done(),
    ]);
    await type(labelled(SUBJECT), ' the Convertible ');
    pressKey('Enter', labelled(SUBJECT));
    await sees('Here is the draft.');
    expect(requests[0].body).toEqual({
      subject: 'the Convertible',
      details: '',
      searchStores: true,
      connectionProfileId: 'p-brahma',
      target: { scope: 'project', id: 'p1' },
    });
    expect([...document.querySelectorAll('dd')].map((dd) => dd.textContent!.trim())).toEqual([
      'The Convertible',
      'the roadster',
      'A cream roadster.',
      'Won at cards.',
    ]);
    // The box keeps its white space, so nothing may stand around the words.
    expect([...document.querySelectorAll('dd')].at(-1)!.textContent).toBe('Won at cards.');
    button('Open in the editor').click();
    expect(fixture.componentInstance.drafted).toHaveBeenCalledWith(DRAFT);
  });

  it('shows the searches as they happen, and stops back to the inputs as they were', async () => {
    await show(null);
    await type(labelled(SUBJECT), 'the Convertible');
    button('Draft the entry').click();
    await sees('Brahma is going through the papers…');
    button('Stop').click();
    await sees('Name the thing, and Brahma will go through your papers');
    expect(labelled(SUBJECT).value).toBe('the Convertible');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('revises with the draft and the instruction; a failure leaves the draft', async () => {
    const requests = await show([done()], [done({ ...DRAFT, knowledge: 'Shorter.' })], [{ kind: 'error', message: 'No model.', errorType: 'x', details: '' }]);
    await type(labelled(SUBJECT), 'the Convertible');
    button('Draft the entry').click();
    await sees('Won at cards.');
    expect(button('Revise').disabled).toBe(true);
    await type(labelled('Revise'), ' shorter ');
    button('Revise').click();
    await sees('Shorter.');
    expect(requests[1].body).toMatchObject({ priorDraft: DRAFT, revision: 'shorter' });
    expect(labelled('Revise').value).toBe('');
    await type(labelled('Revise'), 'longer');
    button('Revise').click();
    await sees('No model. The draft is untouched.');
    await sees('Shorter.');
    button('Start over').click();
    await sees('Name the thing');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('warns of a draft that may be cut short, and keeps the draft a cut-off revision replaced (#1112)', async () => {
    await show([done()], [{ ...done({ ...DRAFT, knowledge: 'Won at c' }), endedWithoutReason: true }]);
    await type(labelled(SUBJECT), 'the Convertible');
    button('Draft the entry').click();
    await sees('Won at cards.');
    expect(warning).not.toHaveBeenCalled();
    await type(labelled('Revise'), 'shorter');
    button('Revise').click();
    await sees('This revision may be missing its ending.');
    expect(warning).toHaveBeenCalledExactlyOnceWith(ENDED_WITHOUT_REASON_DRAFT_WARNING);
    button('Show the previous draft').click();
    await sees('Won at cards.');
    button('Open in the editor').click();
    expect(fixture.componentInstance.drafted).toHaveBeenCalledWith(DRAFT);
  });

  it('an error lands back on the inputs; an unstructured answer is flagged', async () => {
    await show(
      [{ kind: 'error', message: 'No model would answer.', errorType: 'x', details: '' }],
      [done({ name: 'the Convertible', aliases: [], graphicPrompt: null, knowledge: null }, false)],
    );
    await type(labelled(SUBJECT), 'the Convertible');
    button('Draft the entry').click();
    await sees('No model would answer.');
    expect(labelled(SUBJECT).value).toBe('the Convertible');
    button('Draft the entry').click();
    await sees(
      'Brahma’s answer did not come back in proper order, so all of it has been kept as what is known, under the name you gave. Set the rest to rights in the editor.',
    );
    expect([...document.querySelectorAll('dd em')].map((em) => em.textContent)).toEqual(['nothing else', 'nothing found of its looks', 'nothing']);
  });

  it('closes at once while untouched, and asks once a subject is written', async () => {
    await show();
    pressKey('Escape', document.querySelector('[role="dialog"]')!);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
    await type(labelled(SUBJECT), 'the Convertible');
    await expectDiscardQuestion();
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });

  it('asks before a finished draft is thrown away', async () => {
    await show([done()]);
    await type(labelled(SUBJECT), 'the Convertible');
    button('Draft the entry').click();
    await sees('Won at cards.');
    await expectDiscardQuestion();
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
  });

  it('does not close while Brahma is at work', async () => {
    await show(null);
    await type(labelled(SUBJECT), 'the Convertible');
    button('Draft the entry').click();
    await sees('Brahma is drafting…');
    pressKey('Escape', document.querySelector('[role="dialog"]')!);
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
    button('Stop').click();
    await sees('Name the thing');
    button('Cancel').click();
    expect(fixture.componentInstance.closed).toHaveBeenCalledOnce();
  });
});
