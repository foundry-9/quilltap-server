import type { QueryClient } from '@tanstack/angular-query';
import { By } from '@angular/platform-browser';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { queryKeys } from '@/lib/query/keys';
import type { DataDirInfo, UserProfile } from '@/lib/ui/profile';

import { clearBody, mount, settle } from '../../testing/dom';
import { imageGenerationDoor } from '../../testing/doors';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { AvatarPicker } from '../library/avatar-picker';
import { ProfileView } from './profile-view';

const PROFILE: UserProfile = {
  id: 'user-1',
  username: 'operator',
  email: null,
  name: 'Ottoline Marsh',
  image: null,
  createdAt: '2026-01-02T03:04:00.000Z',
  updatedAt: '2026-02-03T04:05:00.000Z',
};
const DIR: DataDirInfo = {
  path: '/srv/quilltap',
  source: 'environment',
  sourceDescription: 'QUILLTAP_DATA_DIR',
  platform: 'darwin',
  isDocker: false,
  canOpen: true,
};

let queryClient: QueryClient;
let toasts: Record<'success' | 'error' | 'warning' | 'dismiss', ReturnType<typeof vi.fn>>;

beforeEach(() => {
  queryClient = createTestQueryClient();
  toasts = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  clearBody();
  queryClient.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(routes: Record<string, RouteAnswer> = {}) {
  const { fetchImpl, requests } = routedFetch({
    'GET /api/v1/user/profile': { profile: PROFILE },
    'GET /api/v1/system/data-dir': DIR,
    ...routes,
  });
  vi.stubGlobal('fetch', fetchImpl);
  configureQueryTestBed(queryClient);
  const { fixture, element } = mount(ProfileView, [{ provide: ToastService, useValue: toasts }, imageGenerationDoor()]);
  const loading = element.textContent;
  const until = (check: () => void) =>
    vi.waitFor(() => {
      fixture.detectChanges();
      check();
    });
  await until(() => expect(element.textContent).not.toMatch(/Loading/));
  const field = (id: string) => element.querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (id: string, text: string) => {
    field(id).value = text;
    field(id).dispatchEvent(new Event('input'));
    fixture.detectChanges();
  };
  const button = (name: string) =>
    [...element.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent)?.trim() === name)!;
  return { fixture, element, requests, loading, until, field, type, button };
}

describe('the Profile tab', () => {
  it('says it is loading, then shows the form, the account and the data directory', async () => {
    const { element, loading, field } = await open();
    expect(loading).toContain('Loading profile...');
    expect(element.querySelector('h1')!.textContent).toContain('Profile');
    expect([...element.querySelectorAll('h2')].map((h2) => h2.textContent)).toEqual([
      'Profile Settings',
      'Account Information',
      'Data Directory',
    ]);
    expect(field('profile-name').value).toBe('Ottoline Marsh');
    expect(field('profile-email').value).toBe('');
    expect(element.textContent).toContain('No email set');
    expect([...element.querySelectorAll('dt')].map((dt) => dt.textContent)).toEqual(['User ID', 'Username', 'Account Created', 'Last Updated']);
    expect(element.querySelector('dd')!.textContent).toBe('user-1');
    expect(element.textContent).toContain('January');
    expect(element.textContent).toContain('/srv/quilltap');
    expect(element.textContent).toContain('macOS');
  });

  it('keeps the form and what is typed in it when the profile cannot be refreshed', async () => {
    let down = false;
    const { field, type, until } = await open({ 'GET /api/v1/user/profile': () => (down ? jsonResponse({}, 503) : { profile: PROFILE }) });
    type('profile-name', 'Typed, unsaved');
    down = true;
    await queryClient.invalidateQueries({ queryKey: queryKeys.userProfile.detail });
    await until(() => expect(toasts.warning).toHaveBeenCalled());
    expect(field('profile-name').value).toBe('Typed, unsaved');
  });

  it('shows why the profile could not be read, and the way home', async () => {
    const { element } = await open({ 'GET /api/v1/user/profile': jsonResponse({ error: 'User not found' }, 500) });
    expect(element.querySelector('.qt-alert-error')!.textContent).toBe('User not found');
    expect(element.querySelector('a')!.textContent).toBe('Return to Home');
    expect(element.querySelector('h1')).toBeNull();
  });

  it('saves trimmed values, null for an empty one, and shows the saved profile at once (#299)', async () => {
    const saved = { ...PROFILE, name: 'Reginald Finch' };
    const { element, requests, until, type, button } = await open({ 'PUT /api/v1/user/profile': { profile: saved } });
    expect(button('Save Changes').disabled).toBe(true);
    type('profile-name', ' Reginald Finch ');
    type('profile-email', '  ');
    expect(button('Save Changes').disabled).toBe(false);

    // The refetch never answers: what is shown is what the save returned.
    const answer = globalThis.fetch;
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => (init?.method ? answer(url, init) : new Promise(() => {})));
    button('Save Changes').click();
    await until(() => expect(element.querySelector('p.font-medium')!.textContent).toBe('Reginald Finch'));
    expect(requests.find((request) => request.method === 'PUT')!.body).toEqual({ name: 'Reginald Finch', email: null });
    expect(toasts.success).toHaveBeenCalledWith('Profile updated successfully');
  });

  it('keeps what was typed when a save is refused, and says why', async () => {
    const { until, type, field, button } = await open({
      'PUT /api/v1/user/profile': jsonResponse({ error: 'Validation error', message: 'That is no address.' }, 400),
    });
    type('profile-email', 'nowhere');
    button('Save Changes').click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('That is no address.'));
    await until(() => expect(button('Save Changes').disabled).toBe(false));
    expect(field('profile-email').value).toBe('nowhere');
  });

  it('sets and clears the picture chosen in the avatar picker, and asks for the picture afresh each time', async () => {
    let image: string | null = '/api/v1/files/link-1';
    const { fixture, element, requests, until, button } = await open({
      'GET /api/v1/user/profile': () => ({ profile: { ...PROFILE, image } }),
      'PATCH /api/v1/user/profile?action=set-avatar': () => ({ profile: { ...PROFILE, image } }),
    });
    const src = () => element.querySelector('img')?.getAttribute('src');
    expect(src()).toBe('/api/v1/files/link-1?v=0');
    const picker = fixture.debugElement.query(By.directive(AvatarPicker)).componentInstance as AvatarPicker;
    expect(picker.open()).toBe(false);
    expect(picker.canClear()).toBe(true);
    button('Change avatar').click();
    await until(() => expect(picker.open()).toBe(true));

    picker.picked.emit('link-1');
    await until(() => expect(src()).toBe('/api/v1/files/link-1?v=1'));
    expect(toasts.success).toHaveBeenCalledWith('Avatar updated successfully');
    await until(() => expect(picker.open()).toBe(false));

    image = null;
    picker.picked.emit('');
    await until(() => expect(src()).toBeUndefined());
    expect(picker.canClear()).toBe(false);
    expect(requests.filter((request) => request.method === 'PATCH').map((request) => request.body)).toEqual([
      { imageId: 'link-1' },
      { imageId: null },
    ]);
  });

  it('copies the user id and the path', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { fixture, button, until } = await open();
    button('Copy User ID').click();
    button('Copy path').click();
    await settle(fixture);
    expect(writeText.mock.calls).toEqual([['user-1'], ['/srv/quilltap']]);
    await until(() => expect(button('Copy path').classList).toContain('qt-copy-button-success'));
    expect(button('Copy path').querySelector('[data-icon="check"]')).not.toBeNull();
  });

  it('opens the data directory, and says why it could not', async () => {
    const { element, requests, button, until } = await open({
      'POST /api/v1/system/data-dir?action=open': jsonResponse({ error: 'No file browser here.' }, 500),
    });
    button('Open in File Browser').click();
    await until(() => expect(element.textContent).toContain('No file browser here.'));
    expect(requests.at(-1)).toMatchObject({ method: 'POST', url: '/api/v1/system/data-dir?action=open' });
    await until(() => expect(button('Open in File Browser').disabled).toBe(false));
  });

  it('explains the mount under Docker in place of the button', async () => {
    const { element, button } = await open({
      'GET /api/v1/system/data-dir': { ...DIR, platform: 'docker', isDocker: true, canOpen: false },
    });
    expect(button('Open in File Browser')).toBeUndefined();
    expect(element.textContent!.replace(/\s+/g, ' ')).toContain(
      'The data directory is mounted from your host system. Access it through your host\'s file browser at the path you mounted with docker run -v /path:/app/quilltap.',
    );
  });

  it('says when the data directory cannot be read', async () => {
    const { element } = await open({ 'GET /api/v1/system/data-dir': jsonResponse({}, 500) });
    expect(element.textContent).toContain('Unable to load data directory information');
  });
});
