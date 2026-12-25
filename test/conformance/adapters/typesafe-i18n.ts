import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { i18n } from 'typesafe-i18n'
import { isRecord } from './shared'
import { packageVersion } from './version'

function placeholdersOf(message: string): string[] {
  const names = new Set<string>()
  for (const match of message.matchAll(/\{+\s*(\w+)\s*(?:[?:|][^}]*)?\}/g)) {
    if (match[1])
      names.add(match[1])
  }
  return [...names].sort()
}

function leafAt(tree: Readonly<Record<string, unknown>>, key: string): string | undefined {
  if (Object.hasOwn(tree, key) && typeof tree[key] === 'string')
    return tree[key] as string
  let node: unknown = tree
  for (const segment of key.split('.')) {
    if (!isRecord(node) || !Object.hasOwn(node, segment))
      return undefined
    node = node[segment]
  }
  return typeof node === 'string'
    ? node
    : undefined
}

export const typesafeI18nAdapter: RuntimeAdapter = {
  id: 'typesafe-i18n',
  family: 'braces',
  packageName: 'typesafe-i18n',
  preset: 'typesafe-i18n',
  version: packageVersion('typesafe-i18n'),
  placeholderSyntaxIds: ['x18n:typed-braces'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage: message => ({
    placeholders: placeholdersOf(message),
  }),
  create(fixture: ResolvedFixture): RuntimeInstance {
    const translations = Object.fromEntries(fixture.locales.map(locale => [
      locale,
      fixture.messages[locale] ?? {},
    ]))
    const formatters = Object.fromEntries(fixture.locales.map(locale => [locale, {}]))
    const translator = i18n(translations as never, formatters as never)
    return {
      has(key, locale) {
        return leafAt(fixture.messages[locale] ?? {}, key) !== undefined
      },
      render(query: RenderQuery): RenderResult {
        const value = leafAt(fixture.messages[query.locale] ?? {}, query.key)
        if (value === undefined) {
          return {
            text: query.key,
            missing: true,
          }
        }
        try {
          const isObjectLike = (value: unknown): value is object =>
            (typeof value === 'object' || typeof value === 'function') && value !== null
          let fn: unknown = isObjectLike(translator)
            ? Reflect.get(translator, query.locale)
            : undefined
          for (const segment of query.key.split('.')) {
            fn = isObjectLike(fn)
              ? Reflect.get(fn, segment)
              : undefined
          }
          if (typeof fn !== 'function') {
            return {
              text: query.key,
              missing: true,
            }
          }
          const text = String(query.params
            ? (fn as (args: unknown) => unknown)(query.params)
            : (fn as () => unknown)())
          return {
            text,
            missing: false,
          }
        }
        catch (error) {
          return {
            text: '',
            missing: true,
            ...(error instanceof Error
              ? { error: error.message }
              : {}),
          }
        }
      },
    }
  },
}
