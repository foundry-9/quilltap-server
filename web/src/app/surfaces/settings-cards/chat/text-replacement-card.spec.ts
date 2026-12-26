import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { clearBody, pressKey } from '../../../testing/dom';
import { jsonResponse, type RecordedRequest } from '../../../testing/query-harness';
import { button, type } from '../../settings/spec-harness';
import { blur, control, mountChatCard, sent } from '../card-spec-harness';
import { TextReplacementCard } from './text-replacement-card';

const RULES = '/api/v1/settings/text-replacements';
const rule = (id: string, fromText: string, toText: string) => ({ id, fromText, toText, caseSensitive: false, enabled: true });

/** Replace the stored rules, as a save in another window does. */
let elsewhere: (changed: ReturnType<typeof rule>[]) => void;

async function card(first = [rule('one', 'teh', 'the')], refuse?: string) {
  let rules = first;
  elsewhere = (changed) => (rules = changed);
  const keep = (change: () => void) => () => {
    if (refuse) return jsonResponse({ error: refuse }, 409);
    change();
    return {};
  };
  const bed = await mountChatCard(TextReplacementCard, { textReplacementsEnabled: true }, {
    routes: {
      [`GET ${RULES}`]: () => ({ rules }),
      [`POST ${RULES}`]: (request: RecordedRequest) => keep(() => (rules = [...rules, { ...rule('two', '', ''), ...(request.body as object) }]))(),
      [`PUT ${RULES}/one`]: (request: RecordedRequest) => keep(() => (rules = rules.map((one) => (one.id === 'one' ? { ...one, ...(request.body as object) } : one))))(),
      [`DELETE ${RULES}/one`]: keep(() => (rules = rules.filter((one) => one.id !== 'one'))),
    },
  });
  await bed.until(() => expect(bed.element.querySelectorAll('li')).toHaveLength(first.length));
  return bed;
}

describe('the Text Replacement card', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('adds a rule and clears the form', async () => {
    const { until, requests, element } = await card([]);
    expect(element.textContent).toContain('No rules yet — add one above.');
    expect(button('Add').disabled).toBe(true);
    type(control('Trigger'), 'adn');
    type(control('Replacement'), 'and');
    await until(() => expect(button('Add').disabled).toBe(false));
    button('Add').click();
    await until(() => expect(element.querySelectorAll('li')).toHaveLength(1));
    expect(sent(requests, 'POST', RULES)).toMatchObject([{ fromText: 'adn', toText: 'and', caseSensitive: false }]);
    await until(() => expect(control('Trigger').value).toBe(''));
  });

  it('shows why a rule was refused, and keeps what was typed', async () => {
    const { until, element } = await card([], 'That trigger is taken.');
    type(control('Trigger'), 'teh');
    type(control('Replacement'), 'the');
    await until(() => expect(button('Add').disabled).toBe(false));
    button('Add').click();
    await until(() => expect(element.textContent).toContain('That trigger is taken.'));
    expect(control('Trigger').value).toBe('teh');
  });

  it('saves a change to a rule on leaving it, and nothing when it is as it was', async () => {
    const { until, requests } = await card();
    blur(control('With this text'));
    type(control('With this text'), 'thee');
    blur(control('With this text'));
    await until(() => expect(requests.filter((one) => one.url === `${RULES}/one`).map((one) => one.body)).toEqual([{ toText: 'thee' }]));
  });

  it('follows a rule another window changed, and does not write the old text back (#1064)', async () => {
    const { until, requests } = await card();
    type(control('With this text'), 'thee');
    elsewhere([rule('one', 'tehn', 'then')]);
    await TestBed.inject(QueryClient).invalidateQueries({ queryKey: queryKeys.settings.textReplacements });

    await until(() => expect(control('Replace this text').value).toBe('tehn'));
    // What is being typed here stays.
    expect(control('With this text').value).toBe('thee');
    blur(control('Replace this text'));
    blur(control('With this text'));
    await until(() => expect(requests.filter((one) => one.url === `${RULES}/one`).map((one) => one.body)).toEqual([{ toText: 'thee' }]));
  });

  it('deletes a rule', async () => {
    const { until, element } = await card();
    button('Delete rule for "teh"').click();
    await until(() => expect(element.querySelectorAll('li')).toHaveLength(0));
  });

  it('fires in the trial box at the end of a word', async () => {
    const { until } = await card();
    const box = () => control<HTMLTextAreaElement>('Try text replacement');
    type(box(), 'teh');
    await until(() => expect(box().value).toBe('teh'));
    box().setSelectionRange(3, 3);
    pressKey(' ', box());
    await until(() => expect(box().value).toBe('the '));
  });
});
