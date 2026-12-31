import type { KeySeparator } from '../types/config'
import type { KeyString, LocaleCode, MessageLeaf } from '../types/model'
import type { PlaceholderSyntax, TypegenData, TypegenKey, TypegenParam } from '../types/plugin'
import { splitKey } from '../keys'

interface TypegenEntry {
  readonly key: KeyString
  readonly value: MessageLeaf
}

export interface BuildTypegenOptions {
  readonly sourceLocale: LocaleCode
  readonly namespaced: boolean
  readonly keySeparator: KeySeparator
  readonly namespaceSeparator: string | false
  readonly defaultNamespace: string | undefined
  readonly entries: readonly TypegenEntry[]
  readonly placeholderSyntaxes: readonly PlaceholderSyntax[]
}

function paramType(syntax: string, text: string): string {
  if (syntax === 'x18n:icu') {
    if (/,\s*(?:plural|selectordinal)\b/.test(text))
      return 'number'
    if (/,\s*(?:date|time)\b/.test(text))
      return 'Date'
    if (/,\s*number\b/.test(text))
      return 'number'
  }
  return 'string | number'
}

function paramsOf(value: MessageLeaf, syntaxes: readonly PlaceholderSyntax[]): TypegenParam[] {
  if (typeof value !== 'string')
    return []
  const seen = new Set<string>()
  const params: TypegenParam[] = []
  for (const syntax of syntaxes) {
    if (syntax.reference)
      continue
    for (const placeholder of syntax.find(value)) {
      if (seen.has(placeholder.name))
        continue
      seen.add(placeholder.name)
      params.push({
        name: placeholder.name,
        type: paramType(placeholder.syntax, placeholder.text),
      })
    }
  }
  return params
}

/** Builds the target-independent source-locale data a typegen target renders. */
export function buildTypegenData(options: BuildTypegenOptions): TypegenData {
  const keys: TypegenKey[] = [...options.entries]
    .sort((a, b) => a.key < b.key
      ? -1
      : a.key > b.key
        ? 1
        : 0)
    .map((entry) => {
      const id = splitKey(entry.key, options.namespaced, options.keySeparator)
      return {
        key: entry.key,
        namespace: id.namespace,
        path: id.path,
        value: entry.value,
        params: paramsOf(entry.value, options.placeholderSyntaxes),
      }
    })
  return {
    sourceLocale: options.sourceLocale,
    namespaced: options.namespaced,
    keySeparator: options.keySeparator,
    namespaceSeparator: options.namespaceSeparator,
    defaultNamespace: options.defaultNamespace,
    keys,
  }
}
