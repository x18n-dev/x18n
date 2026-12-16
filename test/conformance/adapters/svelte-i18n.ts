import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { IntlMessageFormat } from 'intl-messageformat'
import { addMessages, locale as currentLocale, dictionary, init, t } from 'svelte-i18n'
import { get } from 'svelte/store'
import { icuPlaceholders } from './icu'
import { MISSING_VALUE } from './shared'
import { packageVersion } from './version'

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
    // svelte-i18n keeps its dictionary at module level; clear it so fixtures never share messages or lookup cache.
    dictionary.set({})
    for (const locale of fixture.locales)
      addMessages(locale, fixture.messages[locale] ?? {})
    const fallback = fixture.fallbackLocale || ''
    function configure(allowFallback: boolean): void {
      init({
        initialLocale: fixture.sourceLocale,
        fallbackLocale: allowFallback ? fallback : '',
        handleMissingMessage: () => undefined,
      })
    }
    function query(key: string, locale: string, params: RenderQuery['params'], allowFallback: boolean): RenderResult {
      configure(allowFallback)
      // svelte-i18n formats with the current locale, while the query names the locale explicitly.
      currentLocale.set(locale)
      // svelte-i18n skips ICU formatting without a values object, so pass an empty one for static messages.
      const text = String(get(t)(key, {
        locale,
        values: { ...params },
        default: MISSING_VALUE,
      }))
      return {
        text,
        missing: text === MISSING_VALUE,
      }
    }
    configure(true)
    return {
      has(key, locale) {
        return !query(key, locale, undefined, false).missing
      },
      render(request: RenderQuery): RenderResult {
        try {
          return query(request.key, request.locale, request.params, true)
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
