import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { config, t } from '@vscode/l10n'
import { flattenMessages } from './shared'
import { packageVersion } from './version'

function vscodePlaceholders(message: string): string[] {
  config({ contents: {} })
  const names = new Set<string>()
  const args = new Proxy({ probe: 'probe' }, {
    get(_target, prop) {
      if (typeof prop === 'string')
        names.add(prop)
      return typeof prop === 'string'
        ? `PROBE_${prop}`
        : undefined
    },
  })
  t(message, args)
  return [...names].sort()
}

export const vscodeL10nAdapter: RuntimeAdapter = {
  id: 'vscode-extension',
  family: 'braces',
  packageName: '@vscode/l10n',
  preset: 'vscode-extension',
  version: packageVersion('@vscode/l10n'),
  placeholderSyntaxIds: ['braces'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    return {
      placeholders: vscodePlaceholders(message),
    }
  },
  create(fixture: Fixture): RuntimeInstance {
    const bundles = new Map<string, Record<string, string>>()
    for (const locale of fixture.locales)
      bundles.set(locale, flattenMessages(fixture.messages[locale] ?? {}))
    function use(locale: string): Record<string, string> {
      const bundle = bundles.get(locale) ?? {}
      config({ contents: bundle })
      return bundle
    }
    return {
      has(key, locale) {
        use(locale)
        return t(key) !== key
      },
      render(query: RenderQuery): RenderResult {
        try {
          use(query.locale)
          const params: Record<string, string | number> = {}
          for (const [key, value] of Object.entries(query.params ?? {})) {
            params[key] = value instanceof Date
              ? value.toISOString()
              : value
          }
          const text = String(t(query.key, params))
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
