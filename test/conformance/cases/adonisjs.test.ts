import { formatters, I18nManager } from '@adonisjs/i18n'
import { describe, expect, it } from 'vitest'
import { adonisjsAdapter } from '../adapters/adonisjs'
import { expectConformance } from '../support/expectations'
import { fixtureProject } from '../support/project'
import { createRuntime } from '../support/runtime'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

describe('adonisjs binding cases', () => {
  it('renders through the real I18nManager and ICU formatter', async () => {
    const messages = {
      en: {
        greeting: 'Hello',
        onlyEn: 'Only EN',
        apples: '{count, plural, one {# apple} other {# apples}}',
      },
      fr: {
        greeting: 'Bonjour',
      },
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: 'en' as const,
      messages: { en: {}, fr: {} },
      namespaces: {
        en: { messages: messages.en },
        fr: { messages: messages.fr },
      },
      config: {
        resources: [
          { pattern: 'resources/lang/{locale}/{namespaces}.json' },
        ],
      },
      files: {
        'resources/lang/en/messages.json': json(messages.en),
        'resources/lang/fr/messages.json': json(messages.fr),
      },
    }
    const project = await fixtureProject(adonisjsAdapter, fixture)
    const runtime = await createRuntime(adonisjsAdapter, fixture)
    const greeting = await runtime.render({ key: 'messages.greeting', locale: 'fr' })
    expectConformance({
      capability: 'lookup',
      runtime: adonisjsAdapter.id,
      version: adonisjsAdapter.version,
      caseId: 'lookup-adonisjs-locale',
      detail: 'I18nManager locale reads the active locale',
      expected: 'Bonjour',
      x18n: project.lookup('messages.greeting', 'fr')?.value,
      runtimeValue: greeting.missing ? undefined : greeting.text,
    })

    const fallback = await runtime.render({ key: 'messages.onlyEn', locale: 'fr' })
    expect(fallback.text).toBe('Only EN')
    expect(project.lookup('messages.onlyEn', 'fr')?.value).toBe('Only EN')

    const plural = await runtime.render({
      key: 'messages.apples',
      locale: 'en',
      params: { count: 2 },
    })
    expect(plural.text).toBe('2 apples')
  })

  it('negotiates supported locales and resolves fallback locales', async () => {
    const formatter = await formatters.icu().resolver(null as never)
    const manager = new I18nManager({
      emit: () => {},
    } as never, {
      defaultLocale: 'en',
      supportedLocales: ['en', 'fr'],
      fallbackLocales: { 'fr-CA': 'fr' },
      formatter: formatter as never,
      loaders: [
        () => ({
          load: async () => ({
            en: { greeting: 'Hello' },
            fr: { greeting: 'Bonjour' },
          }),
        }),
      ],
    })
    expect(manager.getSupportedLocaleFor('fr-FR,en;q=0.8')).toBe('fr')
    expect(manager.getFallbackLocaleFor('fr-CA')).toBe('fr')
    expect(manager.getFallbackLocaleFor('de-DE')).toBe('en')
  })
})
