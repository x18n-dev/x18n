import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import i18next from 'i18next'
import { packageVersion } from './version'

let probe: ReturnType<typeof i18next.createInstance> | undefined
let collecting: Set<string> | undefined

function probeInstance(): ReturnType<typeof i18next.createInstance> {
  if (!probe) {
    const instance = i18next.createInstance()
    void instance.init({
      lng: 'en',
      fallbackLng: false,
      initAsync: false,
      interpolation: { escapeValue: false },
      missingInterpolationHandler: (_text: string, value: unknown) => {
        if (collecting && Array.isArray(value) && typeof value[1] === 'string') {
          const separator = instance.options.interpolation?.formatSeparator ?? ','
          const name = value[1].trim().split(separator)[0]?.trim()
          if (name)
            collecting.add(name)
        }
        return ''
      },
    })
    probe = instance
  }
  return probe
}

function placeholdersOf(message: string): string[] {
  const names = new Set<string>()
  collecting = names
  try {
    // Let i18next's own interpolator parse the message; its missing handler receives the matched variable.
    void probeInstance().services.interpolator.interpolate(message, {}, 'en', {})
  }
  finally {
    collecting = undefined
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
