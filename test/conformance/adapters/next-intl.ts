import type { LookupOptions, RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { parse } from '@formatjs/icu-messageformat-parser'
import { createTranslator } from 'next-intl'
import { icuPlaceholders } from './icu'
import { packageVersion } from './version'

function translatorFor(fixture: ResolvedFixture, locale: string, namespace: string | undefined): ReturnType<typeof createTranslator> | undefined {
  const messages = fixture.messages[locale]
  if (messages === undefined)
    return undefined
  return createTranslator({
    locale,
    messages,
    ...(namespace
      ? { namespace }
      : {}),
    onError: () => {},
  })
}

export const nextIntlAdapter: RuntimeAdapter = {
  id: 'next-intl',
  family: 'icu',
  packageName: 'next-intl',
  preset: 'next-intl',
  version: packageVersion('next-intl'),
  placeholderSyntaxIds: ['x18n:icu'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: true,
  supportsPluralCategories: true,
  parseMessage(message) {
    try {
      return {
        placeholders: icuPlaceholders(parse(message)),
        valid: true,
      }
    }
    catch {
      return {
        placeholders: [],
        valid: false,
      }
    }
  },
  create(fixture: ResolvedFixture): RuntimeInstance {
    const translators = new Map<string, ReturnType<typeof createTranslator>>()
    function translator(locale: string, namespace: string | undefined): ReturnType<typeof createTranslator> | undefined {
      const key = `${locale}\u0000${namespace ?? ''}`
      let found = translators.get(key)
      if (!found) {
        found = translatorFor(fixture, locale, namespace)
        if (found)
          translators.set(key, found)
      }
      return found
    }
    return {
      has(key: string, locale: string, lookup: LookupOptions = {}) {
        return translator(locale, lookup.namespace)?.has(key) ?? false
      },
      render(query: RenderQuery): RenderResult {
        const translatorInstance = translator(query.locale, query.namespace)
        if (!translatorInstance) {
          return {
            text: '',
            missing: true,
            error: `Unknown locale ${query.locale}`,
          }
        }
        const missing = !translatorInstance.has(query.key)
        try {
          const text = String(translatorInstance(query.key, query.params
            ? { ...query.params }
            : undefined))
          return {
            text,
            missing,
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
