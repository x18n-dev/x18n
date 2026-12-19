import type { Project } from '@x18n/core'
import { describe, expect, it } from 'vitest'
import { i18nextAdapter } from './adapters/i18next'
import { linguiAdapter } from './adapters/lingui'
import { nextIntlAdapter } from './adapters/next-intl'
import { reactIntlAdapter } from './adapters/react-intl'
import { expectConformance } from './support/expectations'
import { fixtureProject } from './support/project'

function json(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`
}

function messageText(project: Project, key: string, locale: string): string | undefined {
  const value = project.message(key, locale)?.value
  return value === undefined || value === null
    ? undefined
    : String(value)
}

describe('namespace and key containers', () => {
  it('matches i18next namespace, fallbackNS and keyPrefix lookup', async () => {
    const config = {
      namespace: {
        separator: ':',
        default: 'translation',
        fallback: ['common'],
      },
    }
    const enCommon = {
      greet: 'Hello EN',
      nested: { greet: 'Nested EN' },
      fallback: 'Fallback EN',
    }
    const frCommon = {
      greet: 'Bonjour FR',
      nested: { greet: 'Nested FR' },
      fallback: 'Fallback FR',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en', 'fr'],
      fallbackLocale: false as const,
      messages: {
        en: { own: 'Own EN' },
        fr: { own: 'Own FR' },
      },
      namespaces: {
        en: { common: enCommon },
        fr: { common: frCommon },
      },
      config: {
        ...config,
        resources: [
          { pattern: 'locales/{locale}/{namespace}.json' },
        ],
      },
      files: {
        'locales/en/translation.json': json({ own: 'Own EN' }),
        'locales/en/common.json': json(enCommon),
        'locales/fr/translation.json': json({ own: 'Own FR' }),
        'locales/fr/common.json': json(frCommon),
        'src/a.ts': [
          `i18next.t('own')`,
          `i18next.t('fallback')`,
          `i18next.t('common:greet')`,
          `const fixed = i18next.getFixedT('en', 'common', 'nested')`,
          `fixed('greet')`,
        ].join('\n'),
      },
    }
    const project = await fixtureProject(i18nextAdapter, fixture)
    const runtime = await i18nextAdapter.create(fixture)
    const usages = new Map(project.usages().map(match => [match.usage.raw, match.usage]))
    expect(usages.get('own')?.key).toBe('translation:own')
    expect(usages.get('fallback')?.key).toBe('common:fallback')
    expect(usages.get('common:greet')?.key).toBe('common:greet')
    expect(usages.get('greet')?.key).toBe('common:nested.greet')

    const expectSame = (x18nKey: string, query: Parameters<typeof runtime.render>[0], locale: string, expected: string): void => {
      const x18n = messageText(project, x18nKey, locale)
      const result = runtime.render(query)
      expect(result.missing, `${query.key} should exist`).toBe(false)
      expectConformance({
        capability: 'namespaces',
        runtime: i18nextAdapter.id,
        version: i18nextAdapter.version,
        detail: `${x18nKey}@${locale}`,
        expected,
        x18n,
        runtimeValue: result.text,
      })
    }

    expectSame('translation:own', { key: 'own', locale: 'en' }, 'en', 'Own EN')
    expectSame('common:greet', { key: 'greet', locale: 'en', namespace: 'common' }, 'en', 'Hello EN')
    expectSame('common:greet', { key: 'greet', locale: 'fr', namespace: 'common' }, 'fr', 'Bonjour FR')
    // A lookup in the default namespace walks the configured fallback namespace at the preset's order.
    expect(project.lookup('translation:fallback', 'en')?.value).toBe('Fallback EN')
    expect(project.lookup('translation:missing', 'en')).toBeUndefined()
    expectSame('common:nested.greet', {
      key: 'greet',
      locale: 'en',
      namespace: 'common',
      keyPrefix: 'nested',
    }, 'en', 'Nested EN')
    expectSame(usages.get('fallback')!.key!, { key: 'fallback', locale: 'en' }, 'en', 'Fallback EN')

    expectConformance({
      capability: 'namespaces',
      runtime: i18nextAdapter.id,
      version: i18nextAdapter.version,
      detail: 'common:own@en',
      expected: false,
      x18n: project.message('common:own', 'en') !== undefined,
      runtimeValue: runtime.has('own', 'en', { namespace: 'common' }),
    })
  })

  it('keeps next-intl lookups inside their namespace', async () => {
    const messages = {
      common: {
        greet: 'Hello',
        nested: { label: 'Nested label' },
      },
      root: 'Root',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: messages },
      config: {
        resources: [
          { pattern: 'messages/{locale}.json' },
        ],
      },
      files: {
        'messages/en.json': json(messages),
      },
    }
    const project = await fixtureProject(nextIntlAdapter, fixture)
    const runtime = await nextIntlAdapter.create(fixture)

    expect(messageText(project, 'common.greet', 'en')).toBe('Hello')
    expect(runtime.render({ key: 'greet', locale: 'en', namespace: 'common' })).toEqual({
      text: 'Hello',
      missing: false,
    })
    expect(messageText(project, 'common.nested.label', 'en')).toBe('Nested label')
    expect(runtime.render({ key: 'label', locale: 'en', namespace: 'common.nested' })).toEqual({
      text: 'Nested label',
      missing: false,
    })
    expect(project.message('common.root', 'en')).toBeUndefined()
    expect(runtime.render({ key: 'root', locale: 'en', namespace: 'common' }).missing).toBe(true)
    expect(messageText(project, 'root', 'en')).toBe('Root')
  })

  it('reads react-intl dotted ids as flat keys', async () => {
    const messages = {
      'app.title': 'Title',
      'app.hello': 'Hello',
      'flat': 'Flat',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: messages },
      config: {
        keySeparator: false as const,
        resources: [
          { pattern: 'lang/{locale}.json' },
        ],
      },
      files: {
        'lang/en.json': json(messages),
      },
    }
    const project = await fixtureProject(reactIntlAdapter, fixture)
    const runtime = await reactIntlAdapter.create(fixture)

    expect(messageText(project, 'app.title', 'en')).toBe('Title')
    expect(runtime.render({ key: 'app.title', locale: 'en' })).toEqual({
      text: 'Title',
      missing: false,
    })
    expect(project.message('app', 'en')).toBeUndefined()
    expect(runtime.render({ key: 'app', locale: 'en' }).missing).toBe(true)
    expect(messageText(project, 'flat', 'en')).toBe('Flat')
  })

  it('reads lingui ids as flat keys with dots and colons', async () => {
    const messages = {
      'auth.welcome': 'Welcome',
      'app:title': 'Colon id',
    }
    const fixture = {
      sourceLocale: 'en',
      locales: ['en'],
      fallbackLocale: false as const,
      messages: { en: messages },
      files: {
        'locales/en.json': json(messages),
      },
    }
    const project = await fixtureProject(linguiAdapter, fixture)
    const runtime = await linguiAdapter.create(fixture)

    expect(project.config.keySeparator).toBe(false)
    expect(messageText(project, 'auth.welcome', 'en')).toBe('Welcome')
    expect(runtime.render({ key: 'auth.welcome', locale: 'en' })).toEqual({
      text: 'Welcome',
      missing: false,
    })
    expect(messageText(project, 'app:title', 'en')).toBe('Colon id')
    expect(runtime.render({ key: 'app:title', locale: 'en' })).toEqual({
      text: 'Colon id',
      missing: false,
    })
    expect(project.message('auth', 'en')).toBeUndefined()
    expect(runtime.render({ key: 'auth', locale: 'en' }).missing).toBe(true)
  })
})
