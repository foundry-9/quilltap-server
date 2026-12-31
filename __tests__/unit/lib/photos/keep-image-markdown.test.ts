import {
  buildKeptImageMarkdown,
  parseKeptImageFrontmatter,
  buildSlugAndFilename,
  renderSceneStateAsMarkdown,
  sha256OfString,
  withCaption,
} from '@/lib/photos/keep-image-markdown';
import { isPhotosRelativePath, buildPhotosRelativePath, PHOTOS_FOLDER } from '@/lib/photos/photos-paths';
import type { SceneState } from '@/lib/schemas/chat.types';

const baseInput = {
  generationPrompt: 'A glass-roofed sunroom at dusk, brass details, copper kettle',
  generationRevisedPrompt: null,
  generationModel: 'grok-image-v2',
  linkedByName: 'Friday',
  linkedById: 'char-friday-1',
  tags: ['covenant', 'sunroom'],
  caption: 'the night we built the sunroom',
  keptAt: '2026-05-14T07:22:33.000Z',
};

const sceneState: SceneState = {
  location: 'east garden, near the sunroom frame',
  characters: [
    { characterId: 'char-friday-1', characterName: 'Friday', action: 'measuring rafters', appearance: null, clothing: 'work coat' },
    { characterId: 'char-amy-1', characterName: 'Amy', action: 'holding the level', appearance: 'sawdust in her hair', clothing: 'jeans and a flannel' },
  ],
  updatedAt: '2026-05-14T07:21:00.000Z',
  updatedAtMessageCount: 42,
};

describe('buildKeptImageMarkdown', () => {
  it('emits frontmatter, prompt, scene, and caption attribution', () => {
    const md = buildKeptImageMarkdown({ ...baseInput, sceneState });
    expect(md).toMatch(/^---\n/);
    expect(md).toMatch(/tags:\s*\n\s*- covenant\n\s*- sunroom/);
    expect(md).toMatch(/linkedBy: Friday/);
    expect(md).toMatch(/linkedById: char-friday-1/);
    expect(md).toMatch(/generationModel: grok-image-v2/);
    expect(md).toContain('## Original prompt');
    expect(md).toContain('A glass-roofed sunroom at dusk');
    expect(md).toContain('### Scene at 2026-05-14T07:21:00.000Z');
    expect(md).toContain('- **Location**: east garden, near the sunroom frame');
    expect(md).toContain('- **Friday** — measuring rafters; wearing work coat');
    expect(md).toContain('Friday saved this image at 2026-05-14T07:22:33.000Z with this caption: the night we built the sunroom');
  });

  it('omits scene block when sceneState is null', () => {
    const md = buildKeptImageMarkdown({ ...baseInput, sceneState: null });
    expect(md).not.toContain('### Scene at');
    expect(md).toContain('## Original prompt');
  });

  it('emits placeholder when sceneState is malformed', () => {
    const md = buildKeptImageMarkdown({ ...baseInput, sceneState: null, sceneStateMalformed: true });
    expect(md).toContain('### Scene at the time');
    expect(md).toContain('_scene state unavailable_');
  });

  it('omits revised prompt when it matches the original', () => {
    const md = buildKeptImageMarkdown({
      ...baseInput,
      sceneState: null,
      generationRevisedPrompt: baseInput.generationPrompt,
    });
    expect(md).not.toContain('## Revised prompt');
  });

  it('includes revised prompt when it differs', () => {
    const md = buildKeptImageMarkdown({
      ...baseInput,
      sceneState: null,
      generationRevisedPrompt: 'A glass-roofed sunroom at dusk, brass details, copper kettle, soft candlelight',
    });
    expect(md).toContain('## Revised prompt');
    expect(md).toContain('soft candlelight');
  });

  it('ends with a plain sentence when there is no caption', () => {
    const md = buildKeptImageMarkdown({ ...baseInput, sceneState: null, caption: null });
    expect(md.trim().endsWith('Friday saved this image at 2026-05-14T07:22:33.000Z.')).toBe(true);
    expect(md).not.toContain('with this caption');
  });

  it('handles empty tags array gracefully', () => {
    const md = buildKeptImageMarkdown({ ...baseInput, sceneState: null, tags: [] });
    expect(md).toMatch(/tags: \[\]/);
  });
});

describe('parseKeptImageFrontmatter', () => {
  it('round-trips the structured fields and the caption from buildKeptImageMarkdown', () => {
    const md = buildKeptImageMarkdown({ ...baseInput, sceneState });
    const parsed = parseKeptImageFrontmatter(md);
    expect(parsed.tags).toEqual(['covenant', 'sunroom']);
    expect(parsed.linkedBy).toBe('Friday');
    expect(parsed.linkedById).toBe('char-friday-1');
    expect(parsed.linkedByRole).toBe('character');
    expect(parsed.generationModel).toBe('grok-image-v2');
    expect(parsed.caption).toBe('the night we built the sunroom');
  });

  it('returns a null caption when the footer omits one', () => {
    const md = buildKeptImageMarkdown({ ...baseInput, sceneState: null, caption: null });
    const parsed = parseKeptImageFrontmatter(md);
    expect(parsed.caption).toBeNull();
  });

  it('returns empties for null / blank input', () => {
    const parsed = parseKeptImageFrontmatter(null);
    expect(parsed.tags).toEqual([]);
    expect(parsed.linkedBy).toBeNull();
    expect(parsed.caption).toBeNull();
  });
});

describe('withCaption, the inverse of the parser', () => {
  const LOOKALIKE = 'Friday saved this image at 2026-01-01T00:00:00.000Z with this caption: another one.';
  const CAPTIONS: Array<[string, string]> = [
    ['plain words', 'the night we built the sunroom'],
    ['quotes and a full stop', 'She said "hold the level", and we did.'],
    ['a newline', 'First light\nand the kettle on'],
    ['a blank line', 'First light\n\nand the kettle on\n\n- brass\n- copper'],
    ['Markdown', '## A *heading*, `code`, [a link](x) and $& $1 \\'],
    ['frontmatter marks', '---\ntags: [x]\n---'],
    ['a phrase like the sentence itself', LOOKALIKE],
    ['a line like the sentence itself', `Look:\n${LOOKALIKE}\nFriday saved this image at 2026-01-01T00:00:00.000Z.`],
    ['the words that go before a caption', 'with this caption: x'],
    ['one full stop', '.'],
  ];
  const build = (over: Partial<Parameters<typeof buildKeptImageMarkdown>[0]> = {}) => buildKeptImageMarkdown({ ...baseInput, sceneState, ...over });
  const withoutRole = (record: string) => record.replace(/^linkedByRole: .*\n/m, '');
  const RECORDS: Array<[string, (caption: string | null) => string]> = [
    ['everything', (caption) => build({ caption })],
    ['a revised prompt', (caption) => build({ caption, generationRevisedPrompt: 'The same, by candlelight' })],
    ['no prompt and no scene', (caption) => build({ caption, generationPrompt: null, sceneState: null, tags: [], generationModel: null })],
    ['a scene that could not be read', (caption) => build({ caption, sceneState: null, sceneStateMalformed: true })],
    ['no role, as the first records had', (caption) => withoutRole(build({ caption }))],
    ['a name with special characters', (caption) => build({ caption, linkedByName: 'Dr. A+B (the *first*) $&', linkedByRole: 'user', linkedById: null })],
    ['a name that reads as a number', (caption) => build({ caption, linkedByName: '42' })],
    ['a prompt that talks of saving an image', (caption) => build({ caption, generationPrompt: 'A sign: "Amy saved this image at noon with this caption: Hello"' })],
    ['Windows line ends', (caption) => build({ caption }).replace(/\r?\n/g, '\r\n')],
    ['no newline at the end', (caption) => build({ caption }).trimEnd()],
    ['a line added by hand above the sentence', (caption) => build({ caption }).replace('### Scene at', 'My own note.\n\n### Scene at')],
    ['no frontmatter', (caption) => build({ caption, generationPrompt: null }).replace(/^---\n[\s\S]*?\n---\n/, '')],
  ];
  const lines = (text: string | null) => text?.replace(/\r\n/g, '\n') ?? null;

  describe.each(RECORDS)('a record with %s', (_record, record) => {
    it.each(CAPTIONS)('takes and gives back a caption with %s', (_caption, caption) => {
      for (const before of [record(null), record('something else'), record('several\n\nparagraphs')]) {
        const after = withCaption(before, caption)!;
        expect(parseKeptImageFrontmatter(after)).toEqual({ ...parseKeptImageFrontmatter(before), caption });
        // Another caption, then none: nothing of the one before is left behind.
        expect(withCaption(withCaption(before, 'x')!, '')).toBe(withCaption(before, ''));
        expect(withCaption(after, '')).toBe(withCaption(before, ''));
      }
      expect(parseKeptImageFrontmatter(record(caption)).caption && lines(parseKeptImageFrontmatter(record(caption)).caption)).toBe(caption);
      expect(lines(withCaption(record(null), caption))).toBe(lines(record(caption)));
    });

    it.each([...CAPTIONS, ['no words at all', null] as [string, null]])('comes back byte for byte with the caption it has: %s', (_caption, caption) => {
      const text = record(caption);
      expect(withCaption(text, parseKeptImageFrontmatter(text).caption ?? '')).toBe(text);
    });

    it('with an empty caption is what the writer writes for none', () => {
      for (const empty of ['', '  \n ']) {
        expect(withCaption(record('something'), empty)).toBe(record(null));
        expect(parseKeptImageFrontmatter(withCaption(record('something'), empty)).caption).toBeNull();
      }
    });
  });

  it('leaves text without the sentence to the caller', () => {
    for (const text of ['', 'A picture of a harbor.', '---\nlinkedBy: Friday\n---\n\nMy own words.\n', build().replace('saved this image', 'kept this picture')]) {
      expect(withCaption(text, 'new')).toBeNull();
    }
  });

  it('replaces the whole of an older caption, also when the new one is how it began', () => {
    const older = build({ caption: 'First para.\n\nSecond para.' });
    for (const caption of ['First para.', 'A new caption', 'Last']) expect(withCaption(older, caption)).toBe(build({ caption }));
    expect(withCaption(older, '')).toBe(build({ caption: null }));
  });

  it('keeps the text below the sentence of a record that has no caption', () => {
    const none = `${build({ caption: null })}\nMy own note.\n`;
    expect(withCaption(none, 'one')).toBe(`${build({ caption: 'one' })}\nMy own note.\n`);
  });
});

describe('buildSlugAndFilename', () => {
  it('prefers the caption when present', () => {
    const result = buildSlugAndFilename({
      caption: 'The Night We Built the Sunroom',
      generationPrompt: 'glass roof brass detail',
      mimeType: 'image/webp',
      keptAt: '2026-05-14T07:22:33.000Z',
    });
    expect(result.slug).toBe('the-night-we-built-the-sunroom');
    expect(result.filename).toBe('2026-05-14T07-22-33.000Z-the-night-we-built-the-sunroom.webp');
    expect(result.extension).toBe('webp');
  });

  it('falls back to first words of the prompt when no caption', () => {
    const result = buildSlugAndFilename({
      caption: null,
      generationPrompt: 'A glass-roofed sunroom at dusk, brass details, copper kettle',
      mimeType: 'image/png',
      keptAt: '2026-05-14T07:22:33.000Z',
    });
    expect(result.slug).toBe('a-glass-roofed-sunroom-at-dusk-brass');
    expect(result.extension).toBe('png');
  });

  it('falls back to "kept" when neither caption nor prompt produces a slug', () => {
    const result = buildSlugAndFilename({
      caption: null,
      generationPrompt: null,
      mimeType: 'image/jpeg',
      keptAt: '2026-05-14T07:22:33.000Z',
    });
    expect(result.slug).toBe('kept');
    expect(result.extension).toBe('jpg');
  });

  it('caps long slugs', () => {
    const long = 'a'.repeat(200);
    const result = buildSlugAndFilename({
      caption: long,
      generationPrompt: null,
      mimeType: 'image/webp',
      keptAt: '2026-05-14T07:22:33.000Z',
    });
    expect(result.slug.length).toBeLessThanOrEqual(60);
  });
});

describe('renderSceneStateAsMarkdown', () => {
  it('returns empty string when sceneState is null', () => {
    expect(renderSceneStateAsMarkdown(null)).toBe('');
  });

  it('returns the malformed placeholder when flagged', () => {
    expect(renderSceneStateAsMarkdown(null, true)).toContain('_scene state unavailable_');
  });

  it('renders a single character without clothing/appearance cleanly', () => {
    const result = renderSceneStateAsMarkdown({
      location: 'library',
      characters: [{ characterId: 'a', characterName: 'Friday', action: 'reading', appearance: null, clothing: null }],
      updatedAt: '2026-05-14T00:00:00.000Z',
      updatedAtMessageCount: 1,
    });
    expect(result).toContain('### Scene at 2026-05-14T00:00:00.000Z');
    expect(result).toContain('- **Friday** — reading');
    expect(result).not.toContain('wearing');
  });
});

describe('sha256OfString', () => {
  it('produces a stable 64-char hex digest', () => {
    const hash = sha256OfString('hello world');
    expect(hash).toHaveLength(64);
    expect(hash).toMatch(/^[a-f0-9]+$/);
  });
});

describe('photos-paths helpers', () => {
  it('buildPhotosRelativePath nests under the canonical folder', () => {
    expect(buildPhotosRelativePath('a.webp')).toBe(`${PHOTOS_FOLDER}/a.webp`);
  });

  it('isPhotosRelativePath recognises photos-folder paths', () => {
    expect(isPhotosRelativePath('photos/a.webp')).toBe(true);
    expect(isPhotosRelativePath('photos/2026/a.webp')).toBe(true);
    expect(isPhotosRelativePath('Photos/a.webp')).toBe(true);
    expect(isPhotosRelativePath('images/avatar.webp')).toBe(false);
    expect(isPhotosRelativePath('')).toBe(false);
    expect(isPhotosRelativePath(null)).toBe(false);
  });
});
