/**
 * The end-to-end suite stands on packages this project lists itself. One that
 * is only in node_modules because another package brought it can go away with
 * any update of that package.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { join } from 'node:path'

import ts from 'typescript'

import { convertDocxBufferToText } from '@/lib/mount-index/converters/docx-converter'
import { renderDocxToHtml } from '@/lib/mount-index/converters/docx-html'

import { wordFile } from '../../../web/e2e/l19/word-file'

const ROOT = join(__dirname, '../../..')
const E2E = join(ROOT, 'web/e2e')

/** `@scope/name/part` → `@scope/name`; `name/part` → `name`. */
const packageOf = (specifier: string) => specifier.split('/').slice(0, specifier.startsWith('@') ? 2 : 1).join('/')

describe('the packages the end-to-end suite imports', () => {
  it('are all listed in package.json', () => {
    const { dependencies, devDependencies } = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    const listed = new Set([...Object.keys(dependencies), ...Object.keys(devDependencies)])
    const files = (readdirSync(E2E, { recursive: true }) as string[]).filter((file) => /\.m?ts$/.test(file))
    const imported = files.flatMap((file) =>
      ts
        .preProcessFile(readFileSync(join(E2E, file), 'utf8'), true, true)
        .importedFiles.map(({ fileName }) => fileName)
        .filter((specifier) => !specifier.startsWith('.') && !isBuiltin(specifier))
        .map((specifier) => ({ file, name: packageOf(specifier) }))
    )

    expect(imported.map(({ name }) => name)).toContain('@playwright/test')
    expect(imported.filter(({ name }) => !listed.has(name))).toEqual([])
  })
})

describe('the Word document the suite uploads', () => {
  it('is read by the converters behind the store index and the viewer', async () => {
    const { name, buffer } = wordFile('stores.docx', 'Oil, rope and biscuit — three crates.')

    expect(name).toBe('stores.docx')
    expect((await convertDocxBufferToText(buffer)).trim()).toBe('Oil, rope and biscuit — three crates.')
    expect(await renderDocxToHtml(buffer)).toEqual({
      html: '<p>Oil, rope and biscuit — three crates.</p>',
      warnings: [],
    })
  })
})
