import type { MessageOp } from '@x18n/core'
import { applyTextEdits, pathId } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { json } from '../src/formats/json'
import { json5 } from '../src/formats/json5'
import { jsonc } from '../src/formats/jsonc'

const formats = {
  json: json().formats![0]!,
  jsonc: jsonc().formats![0]!,
  json5: json5().formats![0]!,
}
function ctx(ext: string) {
  return {
    path: `locales/en.${ext}`,
    locale: 'en',
    namespace: undefined,
    indent: undefined,
  }
}

const bom = '\uFEFF'
const source = `${bom}{\n  "unknown": "Unknown error",\n  "nav": {\n    "home": "Home"\n  }\n}\n`

describe.each(Object.entries(formats))('%s format with a UTF-8 BOM', (ext, format) => {
  const edit = (text: string, ops: MessageOp[]): string => applyTextEdits(text, format.edit!(text, ops, ctx(ext)))

  it('parses the keys, with ranges into the original text', () => {
    const { tree, ranges } = format.parse(source, ctx(ext))
    expect(tree).toEqual({
      unknown: 'Unknown error',
      nav: { home: 'Home' },
    })
    const home = ranges!.get(pathId(['nav', 'home']))!
    expect(source.slice(home.key.start, home.key.end)).toBe('home')
    expect(source.slice(home.value.start, home.value.end)).toContain('Home')
  })

  it.skipIf(ext === 'json5')('treats a BOM and whitespace as an empty resource', () => {
    for (const text of ['', '\n  \n', bom, `${bom}\n  \n`])
      expect(format.parse(text, ctx(ext)).tree).toEqual({})
    expect(edit(`${bom}\n`, [
      {
        type: 'set',
        path: ['unknown'],
        value: 'Unknown error',
      },
    ])).toBe(`${bom}{\n  "unknown": "Unknown error"\n}\n`)
  })

  it('edits in place and keeps the BOM', () => {
    expect(edit(source, [
      {
        type: 'set',
        path: ['unknown'],
        value: 'Unbekannter Fehler',
      },
    ])).toBe(source.replace('Unknown error', 'Unbekannter Fehler'))
    const added = edit(source, [
      {
        type: 'set',
        path: ['nav', 'about'],
        value: 'About',
      },
    ])
    expect(added.startsWith(`${bom}{`)).toBe(true)
    expect(format.parse(added, ctx(ext)).tree).toEqual({
      unknown: 'Unknown error',
      nav: { home: 'Home', about: 'About' },
    })
  })
})
