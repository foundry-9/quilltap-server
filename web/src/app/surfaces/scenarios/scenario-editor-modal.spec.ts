import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { Scenario, ScenarioEditorInput, ScenarioWriteResult } from '@/lib/ui/scenario/scenario-file';

import { expectDiscardQuestion } from '../../testing/discard-question';
import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, routedFetch } from '../../testing/query-harness';
import { ScenarioEditorModal } from './scenario-editor-modal';
import { button, labelled, pageText, scenario, sees, type } from './testing';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenarioEditorModal],
  template: `
    @if (open(); as at) {
      <qt-scenario-editor-modal [scenario]="at.scenario" defaultScopeLabel="general" [save]="save" (closed)="open.set(null)" />
    }
  `,
})
class Host {
  readonly open = signal<{ scenario: Scenario | null } | null>(null);
  readonly save = vi.fn<(input: ScenarioEditorInput) => Promise<ScenarioWriteResult>>(async () => ({ ok: true }));
}

let fixture: ComponentFixture<Host>;
let host: Host;
const body = () => document.querySelector<HTMLElement>('[role="textbox"][aria-label="Scenario body"]')!;
const alert = () => document.querySelector('[role="alert"]')?.textContent?.trim();

beforeEach(() => {
  withServer();
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

/** The field's toolbar reads the chat settings. */
function withServer(): void {
  vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/settings/chat': {} }).fetchImpl);
  configureQueryTestBed(createTestQueryClient());
}

async function open(which: Scenario | null) {
  host.open.set({ scenario: which });
  await settle(fixture);
}

describe('ScenarioEditorModal', () => {
  it('opens on the scenario, without its filename', async () => {
    await open(scenario({ isDefault: true }));
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('Edit scenario — The Tavern');
    expect(labelled('Name').value).toBe('The Tavern');
    expect(labelled('Description (optional)').value).toBe('A cozy inn at the crossroads.');
    expect(labelled('Use this scenario as the general default for new chats').checked).toBe(true);
    expect(body().textContent).toBe('Once upon a time.');
    expect(document.getElementById('scenario-filename')).toBeNull();
    expect(pageText()).toContain(
      "Display title used in the new-chat dropdown. Stored in the file's frontmatter; if absent, the filename stands in.",
    );
    expect(pageText()).toContain("The text that's woven into the system prompt. {{char}} and {{user}} are substituted at chat time.");
  });

  it('opens afresh each time: another scenario’s body, and no leftover edit', async () => {
    await open(scenario());
    await type(fixture, labelled('Name'), 'Edited');
    button('Cancel').click();
    await settle(fixture);
    await open(scenario({ path: 'Scenarios/pier.md', name: 'The Pier', body: 'Gulls.' }));
    expect(body().textContent).toBe('Gulls.');
    button('Close').click();
    await settle(fixture);
    await open(scenario());
    expect(labelled('Name').value).toBe('The Tavern');
  });

  it.each([
    ['Escape', undefined],
    ['the X', () => button('Close').click()],
  ])('%s asks before the written words are thrown away', async (_way, close) => {
    await open(scenario());
    await type(fixture, labelled('Name'), 'Edited');
    await expectDiscardQuestion(close);
    expect(host.open()).not.toBeNull();
  });

  it('asks for a body, a name and a filename, in that order', async () => {
    await open(null);
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe('New scenario');
    expect(pageText()).toContain("Used as the file's name on disk (without `.md`). Allowed characters only; spaces are kept.");
    button('Create scenario').click();
    await settle(fixture);
    expect(alert()).toBe('Scenario body cannot be empty.');
    clearBody();

    withServer();
  ({ fixture } = mount(Host));
    host = fixture.componentInstance;
    await open(scenario({ name: ' ' }));
    button('Save changes').click();
    await settle(fixture);
    expect(alert()).toBe('Scenario must have a name.');
    expect(host.save).not.toHaveBeenCalled();
  });

  it('saves what was written, trimmed, with an emptied description as such, and closes', async () => {
    await open(scenario());
    await type(fixture, labelled('Name'), ' The Inn ');
    await type(fixture, labelled('Description (optional)'), '  ');
    labelled('Use this scenario as the general default for new chats').click();
    button('Save changes').click();
    await settle(fixture);
    expect(host.save).toHaveBeenCalledExactlyOnceWith({ name: 'The Inn', description: '', isDefault: true, body: 'Once upon a time.' });
    expect(host.open()).toBeNull();
  });

  it('shows a refusal, and stays with what was written', async () => {
    host.save.mockResolvedValue({ ok: false, error: 'That name is taken.' });
    await open(scenario());
    await type(fixture, labelled('Name'), 'The Inn');
    button('Save changes').click();
    await sees(fixture, 'That name is taken.');
    expect(labelled('Name').value).toBe('The Inn');
    expect(button('Save changes').disabled).toBe(false);
  });
});
