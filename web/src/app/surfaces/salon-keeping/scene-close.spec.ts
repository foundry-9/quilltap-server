import { ChangeDetectionStrategy, Component } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { SceneCloseView } from '@/lib/ui/salon/scene-closes';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { fakeSession } from '../../testing/workspace';
import { SalonDialogsOutlet } from '../salon/salon-dialogs';
import { SALON_PIECE_PROVIDERS } from '../salon/salon-pieces';
import { SALON_PROVIDERS } from '../salon/salon-session';
import { CHAT_ID, SalonServer, button, connectSession, message, openSalon, type SalonRequest } from '../salon/testing';
import { LineActions } from './line-actions';
import { SceneCloses } from './scene-closes';
import { SceneDividers } from './scene-dividers';
import { dialog, field, openKeptSalon, type, words } from './testing';

const CLOSES = `GET /api/v1/chats/${CHAT_ID}?action=scene-closes`;
const DRAFT = `POST /api/v1/chats/${CHAT_ID}?action=scene-close-draft`;
const STANDING = `POST /api/v1/chats/${CHAT_ID}?action=scene-close-standing`;
const CLOSE = `POST /api/v1/chats/${CHAT_ID}?action=scene-close`;
const DISMISS = `POST /api/v1/chats/${CHAT_ID}?action=scene-close-dismiss-before`;

const lines = () => [
  message('m-1', 'USER', 'The fair is open.'),
  message('m-2', 'ASSISTANT', 'Then let us go.'),
  message('m-3', 'USER', 'The mill is on fire!'),
];

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('closes in the transcript', () => {
  @Component({
    selector: 'qt-divided-salon',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [LineActions, SalonDialogsOutlet, SceneDividers],
    providers: [...SALON_PROVIDERS, ...SALON_PIECE_PROVIDERS],
    template: `
      @for (line of session.renderMessages(); track line.id) {
        <div [id]="line.id"><qt-line-actions [message]="line" /><qt-scene-dividers [message]="line" place="after" /></div>
      }
      <qt-salon-dialogs />
    `,
  })
  class DividedSalon {
    readonly session = connectSession();
  }

  const all = lines();
  const closed = (more: Partial<SceneCloseView> = {}): SceneCloseView =>
    ({
      id: 'close-1',
      kind: 'filed',
      title: 'The fair',
      throughMessageId: 'm-2',
      throughAt: all[1].createdAt,
      removable: true,
      record: [{ lead: 'The fair opened', text: 'Everyone went.', timePhrase: 'at noon', witnessCharacterIds: ['character-seat-percival', 'gone'], scopes: [{ kind: 'group', id: 'g' }], worldChange: 'The fair is open.' }],
      filings: [{ historyId: 'h', path: 'Knowledge/History/one.md', kind: 'entry', itemCount: 1 }],
      ...more,
    }) as unknown as SceneCloseView;

  async function open(closes: SceneCloseView[], answers: Record<string, unknown> = {}, chat: object = {}) {
    const server = new SalonServer(all, chat, { [CLOSES]: () => ({ closes }), ...answers });
    return { ...(await openSalon(DividedSalon, [fakeSession().provider])), server };
  }
  const has = (element: HTMLElement, id: string, name: string) => !!element.querySelector(`#${id} [aria-label="${name}"]`);

  it('stand after the line each was closed through, and only what follows can be closed', async () => {
    const { element, until } = await open([closed()]);
    await until(() => expect(words(element.querySelector('#m-2'))).toBe('Scene closed: The fair'));
    expect(element.querySelector('#m-2 [role="separator"]')?.getAttribute('aria-label')).toBe('Scene closed: The fair');
    expect(['m-1', 'm-2', 'm-3'].map((id) => has(element, id, 'Close the scene through here'))).toEqual([false, false, true]);
  });

  it('stand after the last line shown before them when their own line is gone', async () => {
    const { element, until } = await open([closed({ throughMessageId: 'deleted', kind: 'dismissed', title: '' } as object)]);
    await until(() => expect(words(element.querySelector('#m-2'))).toBe('Dismissed'));
  });

  it('are not offered in a chat that keeps no history', async () => {
    const { element, server, until } = await open([closed()], {}, { chatType: 'help' });
    await until(() => expect(element.querySelector('#m-3')).not.toBeNull());
    expect(has(element, 'm-3', 'Close the scene through here')).toBe(false);
    expect(server.asked('GET', `/api/v1/chats/${CHAT_ID}?action=scene-closes`)).toEqual([]);
  });

  it('show their record, and the latest can be struck out', async () => {
    let closes = [closed()];
    const { element, server, until, toasts, confirm } = await open([], {
      [CLOSES]: () => ({ closes }),
      [`DELETE /api/v1/chats/${CHAT_ID}?action=scene-close&sceneCloseId=close-1`]: () => {
        closes = [];
        return { removed: 'close-1' };
      },
    });
    await until(() => button(element, 'Scene closed: The fair'));
    button(element, 'Scene closed: The fair').click();
    await until(() => expect(words(dialog())).toContain('The fair opened (at noon)'));
    expect(words(dialog())).toContain('Witnesses: Percival Quoin, someone · also filed to 1 history');
    expect(words(dialog())).toContain('World change: The fair is open.');
    expect(words(dialog())).toContain('Knowledge/History/one.md (1 item)');
    button(dialog()!, 'Remove').click();
    await until(() => expect(element.querySelector('[role="separator"]')).toBeNull());
    expect(confirm.mock.calls[0][0]).toMatchObject({ confirmLabel: 'Remove close', tone: 'danger' });
    expect(confirm.mock.calls[0][0].body).toContain('are retired');
    expect(toasts.success).toHaveBeenCalledWith('The close is struck from the ledger.');
    expect(server.asked('DELETE', '/api/v1/chats')).toHaveLength(1);
  });

  it('are made of everything before a line, once the operator is sure', async () => {
    const { element, server, until, toasts, confirm } = await open([], { [DISMISS]: { close: {} } });
    await until(() => expect(has(element, 'm-3', 'Dismiss everything before here')).toBe(true));
    confirm.mockResolvedValueOnce(false);
    field(element.querySelector('#m-3')!, 'Dismiss everything before here').click();
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=scene-close`)).toEqual([]);
    field(element.querySelector('#m-3')!, 'Dismiss everything before here').click();
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Everything before that message is dismissed.'));
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=scene-close`)[0].body).toEqual({ beforeMessageId: 'm-3' });
  });

  it('are not made of a line the server does not have yet', async () => {
    const { element, session, until } = await open([]);
    await until(() => expect(has(element, 'm-3', 'Close the scene through here')).toBe(true));
    session.data.setMessages((rows) => [...rows, message('temp-1', 'USER', 'On its way.')]);
    await until(() => expect(field(element.querySelector('#temp-1')!, 'Close the scene through here').disabled).toBe(true));
  });

  it('are begun from a line, and from the drawer through the newest one', async () => {
    const { element, fixture, session, until, toasts } = await open([], { [DRAFT]: () => new Promise(() => {}) });
    await until(() => expect(has(element, 'm-2', 'Close the scene through here')).toBe(true));
    field(element.querySelector('#m-2')!, 'Close the scene through here').click();
    await until(() => expect(words(dialog())).toContain('The record-keeper is reading…'));
    const closes = fixture.debugElement.injector.get(SceneCloses);
    const through = vi.spyOn(closes, 'closeThrough').mockImplementation(() => {});
    closes.closeThroughLast();
    expect(through).toHaveBeenCalledWith('m-3');
    session.data.setMessages(() => []);
    closes.closeThroughLast();
    expect(toasts.error).toHaveBeenCalledWith('There is nothing in this chat to close yet.');
  });
});

describe('closing a scene', () => {
  const slice = (n: number, next: string | null, slicesRemaining: number, more: object = {}) => ({
    title: n === 1 ? 'The fair' : '',
    items: [
      { lead: `Item ${n}`, text: `Text ${n}`, timePhrase: null, firstMessageId: 'm-1', lastMessageId: 'm-1', witnessCharacterIds: ['c-1'], suggestedScopes: ['group:g'], worldChange: null, worldChangeOn: false, fromEstablishedFact: false, ...more },
    ],
    nextAfterMessageId: next,
    slicesRemaining,
    stretchWitnessIds: ['c-1', 'c-2'],
    characters: [{ id: 'c-1', name: 'Percival Quoin' }, { id: 'c-2', name: 'Ada Thimble' }],
    scopes: [
      { key: 'group:g', label: 'Group: The Crew', scope: { kind: 'group', id: 'g' }, hasHistory: false, refusal: null },
      { key: 'project:p', label: 'Project: Harbour', scope: { kind: 'project', id: 'p' }, hasHistory: true, refusal: 'Its store is read-only.' },
    ],
    sweptLeads: n === 1 ? ['The gates opened'] : [],
  });
  const filed = { memoryNote: 'Two witnesses remember it.', entries: [], standingConflicts: [] };

  async function open(answers: Record<string, unknown>) {
    const server = new SalonServer(lines(), {}, answers);
    const salon = await openKeptSalon();
    void salon.host.dialogs.open('scene-close', { throughMessageId: 'm-3' });
    await salon.until(() => expect(dialog()).not.toBeNull());
    const sent = (key: string) => server.requests.filter((r) => `${r.method} ${r.path}` === key).map((r) => r.body as Record<string, unknown>);
    return { ...salon, server, sent };
  }
  const press = (name: string) => button(dialog()!, name).click();
  const ready = (name = 'Next: confirm') => () => expect(button(dialog()!, name).disabled).toBe(false);

  it('drafts part by part, and files what the operator made of it at witnesses only', async () => {
    const { sent, until, toasts } = await open({
      [DRAFT]: ({ body }: SalonRequest) => ((body as { afterMessageId: string | null }).afterMessageId ? slice(2, null, 0) : slice(1, 'm-1', 1)),
      [CLOSE]: filed,
    });
    await until(() => expect(field(dialog()!, 'Lead', 1).value).toBe('Item 2'));
    expect(sent(DRAFT)).toEqual([
      { throughMessageId: 'm-3', afterMessageId: null },
      { throughMessageId: 'm-3', afterMessageId: 'm-1' },
    ]);
    expect(dialog()!.querySelector<HTMLInputElement>('#scene-close-title')!.value).toBe('The fair');
    expect(button(dialog()!, 'Project: Harbour').disabled).toBe(true);
    type(field(dialog()!, 'Item text'), 'The whole town went.');
    button(field(dialog()!, 'Witnesses').closest('li')!, 'Ada Thimble').click();
    await until(ready());
    press('Next: confirm');
    await until(() => expect(words(dialog())).toContain('2 items go to the memories of their witnesses.'));
    press('Close the scene');
    await until(() => expect(dialog()).toBeNull());
    const [body] = sent(CLOSE) as unknown as [{ items: Array<Record<string, unknown>> }];
    expect(body).toMatchObject({ throughMessageId: 'm-3', title: 'The fair', standing: [] });
    expect(body.items.map(({ lead, text, witnessCharacterIds, scopes }) => ({ lead, text, witnessCharacterIds, scopes }))).toEqual([
      { lead: 'Item 1', text: 'The whole town went.', witnessCharacterIds: ['c-1', 'c-2'], scopes: [] },
      { lead: 'Item 2', text: 'Text 2', witnessCharacterIds: ['c-1'], scopes: [] },
    ]);
    expect(toasts.success).toHaveBeenCalledWith('The scene is closed and the ledger squared.');
    expect(toasts.info).toHaveBeenCalledWith('Two witnesses remember it.');
  });

  it('stops where it is told, and closes only that far', async () => {
    let answer: (slice: object) => void = () => {};
    const { sent, until, toasts } = await open({ [DRAFT]: () => new Promise((resolve) => (answer = resolve)), [CLOSE]: filed });
    await until(() => button(dialog()!, 'Stop'));
    press('Stop');
    answer(slice(1, 'm-1', 2));
    await until(ready());
    expect(toasts.info).toHaveBeenCalledWith('Drafting stopped. The close will run through the last part drafted.');
    press('Next: confirm');
    await until(() => expect(words(dialog())).toContain('the close runs only through the last part drafted'));
    press('Close the scene');
    await until(() => expect(sent(CLOSE)[0]).toMatchObject({ throughMessageId: 'm-1' }));
    expect(sent(DRAFT)).toHaveLength(1);
  });

  it('takes a failed draft up again where it left off, with what was drafted kept', async () => {
    let refuse = true;
    const { sent, until } = await open({
      [DRAFT]: ({ body }: SalonRequest) => {
        if (!(body as { afterMessageId: string | null }).afterMessageId) return slice(1, 'm-1', 1);
        return refuse ? jsonResponse({ error: 'The record-keeper has mislaid his spectacles.' }, 502) : slice(2, null, 0);
      },
    });
    await until(() => expect(words(dialog())).toContain('The record-keeper has mislaid his spectacles.'));
    refuse = false;
    press('Try again');
    await until(() => expect(field(dialog()!, 'Lead', 1).value).toBe('Item 2'));
    expect(field(dialog()!, 'Lead').value).toBe('Item 1');
    expect(sent(DRAFT).map((body) => body['afterMessageId'])).toEqual([null, 'm-1', 'm-1']);
  });

  it('asks for no more once it is shut', async () => {
    let answer: (slice: object) => void = () => {};
    const { sent, host, until } = await open({ [DRAFT]: () => new Promise((resolve) => (answer = resolve)) });
    await until(() => expect(sent(DRAFT)).toHaveLength(1));
    host.dialogs.close('scene-close');
    await until(() => expect(dialog()).toBeNull());
    answer(slice(1, 'm-1', 1));
    await until(() => {});
    expect(sent(DRAFT)).toHaveLength(1);
  });

  it('is not closed by the second half of a double click on Next, where the closing button comes to stand', async () => {
    const { sent, until } = await open({ [DRAFT]: slice(1, null, 0), [CLOSE]: filed });
    await until(ready());
    press('Next: confirm');
    await until(() => button(dialog()!, 'Close the scene'));
    button(dialog()!, 'Close the scene').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 2 }));
    await until(() => expect(sent(CLOSE)).toEqual([]));
    press('Close the scene');
    await until(() => expect(sent(CLOSE)).toHaveLength(1));
  });

  it('asks before it leaves out an item half written', async () => {
    const { until, confirm } = await open({ [DRAFT]: slice(1, null, 0) });
    await until(ready());
    press('Add an item');
    await until(() => field(dialog()!, 'Item text', 1));
    type(field(dialog()!, 'Item text', 1), 'The miller wept.');
    confirm.mockResolvedValueOnce(false);
    press('Next: confirm');
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(field(dialog()!, 'Item text', 1).value).toBe('The miller wept.');
    press('Next: confirm');
    await until(() => expect(words(dialog())).toContain('1 item goes to the memories of its witnesses.'));
  });

  describe('with a change to the world', () => {
    const proposal = { scope: { kind: 'group', id: 'g' }, label: 'Group: The Crew', current: 'The mill stands.', proposed: 'The mill burned.', baseMtime: 7 };
    const changed = slice(1, null, 0, { worldChange: 'The mill burned.', worldChangeOn: true });

    async function toStanding() {
      const salon = await open({ [DRAFT]: changed, [STANDING]: { proposals: [proposal], unread: [] }, [CLOSE]: { ...filed, standingConflicts: ['g'] } });
      await salon.until(ready());
      press('Group: The Crew (suggested)');
      await salon.until(ready('Next: standing facts'));
      press('Next: standing facts');
      await salon.until(() => expect(field(dialog()!, 'Standing facts for Group: The Crew').value).toBe('The mill burned.'));
      return salon;
    }

    it('shows the standing facts amended, and files them as edited', async () => {
      const { sent, until, toasts } = await toStanding();
      expect(words(field(dialog()!, 'Proposed changes'))).toBe('− The mill stands.+ The mill burned.');
      type(field(dialog()!, 'Standing facts for Group: The Crew'), 'The mill is ash.');
      press('Next: confirm');
      await until(() => expect(words(dialog())).toContain('The standing facts of Group: The Crew are amended as shown.'));
      expect(words(dialog())).toContain('1 item is filed to Group: The Crew (a history is started for it, with the daily sweep off).');
      press('Close the scene');
      await until(() => expect(sent(CLOSE)[0]?.['standing']).toEqual([{ scope: proposal.scope, text: 'The mill is ash.', baseMtime: 7 }]));
      await until(() => expect(toasts.error).toHaveBeenCalledWith('Some standing facts changed meanwhile and were not written; review them on the history card.'));
    });

    it('names a history whose facts could not be read, and asks again after a step back', async () => {
      const unread = [{ scope: proposal.scope, label: 'Group', reason: 'The file they are kept in declined to be read.' }];
      const { sent, until } = await open({ [DRAFT]: changed, [STANDING]: { proposals: [], unread }, [CLOSE]: filed });
      await until(ready());
      press('Group: The Crew (suggested)');
      for (const asked of [1, 2]) {
        await until(ready('Next: standing facts'));
        press('Next: standing facts');
        await until(() => expect(words(dialog())).toContain('No amendment is offered to the standing facts of Group: The Crew. The file they are kept in declined to be read.'));
        expect(words(dialog())).toContain('No change to any standing facts could be proposed.');
        expect(sent(STANDING)).toHaveLength(asked);
        press('Back');
      }
    });

    it('says that nothing was proposed when the answer names no history either', async () => {
      const { until } = await open({ [DRAFT]: changed, [STANDING]: { proposals: [] }, [CLOSE]: filed });
      await until(ready());
      press('Group: The Crew (suggested)');
      await until(ready('Next: standing facts'));
      press('Next: standing facts');
      await until(() => expect(words(dialog())).toContain('No change to any standing facts could be proposed.'));
      press('Next: confirm');
      await until(() => button(dialog()!, 'Close the scene'));
    });

    it('keeps an edit to them through a step back', async () => {
      const { sent, until } = await toStanding();
      type(field(dialog()!, 'Standing facts for Group: The Crew'), 'The mill is ash.');
      press('Back');
      await until(ready('Next: standing facts'));
      press('Next: standing facts');
      await until(() => expect(field(dialog()!, 'Standing facts for Group: The Crew').value).toBe('The mill is ash.'));
      expect(sent(STANDING)).toHaveLength(1);
    });

    it('amends none once the change is taken back', async () => {
      const { sent, until } = await toStanding();
      press('Back');
      await until(ready('Next: standing facts'));
      dialog()!.querySelector<HTMLInputElement>('.qt-checkbox')!.click();
      await until(ready());
      press('Next: confirm');
      await until(() => button(dialog()!, 'Close the scene'));
      expect(words(dialog())).not.toContain('are amended');
      press('Close the scene');
      await until(() => expect(sent(CLOSE)[0]).toMatchObject({ standing: [] }));
    });

    describe('gone back from while they are being drafted', () => {
      const proposing = (proposed: string) => ({ proposals: [{ ...proposal, proposed }], unread: [] });
      const facts = () => field(dialog()!, 'Standing facts for Group: The Crew').value;
      const drafting = () => expect(words(dialog())).toContain('Drafting the amended standing facts…');

      /** At the standing facts with the first request held; `answers[n]` answers the nth. */
      async function held() {
        const answers: Array<(answer: unknown) => void> = [];
        const salon = await open({
          [DRAFT]: changed,
          [STANDING]: () => new Promise((resolve) => answers.push(resolve)),
          [CLOSE]: filed,
        });
        const { until } = salon;
        const next = async () => {
          await until(ready('Next: standing facts'));
          press('Next: standing facts');
          await until(drafting);
        };
        const back = async () => {
          press('Back');
          await until(ready('Next: standing facts'));
        };
        /** Answer the nth request, and give the page time to act on it. */
        const release = async (n: number, answer: unknown) => {
          answers[n](answer);
          await new Promise((resolve) => setTimeout(resolve, 20));
          await until(() => {});
        };
        const nowTrue = (fact: string) => type(field(dialog()!, 'The fact that is now true'), fact);
        await until(ready());
        press('Group: The Crew (suggested)');
        await next();
        await until(() => expect(answers).toHaveLength(1));
        return { ...salon, answers, next, back, release, nowTrue };
      }

      async function takenBack() {
        const salon = await held();
        await salon.back();
        dialog()!.querySelector<HTMLInputElement>('.qt-checkbox')!.click();
        await salon.until(ready());
        press('Next: confirm');
        await salon.until(() => button(dialog()!, 'Close the scene'));
        return salon;
      }

      it('are not filed once the change is taken back', async () => {
        const { sent, until, release } = await takenBack();
        await release(0, proposing('The mill burned.'));
        expect(words(dialog())).not.toContain('are amended');
        press('Close the scene');
        await until(() => expect(sent(CLOSE)[0]).toMatchObject({ standing: [] }));
      });

      it('say nothing of a failure no longer waited for', async () => {
        const { toasts, release } = await takenBack();
        await release(0, jsonResponse({ error: 'The record-keeper has dozed off.' }, 502));
        expect(toasts.error).not.toHaveBeenCalled();
      });

      it('say nothing of a failure once the dialog is shut', async () => {
        const { host, toasts, until, release } = await held();
        host.dialogs.close('scene-close');
        await until(() => expect(dialog()).toBeNull());
        await release(0, jsonResponse({ error: 'The record-keeper has dozed off.' }, 502));
        expect(toasts.error).not.toHaveBeenCalled();
      });

      it('are those of the items as they last stood, whichever answer comes last', async () => {
        const { answers, sent, until, next, back, release, nowTrue } = await held();
        await back();
        nowTrue('The mill flooded.');
        await next();
        await until(() => expect(answers).toHaveLength(2));
        await release(0, proposing('The mill burned.'));
        drafting();
        expect(button(dialog()!, 'Next: confirm').disabled).toBe(true);
        await release(1, proposing('The mill flooded.'));
        expect(facts()).toBe('The mill flooded.');

        await back();
        nowTrue('The mill was sold.');
        await next();
        await until(() => expect(answers).toHaveLength(3));
        await back();
        nowTrue('The mill flooded.');
        await next();
        // The items stand as they did for the second answer, but its proposals were let go.
        await until(() => expect(answers).toHaveLength(4));
        await release(3, proposing('The mill flooded again.'));
        await release(2, proposing('The mill was sold.'));
        expect(facts()).toBe('The mill flooded again.');
        press('Next: confirm');
        await until(() => button(dialog()!, 'Close the scene'));
        press('Close the scene');
        await until(() =>
          expect(sent(CLOSE)[0]?.['standing']).toEqual([{ scope: proposal.scope, text: 'The mill flooded again.', baseMtime: 7 }]),
        );
      });

      it('are waited for, not asked for again, when nothing was changed', async () => {
        const { answers, next, back, release } = await held();
        await back();
        await next();
        await release(0, proposing('The mill burned.'));
        expect(facts()).toBe('The mill burned.');
        expect(answers).toHaveLength(1);
      });

      it('are asked for again after a failure', async () => {
        const { answers, toasts, until, next, back, release } = await held();
        await release(0, jsonResponse({ error: 'The record-keeper has dozed off.' }, 502));
        expect(toasts.error).toHaveBeenCalledWith('The record-keeper has dozed off.');
        await back();
        await next();
        await until(() => expect(answers).toHaveLength(2));
        await release(1, proposing('The mill burned.'));
        expect(facts()).toBe('The mill burned.');
      });
    });
  });

  it('dismisses the stretch, filing nothing; and stays open when the server will not close it', async () => {
    let refuse = true;
    const { sent, until, toasts } = await open({
      [DRAFT]: slice(1, null, 0),
      [CLOSE]: () => (refuse ? jsonResponse({ error: 'Another close is under way.' }, 409) : { close: {} }),
    });
    await until(ready());
    press('Dismiss the stretch');
    await until(() => expect(toasts.error).toHaveBeenCalledWith('Another close is under way.'));
    expect(field(dialog()!, 'Lead').value).toBe('Item 1');
    refuse = false;
    await until(ready('Dismiss the stretch'));
    press('Dismiss the stretch');
    await until(() => expect(dialog()).toBeNull());
    expect(sent(CLOSE)[1]).toEqual({ throughMessageId: 'm-3', title: 'The fair', dismiss: true, items: [] });
  });
});
