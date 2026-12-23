import type { FormatEntry } from '@x18n/core'
import androidXml from './android-xml/entry'
import arb from './arb/entry'
import ecmascript from './ecmascript/entry'
import ftl from './ftl/entry'
import ini from './ini/entry'
import json5 from './json5/entry'
import json from './json/entry'
import jsonc from './jsonc/entry'
import php from './php/entry'
import po from './po/entry'
import properties from './properties/entry'
import resx from './resx/entry'
import xliff from './xliff/entry'
import xmb from './xmb/entry'
import yaml from './yaml/entry'

/**
 * Built-in formats by id, in claim order. A format is a folder: `<name>/entry.ts` holds its extensions and a
 * `load` for `<name>/index.ts`, the format itself, which is imported when a file of that format is first read.
 */
export const formats: { readonly [id: string]: FormatEntry } = {
  'x18n:json': json,
  'x18n:jsonc': jsonc,
  'x18n:json5': json5,
  'x18n:yaml': yaml,
  'x18n:po': po,
  'x18n:properties': properties,
  'x18n:resx': resx,
  'x18n:android-xml': androidXml,
  'x18n:xliff': xliff,
  'x18n:xmb': xmb,
  'x18n:arb': arb,
  'x18n:ftl': ftl,
  'x18n:ini': ini,
  'x18n:php': php,
  'x18n:js': ecmascript,
}
