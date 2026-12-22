import { parseWorkspaceIntent } from '@/lib/navigation/workspace-address';

import { HOME_ADDRESS, isAppRoutePath, oldRouteWorkspaceAddress } from './old-routes';
import { OLD_ROUTE_PATHS } from './old-routes.generated';

/** What the workspace would open for an old address. */
function intentOf(href: string) {
  const address = oldRouteWorkspaceAddress(href);
  expect(address.startsWith('/workspace?open=')).toBe(true);
  return parseWorkspaceIntent(new URLSearchParams(address.split('?')[1]));
}

describe('old addresses', () => {
  it.each([
    ['/about', 'about', undefined],
    ['/aurora', 'aurora', undefined],
    ['/aurora/new', 'character-new', undefined],
    ['/aurora/groups/group-7', 'aurora', { groupId: 'group-7' }],
    ['/salon', 'salon-list', undefined],
    ['/salon/chat-9', 'salon', { chatId: 'chat-9' }],
    ['/salon/chat-9/terminal/term-2', 'terminal', { chatId: 'chat-9', sessionId: 'term-2' }],
    ['/prospero/project-3', 'prospero', { projectId: 'project-3' }],
    ['/scriptorium/store-4', 'scriptorium', { storeId: 'store-4' }],
    ['/files', 'files', undefined],
    ['/photos', 'photos', undefined],
    ['/scenarios', 'scenarios', undefined],
    ['/search-replace', 'search-replace', undefined],
    ['/generate-image', 'generate-image', undefined],
    ['/profile', 'profile', undefined],
    ['/calliope/specimens', 'theme-specimens', undefined],
    ['/settings/wizard', 'settings-wizard', undefined],
    ['/foundry/forge/wizard', 'settings-wizard', undefined],
  ])('%s opens the %s tab', (href, kind, payload) => {
    const intent = intentOf(href);
    expect(intent?.kind).toBe(kind);
    if (payload) expect(intent?.payload).toMatchObject(payload);
  });

  it('carries a page\'s own query into the tab', () => {
    expect(intentOf('/settings?tab=chat&section=tasks-queue&kind=memory')?.payload).toMatchObject({
      tab: 'chat',
      section: 'tasks-queue',
      kind: 'memory',
    });
    expect(intentOf('/calliope?draft=draft-1')?.payload).toMatchObject({ draftId: 'draft-1' });
    expect(intentOf('/custom-tools?mount=m-1&path=a%2Fb.md&new=1')?.payload).toMatchObject({
      mountPointId: 'm-1',
      path: 'a/b.md',
      create: true,
    });
  });

  it('lands the character page\'s retired spellings and old tab names on the one page', () => {
    expect(intentOf('/aurora/char-1')?.payload).toMatchObject({ characterId: 'char-1' });
    expect(intentOf('/aurora/char-1/edit')?.kind).toBe('character');
    expect(intentOf('/aurora/char-1/view?section=prompts')?.payload).toMatchObject({
      characterId: 'char-1',
      section: 'prompts',
    });
  });

  it('keeps what a link asks for once: a message to reveal, the New Chat dialog', () => {
    expect(intentOf('/salon/chat-9?msg=message-5')?.extras.msg).toBe('message-5');
    expect(intentOf('/aurora/char-1?action=chat')?.extras.action).toBe('chat');
    expect(oldRouteWorkspaceAddress('/salon/new?characterId=char-1&autonomous=1')).toBe(
      '/workspace?open=new-chat&characterId=char-1&autonomous=1',
    );
    expect(intentOf('/salon/new?projectId=project-3')).toMatchObject({
      kind: 'new-chat',
      payload: { projectId: 'project-3', autonomous: false },
    });
  });

  it('sends the Foundry\'s old addresses to the Settings page', () => {
    expect(intentOf('/foundry')?.kind).toBe('settings');
    expect(intentOf('/foundry/lantern')).toMatchObject({ kind: 'settings', payload: { persona: 'lantern' } });
    expect(intentOf('/foundry/commonplace-book')).toMatchObject({
      kind: 'settings',
      payload: { persona: 'commonplace-book' },
    });
    expect(oldRouteWorkspaceAddress('/foundry/no-such-room')).toBe(HOME_ADDRESS);
  });

  it('falls to Home for what names nothing', () => {
    expect(oldRouteWorkspaceAddress('/')).toBe(HOME_ADDRESS);
    expect(oldRouteWorkspaceAddress('/no-such-page')).toBe(HOME_ADDRESS);
  });

  it('resolves every kept address in the generated table to a tab or the New Chat dialog', () => {
    for (const pattern of OLD_ROUTE_PATHS) {
      const href = `/${pattern.replace(/:[^/]+/g, 'some-id')}`;
      expect(intentOf(href), href).not.toBeNull();
    }
  });

  it('drops the legacy aliases (decision D17): they are not in the table', () => {
    for (const alias of ['characters', 'characters/:id', 'personas', 'chats', 'chats/:id', 'projects', 'dashboard', 'tools']) {
      expect(OLD_ROUTE_PATHS).not.toContain(alias);
    }
    expect(isAppRoutePath('/chats')).toBe(false);
    expect(isAppRoutePath('/dashboard')).toBe(false);
  });

  it('knows which paths the app answers', () => {
    expect(isAppRoutePath('/workspace')).toBe(true);
    expect(isAppRoutePath('/')).toBe(true);
    expect(isAppRoutePath('/foundry/lantern')).toBe(true);
    expect(isAppRoutePath('/salon/chat-9/terminal/term-2')).toBe(true);
    expect(isAppRoutePath('/api/v1/files/abc')).toBe(false);
    expect(isAppRoutePath('/salon/chat-9/extra/more/segments')).toBe(false);
  });
});
