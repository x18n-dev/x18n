import type { KeySeparator } from '../types/config'
import type { KeyString, LocaleCode, MessageLeaf } from '../types/model'
import type { PlaceholderSyntax, TypegenData, TypegenKey } from '../types/plugin'
import { splitKey } from '../keys'
import { paramsOf } from './params'

interface TypegenEntry {
  readonly key: KeyString
  readonly value: MessageLeaf
}

export interface BuildTypegenOptions {
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  readonly namespaced: boolean
  readonly keySeparator: KeySeparator
  readonly namespaceSeparator: string | false
  readonly defaultNamespace: string | undefined
  readonly entries: readonly TypegenEntry[]
  readonly placeholderSyntaxes: readonly PlaceholderSyntax[]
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
    locales: [
      ...new Set(options.locales),
    ].sort(),
    namespaced: options.namespaced,
    keySeparator: options.keySeparator,
    namespaceSeparator: options.namespaceSeparator,
    defaultNamespace: options.defaultNamespace,
    keys,
  }
}
