/**
 * Contrast (Calliope Live, Spec D 0.2): WCAG luminance and ratio, the
 * registry's pairs, and the engine's check — pass, fail and "not checked".
 */

import { compositeOver, contrastRatio, parseColor, relativeLuminance } from '@/lib/themes/color';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { checkContrast, contrastWarnings, resolveTheme, ThemeTokensDocumentSchema } from '@/lib/themes/engine';
import { CONTRAST_PAIRS, isThemeToken, type ContrastPair } from '@/lib/themes/registry';
import { THEME_REGISTRY_VIEW } from '@/lib/themes/theme-bundle';
import { OPTIMIZER_FIELD_BADGE_CLASS } from '@/lib/ui/character/optimizer';

const c = (s: string) => parseColor(s)!;
const EMPTY = { primitives: {}, tokens: {}, choices: {} };

describe('WCAG colour maths', () => {
  it('black on white is 21:1 and a colour on itself 1:1', () => {
    expect(contrastRatio(c('#000'), c('#fff'))).toBeCloseTo(21, 5);
    expect(contrastRatio(c('#777'), c('#777'))).toBeCloseTo(1, 5);
  });

  it('matches the reference ratio for #767676 on white (4.54:1)', () => {
    expect(contrastRatio(c('#767676'), c('#fff'))).toBeCloseTo(4.54, 2);
  });

  it('luminance is 0 for black and 1 for white', () => {
    expect(relativeLuminance(c('black'))).toBe(0);
    expect(relativeLuminance(c('white'))).toBeCloseTo(1, 10);
  });

  it('composites a translucent foreground over its background', () => {
    // 50% black over white is mid grey, not black.
    expect(contrastRatio(c('rgb(0 0 0 / 0.5)'), c('#fff'))).toBeLessThan(5);
    expect(compositeOver(c('rgb(0 0 0 / 0.5)'), c('#fff')).a).toBe(1);
  });

  it('composites a translucent background over the backdrop', () => {
    const onWhite = contrastRatio(c('#fff'), c('rgb(0 0 0 / 0.1)'), c('#fff'));
    const onBlack = contrastRatio(c('#fff'), c('rgb(0 0 0 / 0.1)'), c('#000'));
    expect(onWhite).toBeLessThan(1.5);
    expect(onBlack).toBeCloseTo(21, 0);
  });
});

describe('the registry pairs', () => {
  it.each(CONTRAST_PAIRS.map((p) => [p.id, p] as const))('%s names registry tokens', (_id, pair) => {
    expect(isThemeToken(pair.foreground)).toBe(true);
    expect(isThemeToken(pair.background)).toBe(true);
    if (pair.over) expect(isThemeToken(pair.over)).toBe(true);
  });

  it('ids are unique', () => {
    expect(new Set(CONTRAST_PAIRS.map((p) => p.id)).size).toBe(CONTRAST_PAIRS.length);
  });
});

describe('checkContrast', () => {
  it('measures every pair in both modes', () => {
    const findings = checkContrast(resolveTheme(EMPTY, THEME_REGISTRY_VIEW));
    expect(findings).toHaveLength(CONTRAST_PAIRS.length * 2);
    const page = findings.find((f) => f.pair.id === 'theme-foreground/theme-background' && f.mode === 'light')!;
    expect(page.status).toBe('pass');
    expect(page.ratio).toBeGreaterThan(10);
  });

  it('fails a pair below its threshold, in the mode it fails in', () => {
    const doc = { ...EMPTY, tokens: { '--theme-foreground': { value: 'hsl(225 18% 13%)', dark: 'hsl(225 18% 13%)' } } };
    const findings = checkContrast(resolveTheme(doc, THEME_REGISTRY_VIEW));
    const of = (mode: string) => findings.find((f) => f.pair.id === 'theme-foreground/theme-background' && f.mode === mode)!;
    expect(of('light').status).toBe('pass');
    expect(of('dark').status).toBe('fail');
    expect(contrastWarnings(findings).some((w) => w.startsWith('contrast (dark): --theme-foreground on --theme-background'))).toBe(true);
  });

  it('follows var() references and the --color-* aliases', () => {
    const doc = { ...EMPTY, tokens: { '--theme-card-foreground': 'var(--color-card)' } };
    const finding = checkContrast(resolveTheme(doc, THEME_REGISTRY_VIEW)).find((f) => f.pair.id === 'theme-card-foreground/theme-card' && f.mode === 'light')!;
    expect(finding.status).toBe('fail');
    expect(finding.ratio).toBe(1);
  });

  it('reports a value that is not one colour as not checked, never a pass', () => {
    const doc = { ...EMPTY, tokens: { '--theme-card': 'linear-gradient(red, blue)' } };
    const finding = checkContrast(resolveTheme(doc, THEME_REGISTRY_VIEW)).find((f) => f.pair.id === 'theme-card-foreground/theme-card' && f.mode === 'light')!;
    expect(finding.status).toBe('unchecked');
    expect(finding.ratio).toBeUndefined();
    expect(finding.reason).toMatch(/not a single colour/);
  });

  it('uses the non-text threshold for the focus ring', () => {
    const finding = checkContrast(resolveTheme(EMPTY, THEME_REGISTRY_VIEW)).find((f) => f.pair.id === 'theme-ring/theme-background')!;
    expect(finding.threshold).toBe(3);
  });
});

describe('a pair laid on a named surface (#979)', () => {
  const FG = '--qt-badge-wardrobe-shared-fg';
  const BG = '--qt-badge-wardrobe-shared-bg';
  const PAGE_ID = 'qt-badge-wardrobe-shared-fg/qt-badge-wardrobe-shared-bg';
  const CARD_ID = `${PAGE_ID}@qt-card-bg`;
  // A faint tint under white text: legible on the black page, not on the white card.
  const doc = {
    ...EMPTY,
    tokens: {
      '--theme-background': '#000000',
      '--qt-card-bg': '#ffffff',
      '--theme-category-wardrobe-shared': '#000000',
      '--theme-category-tint': '10%',
      '--theme-category-wardrobe-shared-foreground': '#ffffff',
    },
  };
  const find = (tokens: Parameters<typeof resolveTheme>[0], id: string) =>
    checkContrast(resolveTheme(tokens, THEME_REGISTRY_VIEW)).find((f) => f.pair.id === id && f.mode === 'dark')!;

  it('composites the tint over the surface, not over the page', () => {
    expect(find(doc, PAGE_ID).status).toBe('pass');
    const card = find(doc, CARD_ID);
    expect(card.status).toBe('fail');
    expect(card.ratio).toBeLessThan(1.5);
  });

  it('composites a translucent surface over the page first', () => {
    const glass = { ...doc, tokens: { ...doc.tokens, '--qt-card-bg': 'rgb(255 255 255 / 0)' } };
    expect(find(glass, CARD_ID).ratio).toBe(find(glass, PAGE_ID).ratio);
  });

  it('names the surface in the warning', () => {
    const lines = contrastWarnings([find(doc, CARD_ID)]);
    expect(lines[0]).toMatch(new RegExp(`^contrast \\(dark\\): ${FG} on ${BG} over --qt-card-bg is `));
  });

  it('is not checked when the surface is not one colour, unless the background hides it', () => {
    const gradient = { ...doc, tokens: { ...doc.tokens, '--qt-card-bg': 'linear-gradient(red, blue)' } };
    const finding = find(gradient, CARD_ID);
    expect(finding.status).toBe('unchecked');
    expect(finding.reason).toMatch(/--qt-card-bg is not a single colour/);
    expect(find(gradient, PAGE_ID).status).toBe('pass');

    const opaque: ContrastPair = { id: 'x', foreground: '--theme-foreground', background: '--theme-background', kind: 'text', over: '--qt-card-bg' };
    expect(checkContrast(resolveTheme({ ...gradient, tokens: { '--qt-card-bg': gradient.tokens['--qt-card-bg'] } }, THEME_REGISTRY_VIEW), [opaque]).every((f) => f.status === 'pass')).toBe(true);
  });
});

describe('the default and bundled themes (#694)', () => {
  const bundledDir = path.join(process.cwd(), 'themes/bundled');
  const exceptions: Array<{ theme: string; pair: string; mode: string }> = JSON.parse(
    readFileSync(path.join(bundledDir, 'contrast-exceptions.json'), 'utf8'),
  );
  const themes: Array<[string, Parameters<typeof resolveTheme>[0]]> = [['default', EMPTY]];
  for (const dir of readdirSync(bundledDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()) {
    const manifest = JSON.parse(readFileSync(path.join(bundledDir, dir, 'theme.json'), 'utf8')) as { id: string; tokensPath?: string };
    const tokens = ThemeTokensDocumentSchema.parse(JSON.parse(readFileSync(path.join(bundledDir, dir, manifest.tokensPath ?? 'tokens.json'), 'utf8')));
    themes.push([manifest.id, tokens]);
  }

  it('the pairs cover a focus ring on filled surfaces, hairline edges and the self-coloured buttons', () => {
    const ids = new Set(CONTRAST_PAIRS.map((p) => p.id));
    for (const id of [
      'theme-ring/theme-accent',
      'theme-ring/theme-secondary',
      'theme-ring/theme-sidebar-background',
      'theme-border/theme-background',
      'theme-border/theme-card',
      'qt-warning-box-fg/qt-warning-box-bg',
      'qt-button-destructive-fg/qt-button-destructive-bg',
      'qt-rp-button-ooc-fg/qt-rp-button-ooc-bg',
      'theme-category-project-foreground/theme-background',
      'theme-category-project-foreground/theme-card',
      'qt-button-secondary-fg/qt-button-secondary-bg',
      ...['top', 'bottom', 'footwear', 'accessories', 'hair', 'shared'].map((s) => `qt-badge-wardrobe-${s}-fg/qt-badge-wardrobe-${s}-bg@qt-card-bg`),
    ]) {
      expect(ids.has(id)).toBe(true);
    }
  });

  it('the pairs cover a badge on the surface it is drawn on (#1043)', () => {
    const drawn: Array<[over: string, badgeClasses: string[]]> = [
      // a Character Optimizer suggestion
      ['qt-card-bg', Object.values(OPTIMIZER_FIELD_BADGE_CLASS)],
      // the search dialog; the Manual badge on a memory wears the user-character colours
      ['theme-popover', ['character', 'user-character', 'chat', 'tag', 'memory', 'message', 'related'].map((b) => `qt-badge-${b}`)],
      // the outfit component picker
      ['theme-muted', ['qt-badge-wardrobe-shared']],
    ];
    const ids = new Set(CONTRAST_PAIRS.map((p) => p.id));
    const missing = drawn
      .flatMap(([over, classes]) => classes.map((c) => `${c}-fg/${c}-bg@${over}`))
      .filter((id) => !ids.has(id));
    expect(missing).toEqual([]);
  });

  it.each(themes)('%s meets every pair in both modes', (id, doc) => {
    const failures = checkContrast(resolveTheme(doc, THEME_REGISTRY_VIEW))
      .filter((f) => f.status !== 'pass')
      .filter((f) => !exceptions.some((e) => e.theme === id && e.pair === f.pair.id && e.mode === f.mode))
      .map((f) => `${f.mode} ${f.pair.id} ${f.status} ${f.ratio?.toFixed(2) ?? ''}`);
    expect(failures).toEqual([]);
  });
});
