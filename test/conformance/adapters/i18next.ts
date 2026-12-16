import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import i18next from 'i18next'
import { packageVersion } from './version'

const interpolationPattern = /\{\{(.+?)\}\}/g

function normalizePlaceholder(raw: string): string {
  let name = raw.trim()
  if (name.startsWith('-'))
    name = name.slice(1).trim()
  const comma = name.indexOf(',')
  return (comma === -1
    ? name
    : name.slice(0, comma)).trim()
}

function placeholdersOf(message: string): string[] {
  const names = new Set<string>()
  for (const match of message.matchAll(interpolationPattern)) {
    const name = normalizePlaceholder(match[1] ?? '')
    if (name)
      names.add(name)
  }
  return [...names].sort()
}

function createI18nInstance(fixture: Fixture): ReturnType<typeof i18next.createInstance> {
  const resources: Record<string, { translation: Readonly<Record<string, unknown>> }> = {}
  for (const locale of fixture.locales)
    resources[locale] = { translation: fixture.messages[locale] ?? {} }
  const instance = i18next.createInstance()
  void instance.init({
    lng: fixture.sourceLocale,
    fallbackLng: fixture.fallbackLocale ?? false,
    resources,
    initAsync: false,
    interpolation: { escapeValue: false },
    missingKeyHandler: () => {},
    saveMissing: false,
    debug: false,
  })
  return instance
}

export const i18nextAdapter: RuntimeAdapter = {
  id: 'i18next',
  family: 'i18next',
  packageName: 'i18next',
  preset: 'i18next',
  version: packageVersion('i18next'),
  placeholderSyntaxIds: ['double-braces'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: true,
  parseMessage: message => ({
    placeholders: placeholdersOf(message),
  }),
  create(fixture): RuntimeInstance {
    const instance = createI18nInstance(fixture)
    return {
      has(key, locale) {
        return instance.exists(key, { lng: locale, fallbackLng: false })
      },
      render(query: RenderQuery): RenderResult {
        try {
          const text = String(instance.t(query.key, {
            ...query.params,
            lng: query.locale,
          }))
          const missing = !instance.exists(query.key, { lng: query.locale })
          return { text, missing }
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
