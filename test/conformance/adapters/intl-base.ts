import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { parse } from '@formatjs/icu-messageformat-parser'
import { createIntl, createIntlCache } from '@formatjs/intl'
import { icuPlaceholders } from './icu'
import { flattenMessages } from './shared'
import { packageVersion } from './version'

export const formatjsIntlAdapter: RuntimeAdapter = {
  id: 'formatjs-intl',
  family: 'icu',
  packageName: '@formatjs/intl',
  preset: 'formatjs-intl',
  version: packageVersion('@formatjs/intl'),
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
    const intls = new Map<string, ReturnType<typeof createIntl>>()
    for (const locale of fixture.locales) {
      intls.set(locale, createIntl({
        locale,
        messages: flattenMessages(fixture.messages[locale] ?? {}),
        onError: () => {},
      }, createIntlCache()))
    }
    return {
      has(key, locale) {
        const intl = intls.get(locale)
        return intl
          ? Object.hasOwn(intl.messages, key)
          : false
      },
      render(query: RenderQuery): RenderResult {
        const intl = intls.get(query.locale)
        if (!intl) {
          return {
            text: '',
            missing: true,
            error: `Unknown locale ${query.locale}`,
          }
        }
        try {
          const text = String(intl.formatMessage({
            id: query.key,
            ...(query.defaultMessage === undefined
              ? {}
              : { defaultMessage: query.defaultMessage }),
          }, query.params))
          return {
            text,
            missing: !Object.hasOwn(intl.messages, query.key),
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
