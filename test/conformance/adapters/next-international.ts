import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { createT, flattenLocale } from 'next-international'
import { packageVersion } from './version'

const rawCreateT: unknown = createT
const createTranslate = rawCreateT as (
  context: { locale: string, localeContent: Record<string, string>, fallbackLocale?: Record<string, string> },
  scope?: string,
) => (key: string, params?: Readonly<Record<string, unknown>>) => unknown

function bracesPlaceholders(message: string): string[] {
  const names = new Set<string>()
  for (const match of message.matchAll(/(?<![{$])\{\s*([\w.-]+)\s*\}(?!\})/g)) {
    if (match[1])
      names.add(match[1])
  }
  return [...names].sort()
}

interface Resolved {
  readonly found: boolean
  readonly value: string | undefined
}

function resolveLookup(
  content: Readonly<Record<string, string>>,
  query: Pick<RenderQuery, 'key' | 'locale' | 'params' | 'scope'>,
): Resolved {
  const base = query.scope
    ? `${query.scope}.${query.key}`
    : query.key
  let key = base
  let isPlural = false
  const paramObject = query.params
  if (paramObject && 'count' in paramObject) {
    const pluralKeys = new Set(Object.keys(content).filter(item => item.includes('#')).map(item => item.split('#', 1)[0]))
    if (pluralKeys.has(base)) {
      const count = Number(paramObject.count)
      const plural = count === 0
        ? 'zero'
        : new Intl.PluralRules(query.locale).select(count)
      key = `${base}#${plural}`
      isPlural = true
    }
  }
  const direct = content[key]
  if (direct !== undefined && direct !== '')
    return { found: true, value: direct }
  if (isPlural) {
    const baseKey = query.key.split('#', 1)[0]
    const unscoped = content[`${baseKey}#other`]
    if (unscoped !== undefined && unscoped !== '')
      return { found: true, value: unscoped }
  }
  return { found: false, value: undefined }
}

export const nextInternationalAdapter: RuntimeAdapter = {
  id: 'next-international',
  family: 'braces',
  packageName: 'next-international',
  preset: 'next-international',
  version: packageVersion('next-international'),
  placeholderSyntaxIds: ['x18n:braces'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage: message => ({
    placeholders: bracesPlaceholders(message),
  }),
  create(fixture: ResolvedFixture): RuntimeInstance {
    const flattened = new Map<string, Record<string, string>>()
    for (const locale of fixture.locales)
      flattened.set(locale, flattenLocale(fixture.messages[locale] ?? {}) as Record<string, string>)
    const fallback = typeof fixture.fallbackLocale === 'string'
      ? fixture.fallbackLocale
      : undefined

    function contentFor(locale: string): Record<string, string> {
      const active = flattened.get(locale) ?? {}
      const fromFallback = fallback && fallback !== locale
        ? flattened.get(fallback) ?? {}
        : undefined
      return fromFallback
        ? {
            ...fromFallback,
            ...active,
          }
        : { ...active }
    }

    return {
      has(key, locale, options) {
        const active = flattened.get(locale) ?? {}
        const scoped = options?.scope
          ? `${options.scope}.${key}`
          : key
        return Object.hasOwn(active, scoped)
      },
      render(query: RenderQuery): RenderResult {
        const resolved = resolveLookup(contentFor(query.locale), query)
        if (!resolved.found) {
          return {
            text: query.key,
            missing: true,
          }
        }
        try {
          const active = flattened.get(query.locale) ?? {}
          const fromFallback = fallback && fallback !== query.locale
            ? {
                ...(flattened.get(fallback) ?? {}),
              }
            : undefined
          const translate = createTranslate({
            locale: query.locale,
            localeContent: active,
            ...(fromFallback
              ? { fallbackLocale: fromFallback }
              : {}),
          }, query.scope)
          const text = String(translate(query.key, query.params
            ? { ...query.params }
            : undefined))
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
