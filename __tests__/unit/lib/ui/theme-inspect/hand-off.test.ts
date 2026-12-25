/**
 * `contrastHandOffText`, `issueHandOffText`
 * (`lib/ui/theme-inspect/hand-off`).
 */

import { contrastHandOffText, issueHandOffText } from '@/lib/ui/theme-inspect/hand-off'

describe('hand-off texts', () => {
  it('turns an issue into the start of a request', () => {
    expect(issueHandOffText({ severity: 'error', message: 'tokens.json: --theme-primary is not a colour' })).toBe(
      'The draft has this error:\ntokens.json: --theme-primary is not a colour\n\nPlease propose a fix.',
    )
  })

  it('states a failing contrast pair with its ratio and threshold', () => {
    const text = contrastHandOffText({
      pair: { foreground: '--theme-muted-foreground', background: '--theme-background', kind: 'text' },
      mode: 'dark',
      status: 'fail',
      ratio: 3.1,
      threshold: 4.5,
    } as never)
    expect(text).toMatch(/^In dark mode, --theme-muted-foreground on --theme-background is 3.1:1; text needs 4.5:1\./)
  })

  it('names the surface a pair was measured over', () => {
    const text = contrastHandOffText({
      pair: { foreground: '--qt-badge-tag-fg', background: '--qt-badge-tag-bg', over: '--qt-card-bg', kind: 'text' },
      mode: 'dark',
      status: 'fail',
      ratio: 4.1,
      threshold: 4.5,
    } as never)
    expect(text).toMatch(/^In dark mode, --qt-badge-tag-fg on --qt-badge-tag-bg over --qt-card-bg is 4.1:1;/)
  })
})
