import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { parse } from '@formatjs/icu-messageformat-parser'
import { createTranslator } from 'use-intl/core'
import { icuPlaceholders } from './icu'
import { packageVersion } from './version'

export const nextIntlAdapter: RuntimeAdapter = {
  id: 'next-intl',
  family: 'icu',
  packageName: 'use-intl',
  preset: 'next-intl',
  version: packageVersion('use-intl'),
  placeholderSyntaxIds: ['icu'],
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
  create(fixture: Fixture): RuntimeInstance {
    const translators = new Map<string, ReturnType<typeof createTranslator>>()
    for (const locale of fixture.locales) {
      translators.set(locale, createTranslator({
        locale,
        messages: fixture.messages[locale] ?? {},
        onError: () => {},
      }))
    }
    return {
      has(key, locale) {
        return translators.get(locale)?.has(key) ?? false
      },
      render(query: RenderQuery): RenderResult {
        const translator = translators.get(query.locale)
        if (!translator) {
          return {
            text: '',
            missing: true,
            error: `Unknown locale ${query.locale}`,
          }
        }
        const missing = !translator.has(query.key)
        try {
          const text = String(translator(query.key, query.params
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
