import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AvailableTool } from '@/lib/api/contract/responses/tools';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { CHAT_ID, button, seat } from '../salon/testing';
import { choose, control, dialog, fill, labelled, openDialogs, press, words } from './testing';

const TOOLS = `GET /api/v1/tools?chatId=${CHAT_ID}&includeSchemas=true`;
const RUN = `POST /api/v1/chats/${CHAT_ID}?action=run-tool`;
const choicesFor = (rest: string) => `GET /api/v1/chats/${CHAT_ID}?action=run-tool-choices&tool=inventory_equip&characterId=${rest}`;

const tool = (id: string, name: string, more: Partial<AvailableTool> = {}) =>
  ({ id, name, description: `About ${name}.`, source: 'built-in', category: 'memory', userInvocable: true, ...more }) as AvailableTool;
const SEARCH = tool('search', 'Search', {
  parameters: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'integer', default: 5 } }, required: ['query'] },
});
const EQUIP = tool('inventory_equip', 'Equip', {
  category: 'inventory',
  parameters: { type: 'object', properties: { refs: { type: 'array', items: { type: 'string' } } }, required: ['refs'] },
});
const LIST = [SEARCH, tool('project_info', 'Project Info', { category: 'project' }), tool('hidden', 'Hidden', { userInvocable: false }), tool('generate_image', 'Paint', { category: 'media', available: false, unavailableReason: 'No image profile' }), EQUIP];

async function open(payload?: unknown, answers: Record<string, unknown> = {}, chat = {}) {
  const salon = await openDialogs({ [TOOLS]: { tools: LIST }, [RUN]: { success: true }, ...answers }, chat);
  await salon.host.dialogs.open('run-tool', payload);
  await salon.until(() => expect(document.querySelector('.qt-loading-state')).toBeNull());
  await salon.until(() => expect(dialog()).toBeTruthy());
  return salon;
}

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Run Tool', () => {
  it('lists what the operator may run, by kind, and finds one', async () => {
    const { until } = await open();
    expect(words(dialog())).toContain('Memory Search About Search.');
    expect(words(dialog())).not.toContain('Hidden');
    const paint = [...dialog().querySelectorAll('button')].find((one) => words(one).startsWith('Paint'))!;
    expect([paint.disabled, words(paint)]).toEqual([true, 'Paint No image profile']);
    fill(dialog().querySelector('[aria-label="Search tools"]'), 'project');
    await until(() => expect(words(dialog())).not.toContain('Equip'));
    expect(words(dialog())).toContain('Project Info');
    fill(dialog().querySelector('[aria-label="Search tools"]'), 'zzz');
    await until(() => expect(words(dialog())).toContain('No tools match your search.'));
  });

  it('runs the tool with what was set, reads the chat again and closes', async () => {
    const { server, until } = await open({ toolId: 'search' });
    await until(() => expect(words(dialog().querySelector('h2')!)).toBe('Run Tool: Search'));
    expect(button(dialog(), 'Run Tool').disabled).toBe(true);
    expect(words(dialog())).toContain('Arguments preview (incomplete)');
    fill(control('query'), 'the lamp');
    expect(words(dialog())).toContain('Excluded from every character\'s context — the run stays between you and Prospero');
    labelled('Private (whisper)').click();
    await until(() => expect(button(dialog(), 'Run Tool').disabled).toBe(false));
    const reads = server.asked('GET', `/api/v1/chats/${CHAT_ID}`).length;
    press('Run Tool', dialog());
    await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=run-tool`)[0].body).toEqual({
      toolName: 'search',
      arguments: { query: 'the lamp', limit: 5 },
      characterId: 'character-seat-ada',
      private: true,
    });
    expect(server.asked('GET', `/api/v1/chats/${CHAT_ID}`).length).toBeGreaterThan(reads);
  });

  it('keeps the form when the tool fails, with the server’s reason', async () => {
    const { toasts, until } = await open({ toolId: 'project_info' }, { [RUN]: { success: false, error: 'There is no project.' } });
    await until(() => expect(words(dialog())).toContain('This tool requires no parameters.'));
    press('Run Tool', dialog());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('There is no project.'));
    expect(words(dialog())).toContain('Run Tool: Project Info');
  });

  it('shows an answerer’s work while the run is out', async () => {
    let finish = (_: unknown) => {};
    const { until } = await open({ toolId: 'project_info' }, {
      [RUN]: () => new Promise((resolve) => (finish = resolve)),
      [`GET /api/v1/system/agent-runs?scope=${CHAT_ID}`]: { runs: [{ id: 'r', scope: CHAT_ID, kind: 'carina', actor: 'Inez Marrow', subject: null, startedAt: 1, toolCalls: [], reasoning: '' }] },
    });
    await until(() => expect(button(dialog(), 'Run Tool').disabled).toBe(false));
    press('Run Tool', dialog());
    await until(() => expect(dialog().querySelector('.qt-agent-run-log-header')?.textContent).toContain('Inez Marrow is looking into the matter'));
    expect(button(dialog(), 'Cancel').disabled).toBe(true);
    finish({ success: true });
    await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
  });

  it('one that ends after its dialog was closed does not close the next', async () => {
    let finish = (_: unknown) => {};
    const { host, until } = await open({ toolId: 'project_info' }, { [RUN]: () => new Promise((resolve) => (finish = resolve)) });
    await until(() => expect(button(dialog(), 'Run Tool').disabled).toBe(false));
    press('Run Tool', dialog());
    host.dialogs.close('run-tool');
    await host.dialogs.open('run-tool', { toolId: 'search' });
    await until(() => expect(document.querySelector('[data-field="query"]')).not.toBeNull());
    fill(control('query'), 'half a sente');
    finish({ success: true });
    await until(() => expect(control('query').value).toBe('half a sente'));
  });

  it('says so when the tool asked for is not here, and stays on the list', async () => {
    const { toasts } = await open({ toolId: 'nonesuch' });
    expect(toasts.error).toHaveBeenCalledWith('No tool named "nonesuch" is available in this chat');
    expect(dialog().querySelector('[aria-label="Search tools"]')).not.toBeNull();
  });

  it('says so when the list cannot be read', async () => {
    await open(undefined, { [TOOLS]: () => Promise.reject(new TypeError('offline')) });
    expect(words(dialog())).toContain('The list of tools could not be read. offline');
    expect(words(dialog())).not.toContain('No tools available.');
  });

  it('asks what a field may be for the character it runs as, and lets go of the last one’s things', async () => {
    const chat = { participants: [seat('seat-ada', 'Ada Thimble', 'user'), seat('seat-percival', 'Percival Quoin')] };
    const { until, server } = await open({ toolId: 'inventory_equip' }, {
      [choicesFor('character-seat-ada')]: { fields: { refs: { options: [{ value: 'hat', label: 'A felt hat' }], allowCustom: false } } },
      [choicesFor('character-seat-percival')]: { fields: { refs: { options: [{ value: 'cane', label: 'A cane' }], allowCustom: false } } },
    }, chat);
    await until(() => expect(words(dialog())).toContain('A felt hat'));
    labelled('A felt hat', dialog()).click();
    await until(() => expect(dialog().querySelector('details pre')?.textContent).toContain('hat'));
    choose([...dialog().querySelectorAll('select')].find((one) => words(one).includes('Percival Quoin'))!, 'character-seat-percival');
    await until(() => expect(words(dialog())).toContain('A cane'));
    expect(words(dialog())).not.toContain('A felt hat');
    expect(dialog().querySelector('details pre')?.textContent).toBe('{\n  "refs": []\n}');
    expect(server.asked('GET', `/api/v1/chats/${CHAT_ID}?action=run-tool-choices`)).toHaveLength(2);
  });

  it('asks before it throws away what was typed', async () => {
    const { until, confirm } = await open({ toolId: 'search' });
    confirm.mockResolvedValue(false);
    await until(() => expect(document.querySelector('[data-field="query"]')).not.toBeNull());
    fill(control('query'), 'the lamp');
    await until(() => expect(button(dialog(), 'Run Tool').disabled).toBe(false));
    press('Close', dialog());
    await until(() => expect(confirm).toHaveBeenCalled());
    expect(control('query').value).toBe('the lamp');
  });

  it('says why the server refused the list, and reads it again when asked', async () => {
    const { server, until } = await open(undefined, { [TOOLS]: () => jsonResponse({ error: 'Not now.' }, 500) });
    expect(words(dialog())).toContain('The list of tools could not be read. Not now.');
    expect(words(dialog())).not.toContain('No tools available.');
    server.answers[TOOLS] = { tools: LIST };
    press('Retry', dialog());
    await until(() => expect(words(dialog())).toContain('Memory Search About Search.'));
    expect(words(dialog())).not.toContain('could not be read');
  });
});
