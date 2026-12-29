import '../../../editor/spec-harness';
import { clearBody, pressKey, pressMouse } from '../../../testing/dom';
import { jsonResponse, type RecordedRequest, type RouteAnswer } from '../../../testing/query-harness';
import { button, type } from '../../settings/spec-harness';
import { choose, control, mountChatCard, sent } from '../card-spec-harness';
import { PromptsCard } from '../prompts/prompts-card';
import { RoleplayTemplatesCard } from './roleplay-templates-card';

const TEMPLATES = '/api/v1/roleplay-templates';
const PROMPTS = '/api/v1/prompt-templates';
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')!;
const words = () => dialog().querySelector<HTMLElement>('[contenteditable]')!.textContent;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the Roleplay Templates card', () => {
  const NOVEL = { id: 'novel', name: 'Novel', description: 'As printed.', systemPrompt: 'Write plainly.', isBuiltIn: true, delimiters: [], narrationDelimiters: '*' };
  const MINE = { ...NOVEL, id: 'mine', name: 'Radio play', isBuiltIn: false, delimiters: [{ kind: 'wrap', name: 'Sound', buttonName: 'Snd', delimiters: '~', style: 'qt-chat-narration' }] };
  const card = async (routes: Record<string, RouteAnswer> = {}) => {
    const bed = await mountChatCard(RoleplayTemplatesCard, {}, { routes: { [`GET ${TEMPLATES}`]: [NOVEL, MINE], ...routes } });
    await bed.until(() => expect(bed.element.textContent).toContain('Radio play'));
    return bed;
  };

  it('chooses the template new chats start with', async () => {
    const { saves, until } = await card();
    choose(control<HTMLSelectElement>('Template for New Chats'), 'mine');
    await until(() => expect(saves()).toEqual([{ defaultRoleplayTemplateId: 'mine' }]));
  });

  it('names no default template when the chat settings cannot be read (S1.P15)', async () => {
    const { element, until } = await card({ 'GET /api/v1/settings/chat': () => jsonResponse({ error: 'The drawer is stuck.' }, 503) });
    await until(() => expect(element.textContent).toContain('Failed to load settings'));
    expect(element.querySelector('select')).toBeNull();
  });

  it('drafts formatting instructions into the prompt, and keeps them through the next edit', async () => {
    const { until } = await card();
    button('Edit').click();
    await until(() => expect(words()).toContain('Write plainly.'));
    button('Draft formatting instructions', dialog()).click();
    await until(() => expect(words()).toContain('Sound'));
    type(control('Description', dialog()), 'For the wireless.');
    await until(() => expect(control('Description', dialog()).value).toBe('For the wireless.'));
    expect(words()).toContain('Write plainly.');
    expect(words()).toContain('Sound');
  });

  it('says why a save was refused inside the dialog, with the form as it was (#252)', async () => {
    const { requests, until } = await card({ [`PUT ${TEMPLATES}/mine`]: () => jsonResponse({ error: 'That name is already on the books.' }, 400) });
    button('Edit').click();
    await until(() => expect(control('Name', dialog()).value).toBe('Radio play'));
    type(control('Name', dialog()), 'Novel');
    await until(() => expect(control('Name', dialog()).value).toBe('Novel'));
    button('Save Changes', dialog()).click();
    await until(() => expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('That name is already on the books.'));
    expect(sent(requests, 'PUT', TEMPLATES)).toMatchObject([{ name: 'Novel', delimiters: [{ name: 'Sound' }] }]);
    expect(control('Name', dialog()).value).toBe('Novel');
  });

  it('gives each kind of delimiter its own fields, and drops one', async () => {
    const { until } = await card();
    button('Create Template').click();
    await until(() => expect(dialog()).not.toBeNull());
    button('+ Add Delimiter', dialog()).click();
    await until(() => expect(dialog().querySelector('input[aria-label="Delimiter"]')).not.toBeNull());
    choose(control<HTMLSelectElement>('Kind', dialog()), 'tagPrefix');
    await until(() => expect(dialog().querySelector('input[aria-label="Delimiter"]')).toBeNull());
    button('Remove', dialog()).click();
    await until(() => expect(dialog().textContent).toContain('No delimiters defined.'));
  });

  it('closes an untouched form at once, and asks before throwing a changed one away (#970)', async () => {
    const { until } = await card();
    for (const opener of ['Create Template', 'Edit', 'Copy as New']) {
      button(opener).click();
      await until(() => expect(dialog()).not.toBeNull());
      // The prompt's editor has loaded what it was given, which is not an edit.
      if (opener !== 'Create Template') await until(() => expect(words()).toContain('Write plainly.'));
      pressKey('Escape', dialog());
      await until(() => expect(dialog(), opener).toBeNull());
    }

    button('Edit').click();
    await until(() => expect(control('Name', dialog()).value).toBe('Radio play'));
    type(control('Name', dialog()), 'Half written');
    pressMouse(dialog().parentElement!);
    await until(() => expect(control('Name', dialog()).value).toBe('Half written'));
    pressKey('Escape', dialog());
    await until(() => button('Keep editing').click());
    await until(() => expect(document.querySelectorAll('[data-qt-modal]')).toHaveLength(1));
    expect(control('Name', dialog()).value).toBe('Half written');
    pressKey('Escape', dialog());
    await until(() => button('Discard changes').click());
    await until(() => expect(dialog()).toBeNull());
  });

  it('copies a built-in template as a new one', async () => {
    const { until, requests } = await card({ [`POST ${TEMPLATES}`]: ({ body }: RecordedRequest) => ({ ...(body as object), id: 'copy' }) });
    button('Copy as New').click();
    await until(() => expect(dialog().textContent).toContain('Create Template'));
    expect(control('Name', dialog()).value).toContain('Novel');
    button('Create Template', dialog()).click();
    await until(() => expect(sent(requests, 'POST', TEMPLATES)).toHaveLength(1));
    await until(() => expect(dialog()).toBeNull());
  });
});

describe('the Prompts card', () => {
  const SAMPLE = { id: 'sample', name: 'Sample', content: '# Heading', isBuiltIn: true, category: 'Voice' };
  const MINE = { id: 'mine', name: 'Lighthouse keeper', content: 'Keep the lamp lit.', isBuiltIn: false };
  const card = async (routes: Record<string, RouteAnswer> = {}) => {
    const bed = await mountChatCard(PromptsCard, {}, { routes: { [`GET ${PROMPTS}`]: { templates: [SAMPLE, MINE] }, ...routes } });
    await bed.until(() => expect(bed.element.textContent).toContain('Lighthouse keeper'));
    return bed;
  };
  const overlay = () => dialog().parentElement!;

  it('closes on the backdrop untouched, and keeps a draft', async () => {
    const { until } = await card();
    button('Create Prompt').click();
    await until(() => expect(dialog()).not.toBeNull());
    pressMouse(overlay());
    await until(() => expect(dialog()).toBeNull());

    button('Create Prompt').click();
    await until(() => expect(dialog()).not.toBeNull());
    type(control('Name', dialog()), 'Half written');
    await until(() => expect(control('Name', dialog()).value).toBe('Half written'));
    pressMouse(overlay());
    await until(() => expect(control('Name', dialog()).value).toBe('Half written'));
  });

  it('says why a save was refused in the dialog\'s footer, where a long prompt cannot scroll it away, with no Retry (#252, #1049)', async () => {
    const { until } = await card({ [`PUT ${PROMPTS}/mine`]: () => jsonResponse({ error: 'The ink has run.' }, 400) });
    button('Edit').click();
    await until(() => expect(control('Name', dialog()).value).toBe('Lighthouse keeper'));
    type(control('Name', dialog()), 'Harbour master');
    await until(() => expect(button('Save Changes', dialog()).disabled).toBe(false));
    button('Save Changes', dialog()).click();
    await until(() => expect(dialog().textContent).toContain('The ink has run.'));
    const alert = dialog().querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('The ink has run.');
    const footer = dialog().querySelector('.qt-dialog-footer')!;
    expect(footer.contains(button('Save Changes', dialog()))).toBe(true);
    expect(footer.contains(control('Name', dialog()))).toBe(false);
    expect(footer.contains(alert)).toBe(true);
    expect(() => button('Retry', dialog())).toThrow();
  });

  it('previews a prompt as Markdown', async () => {
    const { until } = await card();
    button('Preview').click();
    await until(() => expect(dialog().querySelector('h1')?.textContent).toBe('Heading'));
  });

  it('asks before it deletes', async () => {
    const { requests, until } = await card({ [`DELETE ${PROMPTS}/mine`]: {} });
    button('Delete').click();
    await until(() => expect(document.body.textContent).toContain('Delete this template?'));
    button('Delete template').click();
    await until(() => expect(requests.some((one) => one.method === 'DELETE' && one.url === `${PROMPTS}/mine`)).toBe(true));
  });
});
