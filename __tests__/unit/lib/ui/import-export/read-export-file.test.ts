/** Reading a .qtap file for the import wizard: the manifest of either format, and what is said of a file that is neither. */

import { parseExportFile } from '@/lib/ui/import-export/read-export-file'

const file = (text: string) => new File([text], 'the-estate.qtap')
const manifest = { format: 'quilltap-export', version: '1.0', exportType: 'characters' }

it('reads a JSON export whole', async () => {
  const data = { characters: [{ id: 'c-1' }] }
  await expect(parseExportFile(file(JSON.stringify({ manifest, data })))).resolves.toEqual({ manifest, data })
})

it('reads only the first line of an NDJSON export', async () => {
  const envelope = JSON.stringify({ format: 'qtap-ndjson', version: 1, manifest })
  await expect(parseExportFile(file(`${envelope}\n{"kind":"character", broken`))).resolves.toEqual({ manifest, data: {} })
})

it.each([
  ['an NDJSON envelope with no line after it', JSON.stringify({ format: 'qtap-ndjson', manifest }), 'Invalid export file format. NDJSON envelope line is missing a newline.'],
  ['an envelope with no manifest', '{"format":"qtap-ndjson"}\n', 'Invalid NDJSON envelope in export file.'],
  ['JSON of some other kind', '{"manifest":{"format":"something-else"}}', 'Invalid export file format. Please select a valid Quilltap export file (.qtap).'],
  ['JSON with no manifest', '{}', 'Invalid export file format. Please select a valid Quilltap export file (.qtap).'],
  ['a file that is no JSON', 'Dear sir,', 'Failed to parse file. Please ensure it is a valid Quilltap export file.'],
])('refuses %s', async (_what, text, says) => {
  await expect(parseExportFile(file(text))).rejects.toThrow(says)
})
