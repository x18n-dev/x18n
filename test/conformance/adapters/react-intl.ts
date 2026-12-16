import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { parse } from '@formatjs/icu-messageformat-parser'
import { createIntl, createIntlCache } from '@formatjs/intl'
import { icuPlaceholders } from './icu'
import { packageVersion } from './version'

function flattenMessages(tree: Readonly<Record<string, unknown>>, prefix = '', out: Record<string, string> = {}): Record<string, string> {
  for (const [key, value] of Object.entries(tree)) {
    const id = prefix
      ? `${prefix}.${key}`
      : key
    if (typeof value === 'string')
      out[id] = value
    else if (value && typeof value === 'object' && !Array.isArray(value))
      flattenMessages(value as Readonly<Record<string, unknown>>, id, out)
  }
  return out
}

export const reactIntlAdapter: RuntimeAdapter = {
  id: 'react-intl',
  family: 'icu',
  packageName: '@formatjs/intl',
  preset: 'react-intl',
  version: packageVersion('@formatjs/intl'),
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
    const messagesByLocale = new Map<string, Record<string, string>>()
    const intls = new Map<string, ReturnType<typeof createIntl>>()
    for (const locale of fixture.locales) {
      const messages = flattenMessages((fixture.messages[locale] ?? {}) as Readonly<Record<string, unknown>>)
      messagesByLocale.set(locale, messages)
      intls.set(locale, createIntl({
        locale,
        messages,
        onError: () => {},
      }, createIntlCache()))
    }
    return {
      has(key, locale) {
        return Object.hasOwn(messagesByLocale.get(locale) ?? {}, key)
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
          const text = String(intl.formatMessage({ id: query.key }, query.params))
          return {
            text,
            missing: !Object.hasOwn(messagesByLocale.get(query.locale) ?? {}, query.key),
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
