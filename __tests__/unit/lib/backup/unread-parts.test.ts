/**
 * What a backup says it could not read, and the refusal a replace-mode restore
 * makes of it (#1001). The manifest is a file from outside, so anything may be
 * in the field.
 */

import {
  BackupGaps,
  IncompleteBackupError,
  assertReplaceKeepsNothingUnread,
  partsLostByReplace,
  unreadPartsOf,
} from '@/lib/backup/unread-parts';

const PART = { kind: 'table' as const, name: 'doc_mount_documents', contents: 'the text of the stored documents' };

describe('unreadPartsOf', () => {
  it.each([
    ['no manifest', undefined],
    ['a manifest from before the field, warnings or not', { warnings: ['Not in this backup, because it could not be read: x'] }],
    ['a field that is not a list', { unread: 'everything' }],
    ['entries that say nothing', { unread: [null, 7, 'x', {}, { kind: 'table' }, { contents: '  ' }] }],
  ])('is empty for %s', (_what, manifest) => {
    expect(unreadPartsOf(manifest as never)).toEqual([]);
  });

  it('keeps what an entry says and drops fields of the wrong type', () => {
    expect(unreadPartsOf({ unread: [PART, { kind: 5, name: 6, count: 'many', contents: 'letters' }] })).toEqual([
      PART,
      { kind: 'table', contents: 'letters' },
    ]);
  });
});

describe('assertReplaceKeepsNothingUnread', () => {
  it('refuses, naming the parts, until the loss is accepted', () => {
    const attempt = () => assertReplaceKeepsNothingUnread({ unread: [PART] }, false);
    expect(attempt).toThrow(IncompleteBackupError);
    expect(attempt).toThrow(/the text of the stored documents/);
    expect(() => assertReplaceKeepsNothingUnread({ unread: [PART] }, true)).not.toThrow();
  });

  it('does not ask over an installed theme or plugin, which a replace leaves alone', () => {
    const manifest = { unread: [{ kind: 'files-on-disk', name: 'themes', count: 1, contents: '1 installed theme' }] };
    expect(() => assertReplaceKeepsNothingUnread(manifest, false)).not.toThrow();
    expect(partsLostByReplace({ unread: [...manifest.unread, PART] })).toEqual([PART]);
  });

  it('asks over a kind this version does not know', () => {
    expect(() => assertReplaceKeepsNothingUnread({ unread: [{ kind: 'something-new', contents: 'something' }] }, false)).toThrow(IncompleteBackupError);
  });

  it('never judges by the wording of the warnings', () => {
    expect(() => assertReplaceKeepsNothingUnread({ warnings: ['could not be read'] } as never, false)).not.toThrow();
  });
});

describe('BackupGaps', () => {
  it('records a part with its sentence, a note without one, and nothing for nothing', () => {
    const gaps = new BackupGaps();
    expect(gaps.manifestFields()).toEqual({});
    gaps.unreadPart(null, PART);
    expect(gaps.manifestFields()).toEqual({});
    gaps.note('1 stored file was deleted while the backup was being made and is not in it');
    expect(gaps.manifestFields()).not.toHaveProperty('unread');
    gaps.unreadPart('It could not be read', PART);
    expect(gaps.manifestFields()).toEqual({ warnings: [expect.any(String), 'It could not be read'], unread: [PART] });
  });
});
