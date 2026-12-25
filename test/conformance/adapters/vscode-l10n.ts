import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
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
  placeholderSyntaxIds: ['x18n:braces'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    return {
      placeholders: vscodePlaceholders(message),
    }
  },
  create(fixture: ResolvedFixture): RuntimeInstance {
    const bundles = new Map<string, Record<string, string>>()
    for (const locale of fixture.locales)
      bundles.set(locale, flattenMessages(fixture.messages[locale] ?? {}))
    function use(locale: string): Record<string, string> {
      const bundle = bundles.get(locale) ?? {}
      config({ contents: bundle })
      return bundle
    }
    // @vscode/l10n exposes no presence query; presence is read from the bundle configured for the runtime.
    return {
      has(key, locale) {
        return Object.hasOwn(use(locale), key)
      },
      render(query: RenderQuery): RenderResult {
        try {
          const bundle = use(query.locale)
          const params: Record<string, string | number> = {}
          for (const [key, value] of Object.entries(query.params ?? {})) {
            params[key] = value instanceof Date
              ? value.toISOString()
              : value
          }
          const text = String(t(query.key, params))
          return {
            text,
            missing: !Object.hasOwn(bundle, query.key),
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
