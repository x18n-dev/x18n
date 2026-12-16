import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { IntlMessageFormat } from 'intl-messageformat'
import { addMessages, locale as currentLocale, dictionary, init, t } from 'svelte-i18n'
import { get } from 'svelte/store'
import { icuPlaceholders } from './icu'
import { packageVersion } from './version'

function hasInTree(tree: unknown, key: string): boolean {
  const parts = key.split('.')
  let node: unknown = tree
  for (const part of parts) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || !(part in node))
      return false
    node = (node as Readonly<Record<string, unknown>>)[part]
  }
  return typeof node === 'string'
}

export const svelteI18nAdapter: RuntimeAdapter = {
  id: 'svelte-i18n',
  family: 'icu',
  packageName: 'svelte-i18n',
  preset: 'svelte-i18n',
  version: packageVersion('svelte-i18n'),
  placeholderSyntaxIds: ['icu'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: true,
  supportsPluralCategories: true,
  parseMessage(message, locale) {
    try {
      const formatter = new IntlMessageFormat(message, locale)
      return {
        // The runtime's own parser package (intl-messageformat 10) uses the same AST shape as FormatJS.
        placeholders: icuPlaceholders(formatter.getAst() as Parameters<typeof icuPlaceholders>[0]),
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
    for (const locale of fixture.locales)
      addMessages(locale, fixture.messages[locale] ?? {})
    init({
      initialLocale: fixture.sourceLocale,
      fallbackLocale: fixture.fallbackLocale || '',
      handleMissingMessage: () => undefined,
    })
    return {
      has(key, locale) {
        const dict = get(dictionary) as Readonly<Record<string, unknown>>
        return hasInTree(dict[locale], key)
      },
      render(query: RenderQuery): RenderResult {
        try {
          // svelte-i18n formats with the current locale, while the query names the locale explicitly.
          currentLocale.set(query.locale)
          // svelte-i18n skips ICU formatting without a values object, so pass an empty one for static messages.
          const text = String(get(t)(query.key, {
            locale: query.locale,
            values: { ...query.params },
          }))
          return {
            text,
            missing: text === query.key,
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
