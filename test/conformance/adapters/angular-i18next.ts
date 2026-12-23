import type { LookupOptions, RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { VERSION } from '@angular/compiler'
import { I18NextPipe, I18NextService, NativeErrorHandlingStrategy } from 'angular-i18next'
import i18next from 'i18next'
import { i18nextAdapter } from './i18next'
import { packageVersion } from './version'

void VERSION

interface I18nOptions {
  readonly defaultNS: string
  readonly fallbackNS: readonly string[] | undefined
  readonly keySeparator: string | false
  readonly nsSeparator: string | false
}

function optionsOf(fixture: ResolvedFixture): I18nOptions {
  const namespace = fixture.config?.namespace
  return {
    defaultNS: namespace?.default ?? 'translation',
    fallbackNS: namespace?.fallback,
    keySeparator: fixture.config?.keySeparator ?? '.',
    nsSeparator: namespace?.separator ?? ':',
  }
}

function fixtureResources(fixture: ResolvedFixture, options: I18nOptions): {
  readonly resources: Record<string, Record<string, Readonly<Record<string, unknown>>>>
  readonly namespaceList: string[]
} {
  const resources: Record<string, Record<string, Readonly<Record<string, unknown>>>> = {}
  const namespaces = new Set<string>([
    options.defaultNS,
    ...(options.fallbackNS ?? []),
  ])
  for (const locale of fixture.locales) {
    const namespaced = fixture.namespaces?.[locale]
    const byNamespace: Record<string, Readonly<Record<string, unknown>>> = {
      ...(fixture.messages[locale]
        ? { [options.defaultNS]: fixture.messages[locale] }
        : {}),
      ...namespaced,
    }
    for (const name of Object.keys(byNamespace))
      namespaces.add(name)
    resources[locale] = byNamespace
  }
  return {
    resources,
    namespaceList: [...namespaces],
  }
}

function queryKey(key: string, keyPrefix: string | undefined, keySeparator: string | false): string {
  if (!keyPrefix)
    return key
  const separator = keySeparator === false
    ? '.'
    : keySeparator
  return `${keyPrefix}${separator}${key}`
}

function createI18nInstance(fixture: ResolvedFixture): {
  readonly instance: ReturnType<typeof i18next.createInstance>
  readonly options: I18nOptions
} {
  const options = optionsOf(fixture)
  const { resources, namespaceList } = fixtureResources(fixture, options)
  const instance = i18next.createInstance()
  void instance.init({
    lng: fixture.sourceLocale,
    fallbackLng: fixture.fallbackLocale ?? false,
    defaultNS: options.defaultNS,
    ns: namespaceList,
    ...(options.fallbackNS?.length
      ? {
          fallbackNS: [...options.fallbackNS],
        }
      : {}),
    ...(options.nsSeparator !== ':'
      ? { nsSeparator: options.nsSeparator }
      : {}),
    ...(options.keySeparator !== '.'
      ? { keySeparator: options.keySeparator }
      : {}),
    resources,
    initAsync: false,
    interpolation: { escapeValue: false },
    missingKeyHandler: () => {},
    saveMissing: false,
    debug: false,
  })
  return { instance, options }
}

export const angularI18nextAdapter: RuntimeAdapter = {
  id: 'angular-i18next',
  family: 'i18next',
  packageName: 'angular-i18next',
  preset: 'angular-i18next',
  version: packageVersion('angular-i18next'),
  placeholderSyntaxIds: i18nextAdapter.placeholderSyntaxIds,
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: true,
  parseMessage: i18nextAdapter.parseMessage,
  create(fixture): RuntimeInstance {
    const { instance, options } = createI18nInstance(fixture)
    const service = new I18NextService(new NativeErrorHandlingStrategy(), instance)
    return {
      has(key: string, locale: string, lookup: LookupOptions = {}) {
        const namespace = lookup.namespace ?? options.defaultNS
        const resolved = queryKey(key, lookup.keyPrefix, options.keySeparator)
        return instance.exists(resolved, { lng: locale, ns: namespace, fallbackLng: false })
      },
      render(query: RenderQuery): RenderResult {
        try {
          const namespace = query.namespace ?? options.defaultNS
          const resolved = queryKey(query.key, query.keyPrefix, options.keySeparator)
          const pipe = new I18NextPipe(service as never, namespace, '')
          const text = String(pipe.transform(resolved, {
            ...query.params,
            ...(query.ordinal
              ? { ordinal: true }
              : {}),
            lng: query.locale,
          }))
          const missing = !instance.exists(resolved, { lng: query.locale, ns: namespace })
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
