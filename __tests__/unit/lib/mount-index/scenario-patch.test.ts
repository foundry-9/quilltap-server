/**
 * What an update does to a scenario's text: it changes what the patch names and
 * leaves the rest of the file as it is written.
 */

import { patchScenarioText } from '@/lib/mount-index/scenarios-common';
import { resolveFileItemId } from '@/lib/utils/stable-uuid';

const ID = '7d4c1f5e-2a0b-4c3d-8e9f-0a1b2c3d4e5f';
const AT = { mountPointId: 'mount-1', relativePath: 'Scenarios/pier.md' };
const patch = (text: string, changes: Parameters<typeof patchScenarioText>[1]) => patchScenarioText(text, changes, AT);
const HAND_WRITTEN = `---\nid: ${ID}\n# the good one\nname:   "The Pier"\nisDefault: true\n---\n\n\n  Gulls.\n`;

it('leaves the block as somebody wrote it when only the text changes', () => {
  expect(patch(HAND_WRITTEN, { body: 'Fog.' })).toBe(`---\nid: ${ID}\n# the good one\nname:   "The Pier"\nisDefault: true\n---\n\nFog.`);
});

it('leaves the text as somebody wrote it when only a property changes', () => {
  expect(patch(HAND_WRITTEN, { archived: true })).toBe(
    `---\nid: ${ID}\nname: The Pier\nisDefault: true\narchived: true\n---\n\n\n  Gulls.\n`,
  );
});

it.each([
  ['nothing', {}],
  ['what the file says already', { name: 'The Pier', description: '', isDefault: true, archived: false, body: 'Gulls.' }],
])('changes nothing when the patch names %s', (_what, changes) => {
  expect(patch(HAND_WRITTEN, changes)).toBeNull();
});

it('removes a flag that is switched off, and an empty name', () => {
  expect(patch(HAND_WRITTEN, { isDefault: false, name: ' ' })).toBe(`---\nid: ${ID}\n---\n\n\n  Gulls.\n`);
});

it('gives a file without an id the one it has been answering to', () => {
  const id = resolveFileItemId(undefined, 'scenario', AT.mountPointId, AT.relativePath);
  expect(patch('Gulls.', { body: 'Fog.' })).toBe(`---\nid: ${id}\n---\n\nFog.`);
  expect(patch('Gulls.', { description: 'Low tide' })).toContain(`id: ${id}\n`);
  expect(patch('Gulls.', {})).toBeNull();
});

it('keeps the line ends and the byte order mark of a file from Windows', () => {
  const text = `\uFEFF---\r\nid: ${ID}\r\nname: The Pier\r\n---\r\nGulls.\r\n`;
  expect(patch(text, { archived: true })).toBe(`\uFEFF---\r\nid: ${ID}\r\nname: The Pier\r\narchived: true\r\n---\r\nGulls.\r\n`);
});

it.each([['a line that is no property', '---\nname: Pier: two\n---\nGulls.'], ['no end', '---\nname: The Pier\n\nGulls.']])(
  'refuses a block with %s', (_what, text) => {
    expect(() => patch(text, { body: 'Fog.' })).toThrow('cannot be read');
  });
